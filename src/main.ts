import { fetchBright, fetchGroup, GROUPS, toSats, type Group, type GroupData, type Sat } from './catalog';
import {
  compass,
  dopplerShift,
  epochMs,
  isSunlit,
  length,
  lookAt,
  makeSatrec,
  periodMinutes,
  stationFrame,
  subPoint,
  temeState,
  type SatRec,
  type Station,
} from './core/orbit';
import { decodeLink, encodeLink, type LinkView, type Mode, type Tab } from './core/link';
import { footprintRadiusKm } from './core/footprint';
import { findPasses, samplePass, type Pass } from './core/passes';
import { parseTle } from './core/tle';
import { Globe, type Layers } from './scene/globe';
import { loadSaved, save, type Saved } from './store';
import { SENSORS, swathEdges } from './core/imaging';
import { apparentEl, trueEl } from './core/refraction';
import { createClose } from './ui/close';
import { createGnss } from './ui/gnss';
import { createNight } from './ui/night';
import { createPlan } from './ui/plan';
import { dopplerPlot, passStrip, polarPlot, type Live } from './ui/charts';
import { $, clock, day, duration, h, hhmm, num, setUtc } from './ui/dom';
import type { Frame, ToWorker } from './worker/propagator';

const HOUR = 3600_000;
const BEFORE = 12 * HOUR;
const AFTER = 36 * HOUR;

const saved = loadSaved();
setUtc(saved.utc);

/**
 * Paylaşılan bağlantı, açan kişinin kendi ayarlarının üstüne yalnızca ekranda biner:
 * kişi o ayarı değiştirmedikçe diske eski değeri yazılır.
 */
const link = decodeLink(location.hash);
const borrowed = new Map<keyof Saved, { applied: string; original: unknown }>();
function borrow<K extends keyof Saved>(key: K, value: Saved[K]) {
  borrowed.set(key, { applied: JSON.stringify(value), original: structuredClone(saved[key]) });
  saved[key] = value;
}
function persist() {
  const out: Record<string, unknown> = { ...saved };
  for (const [k, b] of borrowed) if (JSON.stringify(saved[k]) === b.applied) out[k] = b.original;
  save(out as unknown as Saved);
}
if (link) applySettings(link);
function applySettings(v: LinkView) {
  const at = v.place && { lat: v.place.lat, lon: v.place.lon };
  if (v.sat !== undefined) borrow('sat', v.sat);
  if (v.mode === 'sat') {
    if (v.minEl !== undefined) borrow('minEl', v.minEl);
    if (v.place) {
      const p = v.place;
      const same = saved.stations.find((s) => Math.abs(s.lat - p.lat) < 1e-4 && Math.abs(s.lon - p.lon) < 1e-4);
      if (!same) borrow('stations', [...saved.stations, { id: 'link', name: 'Paylaşılan yer', ...p }]);
      borrow('station', same?.id ?? 'link');
    }
  } else if (v.mode === 'night') borrow('night', { ...saved.night, ...at, ...(v.limit !== undefined && { limit: v.limit }) });
  else if (v.mode === 'plan') borrow('plan', { ...saved.plan, ...at, ...(v.sizeKm !== undefined && { sizeKm: v.sizeKm }), ...(v.days && { days: v.days }), ...(v.offSats && { off: v.offSats }) });
  else borrow('gnss', { ...saved.gnss, ...at, ...(v.mask !== undefined && { mask: v.mask }), ...(v.offSystems && { off: v.offSystems }), obstruction: v.obstruction ?? { ...saved.gnss.obstruction } });
}

// ---------------------------------------------------------------- durum

let simT = link?.t ?? Date.now();
let rate = 1;
let playing = true;
/** Saat gerçek zamana kilitli mi? */
let live = link?.t === undefined;
let base = simT;

const data = new Map<string, GroupData>();
const on = new Set(saved.groups);
let active: Sat[] = [];
let sat: Sat | null = null;
let rec: SatRec | null = null;
let passes: Pass[] = [];
let picked: Pass | null = null;
let tab: Tab = link?.tab ?? 'passes';
let onlyVisible = false;
let dragging = false;

const station = (): Station => saved.stations.find((s) => s.id === saved.station)!;

// ---------------------------------------------------------------- ipucu

const tipEl = $('tip');
function tip(e: PointerEvent | null, rows: string[] = []) {
  tipEl.hidden = !e;
  if (!e) return;
  tipEl.replaceChildren(...rows.map((r) => h('div', {}, r)));
  const { offsetWidth: w, offsetHeight: hh } = tipEl;
  tipEl.style.left = `${Math.max(4, Math.min(innerWidth - w - 4, e.clientX + 14))}px`;
  tipEl.style.top = `${Math.max(4, e.clientY + 14 + hh > innerHeight ? e.clientY - hh - 10 : e.clientY + 14)}px`;
}

// ---------------------------------------------------------------- sahne ve worker

const canvas = $('gl') as HTMLCanvasElement;
let globe: Globe;
try {
  globe = new Globe(canvas, $('labels'));
} catch (err) {
  document.body.replaceChildren(h('p', { style: 'padding:24px' }, 'Bu tarayıcıda WebGL 2 açılamadı. Donanım hızlandırmasını açıp yeniden deneyin.'));
  throw err;
}

const worker = new Worker(new URL('./worker/propagator.ts', import.meta.url), { type: 'module' });
const post = (m: ToWorker) => worker.postMessage(m);
let version = 0;
let busy = false;
let lastFrame: { t: number; at: number } | null = null;
const sent = new Map<number, unknown>();
worker.onmessage = (e: MessageEvent<Frame>) => {
  busy = false;
  if (e.data.version !== version) return;
  lastFrame = { t: e.data.t, at: performance.now() };
  globe.setFrame(e.data);
  stats.ms = e.data.ms;
};
const stats = { ms: 0 };

function rebuildActive() {
  const seen = new Set<number>();
  active = [];
  for (const g of GROUPS) {
    if (!on.has(g.id)) continue;
    for (const s of data.get(g.id)?.sats ?? []) {
      if (!seen.has(s.id)) {
        seen.add(s.id);
        active.push(s);
      }
    }
  }
  const fresh = active.filter((s) => sent.get(s.id) !== s.omm);
  for (const s of fresh) sent.set(s.id, s.omm);
  if (fresh.length) post({ type: 'add', omms: fresh.map((s) => s.omm) });
  post({ type: 'active', ids: active.map((s) => s.id), version: ++version });
  const colors = new Float32Array(active.length * 3);
  const sizes = new Float32Array(active.length);
  active.forEach((s, i) => {
    const c = parseInt(s.group.color.slice(1), 16);
    // sRGB -> doğrusal
    colors.set([c >> 16, (c >> 8) & 255, c & 255].map((v) => (v / 255) ** 2.2), i * 3);
    sizes[i] = s.group.size;
  });
  globe.setColors(colors, sizes);
  lastFrame = null;
}

async function loadGroup(g: Group) {
  if (g.id === 'custom') {
    let omms: ReturnType<typeof parseTle> = [];
    try {
      if (saved.tle) omms = parseTle(saved.tle);
    } catch {
      saved.tle = '';
    }
    data.set(g.id, { sats: toSats(omms, g), time: Date.now(), stale: false });
  } else {
    setGroupNote(g.id, 'yükleniyor');
    try {
      data.set(g.id, await fetchGroup(g));
    } catch (err) {
      setGroupNote(g.id, data.has(g.id) ? 'eski veri' : 'alınamadı', String((err as Error).message));
      return;
    }
  }
  const d = data.get(g.id)!;
  setGroupNote(g.id, num(d.sats.length), `${d.stale ? 'CelesTrak yanıt vermedi, eski veri kullanılıyor: ' : 'Veri: '}${day(d.time)} ${hhmm(d.time)}`, d.stale);
  const newest = Math.max(...[...data].filter(([id]) => id !== 'custom').map(([, x]) => x.time));
  if (newest > 0) source.textContent = `Yörünge verisi: CelesTrak, ${day(newest)} ${hhmm(newest)}`;
  rebuildActive();
  // Seçili uydunun daha yeni verisi geldiyse onu kullan
  const again = active.find((s) => s.id === (sat?.id ?? saved.sat));
  if (again && again.omm !== sat?.omm) selectSat(again);
}

// ---------------------------------------------------------------- sol panel

const source = h('p', { class: 'small muted', style: 'margin-top:16px' }, 'Yörünge verisi: CelesTrak');
const groupNotes = new Map<string, HTMLElement>();
const groupBoxes = new Map<string, HTMLInputElement>();
function setGroupNote(id: string, text: string, title = '', warn = false) {
  const el = groupNotes.get(id);
  if (!el) return;
  el.textContent = text;
  el.title = title;
  el.className = `small num ${warn || text === 'alınamadı' ? 'warn' : 'muted'}`;
}

const results = h('ul', { class: 'results', hidden: true });
let hits: Sat[] = [];
let hitIndex = 0;
const search = h('input', {
  type: 'search',
  placeholder: 'Uydu adı veya NORAD no',
  'aria-label': 'Uydu ara',
  oninput: () => runSearch(),
  onkeydown: (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      hitIndex = Math.max(0, Math.min(hits.length - 1, hitIndex + (e.key === 'ArrowDown' ? 1 : -1)));
      drawHits();
      e.preventDefault();
    } else if (e.key === 'Enter' && hits[hitIndex]) choose(hits[hitIndex]!);
    else if (e.key === 'Escape') results.hidden = true;
  },
});
/** "göktürk" yazan da "GOKTURK" kaydını bulsun. */
const fold = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ı/g, 'i').toUpperCase();
function runSearch() {
  const q = fold(search.value.trim());
  hitIndex = 0;
  if (!q) {
    results.hidden = true;
    return;
  }
  const rank = (s: Sat) => (String(s.id) === q ? 0 : fold(s.name).startsWith(q) ? 1 : 2);
  hits = active
    .filter((s) => fold(s.name).includes(q) || String(s.id).startsWith(q))
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, 'tr', { numeric: true }))
    .slice(0, 8);
  drawHits();
}
function drawHits() {
  results.hidden = false;
  results.replaceChildren(
    ...(hits.length
      ? hits.map((s, i) => h('li', {}, h('button', { class: i === hitIndex ? 'on' : '', onclick: () => choose(s) }, h('span', {}, s.name), h('span', { class: 'muted num' }, String(s.id)))))
      : [h('li', { class: 'small muted', style: 'padding:8px 10px' }, 'Açık gruplarda bulunamadı. Aşağıdan başka bir grup açabilirsiniz.')]),
  );
}
function choose(s: Sat) {
  results.hidden = true;
  search.value = '';
  setMode('sat');
  selectSat(s);
  focusSat();
}

function groupRow(g: Group) {
  const note = h('span', { class: 'small muted num' });
  groupNotes.set(g.id, note);
  const box = h('input', {
    type: 'checkbox',
    checked: on.has(g.id),
    onchange: () => {
      box.checked ? on.add(g.id) : on.delete(g.id);
      saved.groups = [...on];
      persist();
      if (box.checked && !data.has(g.id)) void loadGroup(g);
      else rebuildActive();
    },
  });
  groupBoxes.set(g.id, box);
  return h('label', { class: 'group' }, box, h('i', { style: `background:${g.color}` }), h('span', {}, g.name), note);
}

const tleBox = h('textarea', { 'aria-label': 'TLE metni', spellcheck: 'false', placeholder: 'UYDU ADI\n1 25544U 98067A …\n2 25544  51.63 …' });
const tleMsg = h('div', { class: 'small', role: 'status' });
function addTle() {
  try {
    const omms = parseTle(tleBox.value);
    saved.tle = [saved.tle, tleBox.value.trim()].filter(Boolean).join('\n');
    persist();
    on.add('custom');
    groupBoxes.get('custom')!.checked = true;
    void loadGroup(GROUPS[0]!);
    const s = data.get('custom')!.sats.find((x) => x.id === Number(omms[0]!.NORAD_CAT_ID));
    if (s) selectSat(s);
    focusSat();
    tleBox.value = '';
    tleMsg.className = 'small';
    tleMsg.textContent = `${omms.length} uydu eklendi.`;
  } catch (err) {
    tleMsg.className = 'small warn';
    tleMsg.textContent = (err as Error).message;
  }
}

const layerButton = (key: keyof Layers, text: string) => {
  const b = h('button', {
    'aria-pressed': String(globe.layers[key]),
    onclick: () => {
      globe.layers[key] = !globe.layers[key];
      b.setAttribute('aria-pressed', String(globe.layers[key]));
    },
  }, text);
  return b;
};

$('left').append(
  h('h1', {}, 'Uydu İzleyici'),
  search,
  results,
  h('h3', {}, 'Gruplar'),
  ...GROUPS.map(groupRow),
  h('h3', {}, 'Seçili uydu için göster'),
  h('div', { class: 'row wrap' }, layerButton('orbit', 'Yörünge'), layerButton('track', 'Yer izi'), layerButton('footprint', 'Görüş alanı')),
  h('details', { style: 'margin-top:14px' },
    h('summary', {}, 'TLE ile uydu ekle'),
    tleBox,
    h('div', { class: 'row' },
      h('button', { onclick: addTle }, 'Ekle'),
      h('button', {
        onclick: () => {
          saved.tle = '';
          persist();
          void loadGroup(GROUPS[0]!);
          tleMsg.className = 'small';
          tleMsg.textContent = 'Eklediğiniz uydular silindi.';
        },
      }, 'Eklediklerimi sil'),
    ),
    tleMsg,
  ),
  source,
);

// ---------------------------------------------------------------- sağ panel

const field = (label: string) => {
  const dd = h('dd', {}, '–');
  return { dd, node: h('div', {}, h('dt', {}, label), dd) };
};
const F = {
  lat: field('Enlem'), lon: field('Boylam'), alt: field('İrtifa'),
  speed: field('Hız'), period: field('Periyot'), light: field('Işık'),
  el: field('Yükselim'), az: field('Azimut'), range: field('Uzaklık'), dop: field('Doppler'),
};
const title = h('h2', {}, 'Yükleniyor');
const sub = h('div', { class: 'small muted num' });
const followBtn = h('button', {
  'aria-pressed': 'false',
  onclick: () => {
    globe.follow = !globe.follow;
    followBtn.setAttribute('aria-pressed', String(globe.follow));
    if (globe.follow) focusSat();
  },
}, 'Takip et');
const stationSel = h('select', { 'aria-label': 'Yer istasyonu', onchange: () => setStation(stationSel.value) });
const minElSel = h('select', {
  'aria-label': 'En düşük yükselim',
  onchange: () => {
    saved.minEl = Number(minElSel.value);
    persist();
    recompute();
  },
}, ...[0, 5, 10, 20, 30].map((v) => h('option', { value: String(v) }, v ? `${v}° üstü` : 'Ufuk üstü')));
const status = h('div', { class: 'big' });
const statusSub = h('div', { class: 'small muted' });
const body = h('div', { role: 'tabpanel' });
const tabs = ([['passes', 'Geçişler'], ['sky', 'Gökyüzü'], ['stations', 'İstasyonlar'], ['close', 'Yaklaşma']] as const).map(([id, text]) =>
  h('button', { role: 'tab', 'data-tab': id, onclick: () => setTab(id) }, text),
);
const satView = h('div', {},
  h('div', { class: 'row', style: 'align-items:flex-start' }, h('div', { class: 'grow' }, title, sub), followBtn),
  h('dl', { class: 'stats' }, F.lat.node, F.lon.node, F.alt.node, F.speed.node, F.period.node, F.light.node),
  h('div', { class: 'row' }, h('div', { class: 'grow' }, stationSel), h('div', { style: 'width:128px' }, minElSel)),
  h('div', { class: 'sky' }, status, statusSub, h('dl', { class: 'stats' }, F.el.node, F.az.node, F.range.node, F.dop.node)),
  h('div', { class: 'tabs', role: 'tablist' }, ...tabs),
  body,
);

/** Yakın geçiş taramasının son listesi; veri değişmedikçe yeniden kurulmaz. */
let bright: GroupData | null = null;
let known: { from: GroupData[]; all: Map<number, Sat> } | null = null;
const close = createClose({
  async sats() {
    await loaded;
    // Kapalı gruplar da taranır; bu onları haritada açmaz
    const tries = await Promise.allSettled(GROUPS.filter((g) => g.id !== 'custom' && !data.has(g.id)).map(async (g) => data.set(g.id, await fetchGroup(g))));
    bright ??= await fetchBright().catch(() => null);
    const from = [...data.values(), ...(bright ? [bright] : [])];
    const failed = tries.find((r) => r.status === 'rejected');
    const missing = !!failed || !bright;
    if (!from.some((d) => d.sats.length)) throw new Error((failed?.reason as Error | undefined)?.message ?? 'veri yok');
    if (known?.from.length !== from.length || !known.from.every((d, i) => d === from[i])) {
      const all = new Map<number, Sat>();
      for (const s of from.flatMap((d) => d.sats)) if (!all.has(s.id)) all.set(s.id, s);
      known = { from, all };
    }
    return { all: known.all, missing };
  },
  time: () => simT,
  show(other, t) {
    globe.setOther(other && makeSatrec(other.omm), other?.name);
    if (!other || t === undefined) return;
    jump(t);
    focusSat(11);
  },
});

let mode: Mode = 'sat';
const plan = createPlan({
  settings: saved.plan,
  save: persist,
  stations: () => saved.stations,
  async sats() {
    const g = GROUPS.find((x) => x.id === 'resource')!;
    let d = data.get(g.id);
    if (!d) data.set(g.id, (d = await fetchGroup(g)));
    return new Map(d.sats.map((s) => [s.id, s]));
  },
  pickGround: startGroundPick,
  area: (a) => globe.setArea(a),
  show(o) {
    if (!o) return globe.setSwath(null);
    const s = data.get('resource')?.sats.find((x) => x.id === o.norad);
    if (!s) return;
    selectSat(s);
    globe.setSwath(swathEdges(SENSORS.find((x) => x.norad === o.norad)!, rec!, o, 80));
    globe.lookAtPoint(saved.plan.lat, saved.plan.lon, 9.5);
    jump(o.t);
  },
});
const night = createNight({
  settings: saved.night,
  save: persist,
  stations: () => saved.stations,
  pickGround: startGroundPick,
  tip,
  time: () => simT,
  show(s, t) {
    selectSat(s);
    globe.lookAtPoint(saved.night.lat, saved.night.lon, 14);
    jump(t);
  },
  share: (s) => void share({ mode: 'night', ...satRef(s.sat), t: s.t, camera: { lat: saved.night.lat, lon: saved.night.lon, dist: 14 } }),
});
/** Uyduları yörüngeleriyle birlikte, noktanın biraz yanından gösterir. */
const gnssCamera = () => globe.lookAtPoint(saved.gnss.lat - Math.sign(saved.gnss.lat || 1) * 25, saved.gnss.lon + 35, 110);
const gnss = createGnss({
  settings: saved.gnss,
  save: persist,
  stations: () => saved.stations,
  async sats() {
    const g = GROUPS.find((x) => x.id === 'gnss')!;
    let d = data.get(g.id);
    if (!d) data.set(g.id, (d = await fetchGroup(g)));
    return d.sats;
  },
  pickGround(done) {
    globe.lookAtPoint(saved.gnss.lat, saved.gnss.lon, 16);
    startGroundPick((p) => {
      done(p);
      gnssCamera();
    });
  },
  tip,
  jump,
  time: () => simT,
  show: (o, list) => globe.setGnss(o, list),
});
const MODES = [['sat', 'Uydu'], ['night', 'Bu gece'], ['plan', 'Görüntüleme'], ['gnss', 'GNSS']] as const;
const modes = MODES.map(([id, text]) => h('button', { role: 'tab', onclick: () => setMode(id) }, text));
$('right').append(h('div', { class: 'tabs modes', role: 'tablist' }, ...modes), satView, night.root, plan.root, gnss.root);

function setMode(m: typeof mode) {
  const from = mode;
  mode = m;
  modes.forEach((b, i) => b.setAttribute('aria-selected', String(MODES[i]![0] === m)));
  satView.hidden = m !== 'sat';
  plan.root.hidden = m !== 'plan';
  night.root.hidden = m !== 'night';
  gnss.root.hidden = m !== 'gnss';
  globe.view = m;
  stopGroundPick();
  if (m === 'gnss') {
    gnss.open();
    if (from !== 'gnss') gnssCamera();
  } else {
    gnss.close();
    if (from === 'gnss' && m !== 'plan') globe.lookAtPoint(saved.gnss.lat, saved.gnss.lon, 26);
  }
  if (m === 'night') night.open();
  else night.close();
  if (m === 'plan') {
    plan.open();
    globe.lookAtPoint(saved.plan.lat, saved.plan.lon, Math.min(globe.camera.position.length(), 14));
  }
}

function setTab(id: typeof tab) {
  if (id !== 'close') close.hide();
  tab = id;
  drawTab();
}

let liveParts: Live[] = [];
let listKey = '';

function drawTab() {
  for (const b of tabs) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
  liveParts = [];
  tip(null);
  if (!rec) {
    body.replaceChildren();
    return;
  }
  if (tab === 'passes') drawPasses();
  else if (tab === 'sky') drawSky();
  else if (tab === 'stations') drawStations();
  else {
    body.replaceChildren(close.root);
    close.open(sat!);
  }
  for (const l of liveParts) l.update(simT);
}

/** Zaman ilerledikçe biten geçişler listeden düşer. */
const upcoming = () => passes.filter((p) => p.los >= simT && (!onlyVisible || p.visible));
const keyOf = () => `${upcoming().length}/${upcoming()[0]?.aos}`;

function drawPasses() {
  listKey = keyOf();
  const list = upcoming();
  const rows: HTMLElement[] = [];
  let last = '';
  for (const p of list) {
    const d = day(p.aos);
    if (d !== last) rows.push(h('tr', { class: 'day' }, h('td', { colspan: '5' }, d)));
    last = d;
    const open = () => {
      picked = p;
      setTab('sky');
    };
    rows.push(
      h('tr', { class: `pass${p === picked ? ' on' : ''}`, tabindex: '0', onclick: open, onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && open() },
        h('td', {}, p.openStart ? 'sürekli' : hhmm(p.aos)),
        h('td', {}, `${compass(p.aosAz)} → ${compass(p.losAz)}`),
        h('td', {}, `${num(p.maxEl)}°`),
        h('td', {}, p.openStart || p.openEnd ? '–' : duration(p.los - p.aos)),
        h('td', { class: 'eye' }, p.visible ? 'gözle' : ''),
      ),
    );
  }
  const box = h('input', {
    type: 'checkbox',
    checked: onlyVisible,
    onchange: () => {
      onlyVisible = box.checked;
      drawTab();
    },
  });
  body.replaceChildren(
    h('label', { class: 'row small', style: 'margin-bottom:8px;cursor:pointer' }, box, 'Yalnızca çıplak gözle görülebilenler'),
    list.length
      ? h('table', {}, h('thead', {}, h('tr', {}, ...['Başlangıç', 'Yön', 'En yüksek', 'Süre', ''].map((t) => h('th', {}, t)))), h('tbody', {}, ...rows))
      : h('p', { class: 'muted' }, onlyVisible && passes.some((p) => p.los >= simT) ? 'Bu aralıkta çıplak gözle görülebilen geçiş yok.' : `Bu aralıkta ${station().name} üzerinden geçiş yok.`),
  );
}

const currentOrNext = () => passes.find((p) => p.los >= simT) ?? null;

function drawSky() {
  const p = picked ?? currentOrNext();
  if (!p) {
    body.replaceChildren(h('p', { class: 'muted' }, `Bu aralıkta ${station().name} üzerinden geçiş yok.`));
    return;
  }
  picked = p;
  const pts = samplePass(rec!, station(), p, Math.max(2000, (p.los - p.aos) / 240));
  const polar = polarPlot(pts, tip);
  const dopBox = h('div');
  const drawDoppler = () => {
    const d = dopplerPlot(pts, saved.freq * 1e6, tip);
    liveParts = [polar, d];
    d.update(simT);
    dopBox.replaceChildren(d.root);
  };
  const freq = h('input', {
    type: 'number', min: '1', max: '100000', step: 'any', value: saved.freq, style: 'width:110px', 'aria-label': 'Frekans, MHz',
    oninput: () => {
      const v = Number(freq.value);
      if (!(v > 0 && v <= 100000)) return;
      saved.freq = v;
      persist();
      drawDoppler();
    },
  });
  const i = passes.indexOf(p);
  const step = (k: number) => h('button', { disabled: !passes[i + k], 'aria-label': k < 0 ? 'Önceki geçiş' : 'Sonraki geçiş', onclick: () => ((picked = passes[i + k]!), drawTab()) }, k < 0 ? '‹' : '›');
  body.replaceChildren(
    h('div', { class: 'row' }, step(-1),
      h('div', { class: 'grow num', style: 'text-align:center' }, h('strong', {}, `${day(p.aos)}, ${hhmm(p.aos)}–${hhmm(p.los)}`)),
      step(1), h('button', { onclick: () => jump(p.aos) }, 'Bu ana git'), h('button', { onclick: () => void share({ mode: 'sat', ...satRef(sat!), t: Math.max(p.aos, base - BEFORE), tab: 'sky' }) }, 'Paylaş')),
    h('p', { class: 'small muted', style: 'margin:8px 0 0' },
      p.visible
        ? `Çıplak gözle ${clock(p.visible.start)}–${clock(p.visible.end)} arasında görülebilir, bu aralıkta en çok ${num(p.visible.maxEl)}° yükselir. Hesap uydunun parlaklığını içermez; küçük uydular seçilemeyebilir.`
        : pts.some((x) => x.sunlit) ? 'Gökyüzü aydınlık ya da uydu alçakta veya çok uzakta olduğundan çıplak gözle görülmez.' : 'Uydu Dünya’nın gölgesinde olduğundan çıplak gözle görülmez.'),
    h('div', { class: 'polar' }, polar.root),
    h('div', { class: 'legend' }, h('span', {}, h('i'), 'Geçiş yolu'), h('span', {}, h('i', { class: 'o' }), 'Çıplak gözle görülebilir')),
    h('div', { class: 'row', style: 'margin:18px 0 6px' }, h('strong', { class: 'grow small' }, 'Doppler kayması (kHz)'), freq, h('span', { class: 'small muted' }, 'MHz')),
    dopBox,
  );
  drawDoppler();
}

let onGround: ((p: { lat: number; lon: number }) => void) | null = null;
function startGroundPick(done: (p: { lat: number; lon: number }) => void) {
  onGround = done;
  canvas.classList.add('pickground');
}
function stopGroundPick() {
  onGround = null;
  canvas.classList.remove('pickground');
}
/** Bir kez kurulur; panel yeniden çizilse de yazılanlar kaybolmaz. */
const stationForm = (() => {
  const name = h('input', { placeholder: 'Ad', 'aria-label': 'İstasyon adı', maxlength: '40' });
  const lat = h('input', { type: 'number', step: 'any', min: '-90', max: '90', placeholder: 'Enlem', 'aria-label': 'Enlem' });
  const lon = h('input', { type: 'number', step: 'any', min: '-180', max: '180', placeholder: 'Boylam', 'aria-label': 'Boylam' });
  const alt = h('input', { type: 'number', step: 'any', placeholder: 'Rakım m', 'aria-label': 'Rakım, metre' });
  const msg = h('div', { class: 'small', role: 'status' });
  const fill = (la: number, lo: number, al?: number | null) => {
    lat.value = la.toFixed(4);
    lon.value = lo.toFixed(4);
    if (al != null) alt.value = al.toFixed(0);
  };
  const form = h('details', {},
    h('summary', {}, 'İstasyon ekle'),
    name,
    h('div', { class: 'row' }, lat, lon, alt),
    h('div', { class: 'row wrap' },
      h('button', {
        onclick: () => {
          msg.className = 'small';
          msg.textContent = 'Dünya üzerinde bir noktaya tıklayın.';
          startGroundPick((p) => {
            fill(p.lat, p.lon);
            msg.textContent = '';
          });
        },
      }, 'Haritadan seç'),
      h('button', {
        onclick: () => {
          msg.className = 'small';
          msg.textContent = 'Konum alınıyor…';
          navigator.geolocation.getCurrentPosition(
            (p) => {
              fill(p.coords.latitude, p.coords.longitude, p.coords.altitude);
              msg.textContent = '';
            },
            () => {
              msg.className = 'small warn';
              msg.textContent = 'Konum alınamadı. Enlem ve boylamı elle girebilirsiniz.';
            },
            { timeout: 10_000 },
          );
        },
      }, 'Konumumu kullan'),
      h('button', {
        onclick: () => {
          const [la, lo, al] = [lat.valueAsNumber, lon.valueAsNumber, alt.valueAsNumber || 0];
          if (!(Math.abs(la) <= 90 && Math.abs(lo) <= 180)) {
            msg.className = 'small warn';
            msg.textContent = 'Enlem −90 ile 90, boylam −180 ile 180 arasında olmalı.';
            return;
          }
          const s: Station = { id: `s${Date.now()}`, name: name.value.trim() || `${num(la, 2)}, ${num(lo, 2)}`, lat: la, lon: lo, alt: al };
          saved.stations.push(s);
          form.open = false;
          for (const f of [name, lat, lon, alt]) f.value = '';
          msg.textContent = '';
          setStation(s.id);
        },
      }, 'Ekle'),
    ),
    msg,
  );
  return form;
})();

function drawStations() {
  const cards = saved.stations.map((s) => {
    const list = s.id === saved.station ? passes : findPasses(rec!, s, base - BEFORE, base + AFTER, saved.minEl);
    const strip = passStrip(list, base - BEFORE, base + AFTER, tip, (p) => {
      setStation(s.id);
      picked = passes.find((x) => Math.abs(x.tMax - p.tMax) < 1000) ?? null;
      setTab('sky');
    }, 9);
    liveParts.push(strip);
    const day1 = list.filter((p) => p.los >= base && p.aos < base + 24 * HOUR);
    const total = day1.reduce((a, p) => a + Math.min(p.los, base + 24 * HOUR) - Math.max(p.aos, base), 0);
    const next = list.find((p) => p.los >= simT);
    return h('div', {},
      h('div', { class: 'head' },
        h('button', { class: 'name', onclick: () => setStation(s.id), title: 'Bu istasyonu seç' }, s.name),
        h('span', { class: 'small muted num grow' }, s.id === saved.station ? 'seçili' : ''),
        h('span', { class: 'small num' }, next ? `sonraki ${hhmm(Math.max(next.aos, simT))}, ${num(next.maxEl)}°` : 'geçiş yok'),
        saved.stations.length > 1 && h('button', { class: 'x', 'aria-label': `${s.name} istasyonunu sil`, title: 'Sil', onclick: () => removeStation(s.id) }, '✕'),
      ),
      strip.root,
      h('div', { class: 'small muted num' }, day1.length ? `24 saatte ${day1.length} geçiş, toplam ${duration(total)}` : '24 saatte geçiş yok'),
    );
  });
  body.replaceChildren(
    h('p', { class: 'small muted', style: 'margin:0 0 12px' }, 'Zaman çubuğuyla aynı 48 saat. Çubuk yüksekliği geçişin en yüksek açısını gösterir.'),
    h('div', { class: 'stations' }, ...cards),
    h('div', { style: 'margin-top:14px' }, stationForm),
  );
}

// ---------------------------------------------------------------- zaman çubuğu

const when = h('div', { class: 'when num' });
const playBtn = h('button', { onclick: () => setPlaying(!playing), style: 'min-width:82px' }, 'Duraklat');
const rates = [1, 10, 60, 300].map((r) => h('button', { 'data-rate': String(r), onclick: () => setRate(r), 'aria-label': `${r} kat hız` }, `${r}×`));
const nowBtn = h('button', { onclick: goLive }, 'Şimdi');
const utcBtn = h('button', {
  onclick: () => {
    saved.utc = !saved.utc;
    setUtc(saved.utc);
    persist();
    drawUtc();
    drawTimeline();
    drawTab();
    plan.redraw();
    gnss.redraw();
    night.redraw();
  },
});
const drawUtc = () => (utcBtn.textContent = saved.utc ? 'UTC' : 'Yerel saat');
const slider = h('input', { type: 'range', min: '0', max: String((BEFORE + AFTER) / 10_000), step: '1', 'aria-label': 'Zaman' });
slider.addEventListener('input', () => {
  dragging = true;
  live = false;
  simT = base - BEFORE + Number(slider.value) * 10_000;
  tick();
});
slider.addEventListener('change', () => (dragging = false));
const stripBox = h('div');
const ticks = h('div', { id: 'ticks' });
$('bar').append(
  h('div', { class: 'row' }, h('div', { class: 'row' }, when, nowBtn, utcBtn, h('button', { title: 'Bu ekranın bağlantısını kopyalar; bağlantı seçtiğiniz konumu içerir', onclick: () => void share(currentView()) }, 'Paylaş')), h('div', { class: 'row' }, playBtn, ...rates)),
  h('div', { id: 'timeline' }, stripBox, slider, ticks),
);

let timelineStrip: Live | null = null;
function drawTimeline() {
  const [a, b] = [base - BEFORE, base + AFTER];
  timelineStrip = passStrip(passes, a, b, tip, (p) => {
    picked = p;
    jump(p.aos);
    setTab('sky');
  });
  stripBox.replaceChildren(timelineStrip.root);
  const marks: HTMLElement[] = [];
  const pos = (t: number) => `left:${((t - a) / (b - a)) * 100}%`;
  const now = Date.now();
  const first = new Date(a);
  first.setMinutes(0, 0, 0);
  for (let t = first.getTime() + HOUR, i = 0; t < b; t += HOUR) {
    const hour = Number(hhmm(t).slice(0, 2));
    if (hour % 6 || Math.abs(t - now) < 2.2 * HOUR || t - a < HOUR || b - t < HOUR) continue;
    marks.push(h('span', { style: pos(t), class: i++ % 2 ? 'minor' : '' }, hour ? hhmm(t) : day(t)));
  }
  if (now > a && now < b) marks.push(h('span', { style: pos(now), class: 'now' }, 'şimdi'));
  ticks.replaceChildren(...marks);
}

// ---------------------------------------------------------------- paylaşım

const toastEl = h('div', { id: 'toast', role: 'status', hidden: true });
document.body.append(toastEl);
let toastTimer = 0;
function toast(ms: number, ...kids: (Node | string)[]) {
  toastEl.replaceChildren(...kids);
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (toastEl.hidden = true), ms);
}

/** Elle eklenen TLE'ler başkasında bulunmaz; bağlantıya konmaz. */
const satRef = (s: Sat): Pick<LinkView, 'sat' | 'group'> => (s.group.id === 'custom' ? {} : { sat: s.id, group: s.group.id });

function currentView(): LinkView {
  const v: LinkView = { mode, ...(sat && satRef(sat)), camera: globe.viewpoint };
  if (!live) v.t = simT;
  if (mode === 'sat') v.tab = tab;
  const n = mode === 'night' && night.picked();
  if (n) Object.assign(v, satRef(n.sat), { t: n.t });
  const p = mode === 'plan' && plan.picked();
  if (p) v.t = p.t;
  return v;
}

async function share(v: LinkView) {
  if (v.mode === 'sat') {
    const { lat, lon, alt } = station();
    Object.assign(v, { place: { lat, lon, alt }, minEl: saved.minEl });
  } else {
    const { lat, lon } = saved[v.mode];
    v.place = { lat, lon, alt: 0 };
    if (v.mode === 'night') v.limit = saved.night.limit;
    else if (v.mode === 'plan') Object.assign(v, { sizeKm: saved.plan.sizeKm, days: saved.plan.days, offSats: saved.plan.off });
    else Object.assign(v, { mask: saved.gnss.mask, offSystems: saved.gnss.off, obstruction: saved.gnss.obstruction });
  }
  const url = location.origin + location.pathname + encodeLink(v);
  const lost = v.sat === undefined && sat?.group.id === 'custom' ? ' Elle eklediğiniz uydu bağlantıya konamadı.' : '';
  // Telefonda sistemin paylaşım menüsü; vazgeçilirse sessiz kal
  if (navigator.share && matchMedia('(pointer: coarse)').matches) {
    try {
      await navigator.share({ title: 'Uydu İzleyici', url });
      return;
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    toast(5000, `Bağlantı kopyalandı. Seçtiğiniz konumu da içerir.${lost}`);
  } catch {
    const box = h('input', { value: url, readonly: true, 'aria-label': 'Paylaşım bağlantısı' });
    toast(30_000, `Bağlantıyı buradan kopyalayın; seçtiğiniz konumu da içerir.${lost}`, box);
    box.select();
  }
}

/** Bağlantıdaki uydu kapalı bir grupta olabilir; grup açılmadan yalnızca o uydu alınır. */
async function openLinkedSat(v: LinkView, loaded: Promise<unknown>) {
  await loaded;
  if (v.sat === undefined || sat?.id === v.sat) return;
  const find = (l?: Sat[]) => l?.find((s) => s.id === v.sat);
  let s: Sat | undefined;
  const g = GROUPS.find((x) => x.id === v.group && x.id !== 'custom');
  try {
    if (g) {
      const d = data.get(g.id) ?? (await fetchGroup(g));
      data.set(g.id, d);
      s = find(d.sats);
    }
    if (!s && g?.id === 'visual') s = find((await fetchBright()).sats);
  } catch {
    // Aşağıda bildirilir
  }
  // Beklerken kullanıcı başka bir uydu seçmiş olabilir
  if (saved.sat !== v.sat) return;
  if (s) selectSat(s);
  else {
    toast(8000, 'Bağlantıdaki uydunun yörünge verisi bulunamadı.');
    const mine = active.find((x) => x.id === borrowed.get('sat')?.original) ?? active[0];
    if (mine) selectSat(mine);
  }
}

function openLink(v: LinkView) {
  const list = v.mode === 'night' ? night : v.mode === 'plan' ? plan : null;
  if (v.t !== undefined && v.sat !== undefined) list?.focus(v.sat, v.t);
  setMode(v.mode);
  if (v.camera) globe.lookAtPoint(v.camera.lat, v.camera.lon, v.camera.dist);
  else if (v.place) globe.lookAtPoint(v.place.lat, v.place.lon, 14);
  // Dar ekranda paneller kapalı başlar; paylaşılan bilgi panelde
  if (innerWidth <= 820 && (v.mode !== 'sat' || v.tab === 'sky' || v.tab === 'close')) mobile[1]!.click();
  const days = v.t === undefined ? 0 : Math.abs(v.t - Date.now()) / 86400_000;
  if (days > 5) toast(10_000, `Bağlantıdaki an ${num(days)} gün ${v.t! < Date.now() ? 'önce' : 'sonra'}; bugünkü yörünge verisiyle ${days > 30 ? 'konumlar güvenilir değildir' : 'konumlar yaklaşıktır'}.`);
}
addEventListener('hashchange', () => decodeLink(location.hash) && location.reload());

function setPlaying(v: boolean) {
  playing = v;
  if (!v) live = false;
  drawPlay();
}
function setRate(r: number) {
  rate = r;
  playing = true;
  live = r === 1 && Math.abs(simT - Date.now()) < 1500;
  drawPlay();
}
function drawPlay() {
  playBtn.textContent = playing ? 'Duraklat' : 'Oynat';
  for (const b of rates) b.setAttribute('aria-pressed', String(playing && Number(b.dataset.rate) === rate));
}
function goLive() {
  rate = 1;
  playing = live = true;
  simT = Date.now();
  picked = null;
  drawPlay();
  rebase(simT);
}
function jump(t: number) {
  live = false;
  simT = t;
  tick();
}
function rebase(t: number) {
  base = t;
  recompute();
}

// ---------------------------------------------------------------- seçim ve hesap

function selectSat(s: Sat) {
  let r: SatRec;
  try {
    r = makeSatrec(s.omm);
  } catch {
    return;
  }
  sat = s;
  rec = r;
  picked = null;
  saved.sat = s.id;
  persist();
  title.textContent = s.name;
  globe.select(r, s.name);
  recompute();
}

function focusSat(from = globe.camera.position.length()) {
  const st = rec && temeState(rec, simT);
  if (!st) return;
  const p = subPoint(st.r, simT);
  globe.lookAtPoint(p.lat, p.lon, Math.max(from, (length(st.r) / 1000) * 1.6));
}

function setStation(id: string) {
  saved.station = id;
  picked = null;
  persist();
  drawStationOptions();
  recompute();
}
function removeStation(id: string) {
  saved.stations = saved.stations.filter((s) => s.id !== id);
  setStation(saved.station === id ? saved.stations[0]!.id : saved.station);
}
function drawStationOptions() {
  stationSel.replaceChildren(...saved.stations.map((s) => h('option', { value: s.id }, s.name)));
  stationSel.value = saved.station;
  globe.setStations(saved.stations, saved.station);
}

function recompute() {
  const old = picked;
  passes = rec ? findPasses(rec, station(), base - BEFORE, base + AFTER, saved.minEl) : [];
  // Seçili geçiş yeni listede de varsa seçimi koru
  picked = old ? (passes.find((p) => Math.abs(p.tMax - old.tMax) < 60_000) ?? null) : null;
  drawTimeline();
  drawTab();
  tick();
}

/** Sayısal alanlar; saniyede birkaç kez çalışır. */
function tick() {
  when.textContent = `${day(simT)} ${clock(simT)}`;
  nowBtn.setAttribute('aria-pressed', String(live));
  if (!dragging) slider.value = String((simT - base + BEFORE) / 10_000);
  timelineStrip?.update(simT);
  for (const l of liveParts) l.update(simT);
  gnss.update(simT);
  night.update(simT);
  if (!rec || !sat) return;

  const age = Math.abs(simT - epochMs(rec)) / 86400_000;
  sub.textContent = `NORAD ${sat.id}, yörünge verisi ${num(age, 1)} gün uzakta`;
  sub.className = `small num ${age > 5 ? 'warn' : 'muted'}`;
  const st = temeState(rec, simT);
  if (!st) {
    status.textContent = 'Konum hesaplanamıyor';
    statusSub.textContent = 'Uydu atmosfere girmiş ya da yörünge verisi çok eski olabilir.';
    for (const f of Object.values(F)) f.dd.textContent = '–';
    return;
  }
  const g = subPoint(st.r, simT);
  F.lat.dd.textContent = `${num(Math.abs(g.lat), 2)}° ${g.lat >= 0 ? 'K' : 'G'}`;
  F.lon.dd.textContent = `${num(Math.abs(g.lon), 2)}° ${g.lon >= 0 ? 'D' : 'B'}`;
  F.alt.dd.textContent = `${num(g.alt)} km`;
  F.speed.dd.textContent = `${num(length(st.v), 2)} km/s`;
  const P = periodMinutes(rec);
  F.period.dd.textContent = P < 200 ? `${num(P, 1)} dk` : `${num(P / 60, 1)} sa`;
  F.light.dd.textContent = isSunlit(st.r, simT) ? 'Güneşte' : 'Gölgede';

  const l = lookAt(rec, stationFrame(station()), simT)!;
  F.el.dd.textContent = `${num(apparentEl(l.el), 1)}°`;
  F.az.dd.textContent = `${num(l.az)}° ${compass(l.az)}`;
  F.range.dd.textContent = `${num(l.range)} km`;
  const d = dopplerShift(saved.freq * 1e6, l.rangeRate) / 1000;
  F.dop.dd.textContent = `${d >= 0 ? '+' : '−'}${num(Math.abs(d), 2)} kHz`;
  F.dop.node.title = `${num(saved.freq, 3)} MHz için`;

  const p = currentOrNext();
  const radius = `Görüş alanı yarıçapı ${num(Math.max(0, footprintRadiusKm(st.r, trueEl(saved.minEl))))} km`;
  if (!p) {
    status.textContent = 'Yakında geçiş yok';
    statusSub.textContent = `36 saatlik listede ${station().name} için geçiş bulunmuyor. ${radius}`;
  } else if (p.aos <= simT) {
    status.textContent = 'Şu an görüş alanında';
    statusSub.textContent = p.openEnd ? `Liste boyunca görüş alanında kalıyor. ${radius}` : `${duration(p.los - simT)} sonra çıkıyor. ${radius}`;
  } else {
    status.textContent = `${duration(p.aos - simT)} sonra geçiyor`;
    statusSub.textContent = `${hhmm(p.aos)}, ${compass(p.aosAz)} yönünden, en çok ${num(p.maxEl)}°. ${radius}`;
  }
  if (tab === 'passes' && keyOf() !== listKey) drawPasses();
}

// ---------------------------------------------------------------- fare

let down: [number, number] | null = null;
canvas.addEventListener('pointerdown', (e) => (down = [e.clientX, e.clientY]));
canvas.addEventListener('pointerup', (e) => {
  const moved = !down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5;
  down = null;
  if (moved) return;
  if (onGround) {
    const p = globe.pickGround(e.clientX, e.clientY);
    if (p) {
      const done = onGround;
      stopGroundPick();
      done(p);
    }
    return;
  }
  const i = globe.pick(e.clientX, e.clientY, e.pointerType === 'touch' ? 22 : 12);
  if (active[i]) {
    selectSat(active[i]!);
    setMode('sat');
  }
});
let hover: PointerEvent | null = null;
canvas.addEventListener('pointermove', (e) => (hover = down || e.pointerType === 'touch' ? null : e));
canvas.addEventListener('pointerleave', () => {
  hover = null;
  tip(null);
});
function drawHover() {
  if (!hover) {
    if (down) tip(null);
    return;
  }
  const s = active[globe.pick(hover.clientX, hover.clientY)];
  canvas.classList.toggle('point', !!s);
  tip(s ? hover : null, s ? [s.name, s.group.name] : []);
}

addEventListener('keydown', (e) => {
  if (e.code === 'Space' && !(e.target as HTMLElement).closest('input, textarea, select, button, summary')) {
    setPlaying(!playing);
    e.preventDefault();
  }
});

// ---------------------------------------------------------------- dar ekran

const mobile = ([['left', 'Uydular'], ['right', 'Hesaplamalar']] as const).map(([id, text]) =>
  h('button', {
    'aria-pressed': 'false',
    onclick: () => {
      const open = !$(id).classList.contains('open');
      for (const [i, other] of (['left', 'right'] as const).entries()) {
        $(other).classList.toggle('open', other === id && open);
        mobile[i]!.setAttribute('aria-pressed', String(other === id && open));
      }
      layout();
    },
  }, text),
);
$('mobile').append(...mobile);
function layout() {
  const narrow = innerWidth <= 820;
  const open = narrow && (['left', 'right'].some((id) => $(id).classList.contains('open')));
  globe.setInsets(narrow ? 0 : $('left').offsetWidth, narrow ? 0 : $('right').offsetWidth, $('bar').offsetHeight + (narrow ? 48 : 0) + (open ? $('left').offsetHeight || $('right').offsetHeight : 0));
}
addEventListener('resize', layout);

// ---------------------------------------------------------------- döngü

let prev = performance.now();
let lastTick = 0;
function loop(now: number) {
  const dt = Math.min(now - prev, 1000);
  prev = now;
  if (live) simT = Date.now();
  else if (playing && !dragging) simT += dt * rate;

  // Worker boşsa ve son kareden yeterince uzaklaşıldıysa yeni konum iste
  const gap = lastFrame ? Math.abs(simT - lastFrame.t) : Infinity;
  if (!busy && active.length && (gap > 20_000 || (lastFrame && gap > 0 && now - lastFrame.at > 1000))) {
    busy = true;
    post({ type: 'propagate', t: simT });
  }
  globe.render(simT, trueEl(saved.minEl));
  if (now - lastTick > 200) {
    lastTick = now;
    if (!dragging && (simT < base - BEFORE || simT > base + AFTER || (live && simT - base > HOUR / 2))) rebase(simT);
    tick();
    drawHover();
  }
  requestAnimationFrame(loop);
}

minElSel.value = String(saved.minEl);
drawUtc();
drawPlay();
drawStationOptions();
drawTimeline();
drawTab();
setMode('sat');
layout();
if (link) openLink(link);
// Küçük gruplar önce: seçili uydu ve panel, binlerce Starlink'i beklemesin
const BIG = ['oneweb', 'starlink'];
const wanted = GROUPS.filter((g) => on.has(g.id));
const loaded = Promise.all(wanted.filter((g) => !BIG.includes(g.id)).map(loadGroup))
  .then(() => Promise.all(wanted.filter((g) => BIG.includes(g.id)).map(loadGroup)));
void loaded.finally(() => globe.loadDetail());
if (link) void openLinkedSat(link, loaded);
// Uzun süre açık kalan sayfada yörünge verisini tazele (sunucu zaten önbellekli)
setInterval(() => {
  for (const g of GROUPS) if (on.has(g.id) && g.id !== 'custom') void loadGroup(g);
}, 2 * HOUR);
requestAnimationFrame(loop);

if (import.meta.env.DEV) {
  Object.assign(window, { __app: { globe, stats, jump, get t() { return simT; }, get passes() { return passes; }, get active() { return active; } } });
}
