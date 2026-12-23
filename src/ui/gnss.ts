import { fetchGnssStatus, type GnssStatus, type Sat } from '../catalog';
import { dop, horizon, rating, SYSTEMS, type Obstruction, type SkyTable, type System } from '../core/gnss';
import { compass, DEG, ecefState, lookFrom, makeSatrec, stationFrame, type SatRec, type Station, type Vec3 } from '../core/orbit';
import type { SkyReply, SkyRequest } from '../worker/sky';
import type { Live } from './charts';
import { duration, h, hhmm, num } from './dom';
import { dayPlot, dopText, skyPlot, type Epoch, type SkySat } from './gnss-charts';
import { createPlace, type Place } from './place';

export interface GnssSettings extends Place {
  off: System[];
  mask: number;
  obstruction: Obstruction;
}

interface Hooks {
  settings: GnssSettings;
  save(): void;
  stations(): Station[];
  /** GNSS grubunun yörünge verisi; gerekirse indirir */
  sats(): Promise<Sat[]>;
  pickGround(done: (p: Place) => void): void;
  tip(e: PointerEvent | null, rows?: string[]): void;
  jump(t: number): void;
  time(): number;
  /** Konum ve uydular değişince haritadaki çizimi günceller */
  show(origin: Place, sats: { p: Vec3; color: string; visible: boolean }[]): void;
}

interface Item {
  id: string;
  name: string;
  sys: System;
  sat: Sat;
  rec: SatRec;
  healthy: boolean;
  km: number;
}

const STEP = 5 * 60_000;
const DAY = 86400_000;
const STEPS = DAY / STEP + 1;
const FAMILY: [System, RegExp][] = [['G', /^(GPS|NAVSTAR)/], ['E', /GALILEO|^GSAT0/], ['R', /^COSMOS|GLONASS/], ['C', /^BEIDOU/]];
const TYPES: [Obstruction['type'], string][] = [['open', 'Açık alan'], ['street', 'İki yanı binalı cadde'], ['wall', 'Tek yönde bina ya da dağ'], ['yard', 'Avlu ya da çukur']];

/** Yayın bilgisi yoksa kod uydunun adından çıkarılır; Galileo ve GLONASS adlarında kod yoktur. */
function build(sats: Sat[], status: GnssStatus[] | null): Item[] {
  const byNorad = new Map(status?.map((s) => [s.norad, s]));
  return sats.flatMap((sat) => {
    const sys = FAMILY.find(([, re]) => re.test(sat.name))?.[0];
    const st = byNorad.get(sat.id);
    if (!sys || (status && !st)) return [];
    const prn = /PRN (\d+)/.exec(sat.name)?.[1];
    const id = st?.id ?? (prn ? `G${prn.padStart(2, '0')}` : (/\((C\d+)\)/.exec(sat.name)?.[1] ?? /\((\d{3})\)/.exec(sat.name)?.[1] ?? /GSAT0\d+/.exec(sat.name)?.[0].slice(4) ?? sat.name));
    try {
      return [{ id, name: sat.name, sys, sat, rec: makeSatrec(sat.omm), healthy: st?.healthy ?? true, km: st?.km ?? 0 }];
    } catch {
      return [];
    }
  });
}

export function createGnss(k: Hooks) {
  const set = k.settings;
  const worker = new Worker(new URL('../worker/sky.ts', import.meta.url), { type: 'module' });
  let request = 0;
  let pending = false;
  let items: Item[] = [];
  let status: GnssStatus[] | null = null;
  let statusAt = 0;
  let statusError = '';
  let table: SkyTable | null = null;
  let tableItems: Item[] = [];
  let chart: Live | null = null;
  let visible = false;
  let drawn = NaN;

  const msg = h('p', { class: 'small', role: 'status', style: 'margin:10px 0 0' });
  const note = (text: string, warn = false) => {
    msg.className = warn ? 'small warn' : 'small';
    msg.textContent = text;
  };
  const place = createPlace({ value: set, stations: k.stations, pickGround: k.pickGround, changed: () => (k.save(), compute()), message: note });

  const counts = new Map<System, HTMLElement>();
  const boxes = SYSTEMS.map((s) => {
    const count = h('span', { class: 'muted num' });
    counts.set(s.id, count);
    const box = h('input', {
      type: 'checkbox',
      checked: !set.off.includes(s.id),
      onchange: () => {
        set.off = box.checked ? set.off.filter((x) => x !== s.id) : [...set.off, s.id];
        apply();
      },
    });
    return h('label', {}, box, h('i', { style: `background:${s.color}` }), s.name, count);
  });

  const ob = set.obstruction;
  const mask = h('select', { 'aria-label': 'En düşük yükselim', onchange: () => ((set.mask = Number(mask.value)), apply()) },
    ...[0, 5, 10, 15, 20].map((v) => h('option', { value: String(v), selected: v === set.mask }, v ? `${v}° üstü` : 'Ufuk üstü')));
  const type = h('select', { 'aria-label': 'Çevre', onchange: () => ((ob.type = type.value as Obstruction['type']), apply()) },
    ...TYPES.map(([v, text]) => h('option', { value: v, selected: v === ob.type }, text)));
  const slider = (label: string, max: number, get: () => number, put: (v: number) => void) => {
    const input = h('input', { type: 'range', min: label === 'dir' ? '0' : '5', max: String(max), step: '5', value: String(get()), 'aria-label': label === 'dir' ? 'Engelin yönü' : 'Engelin yükselimi', oninput: () => (put(input.valueAsNumber), apply()) });
    const text = h('span', {});
    return { input, text, row: h('label', { class: 'slide small' }, text, input) };
  };
  const dir = slider('dir', 355, () => ob.dir, (v) => (ob.dir = v));
  const angle = slider('angle', 85, () => ob.angle, (v) => (ob.angle = v));

  const big = h('div', { class: 'big' });
  const bigSub = h('div', { class: 'small muted' });
  const cell = (label: string) => {
    const dd = h('dd', {}, '–');
    return { dd, node: h('div', {}, h('dt', {}, label), dd) };
  };
  const [cH, cV, cN] = [cell('Yatay (HDOP)'), cell('Dikey (VDOP)'), cell('Uydu')];
  const sky = skyPlot(k.tip);
  const dayBox = h('div');
  const summary = h('p', { class: 'small', style: 'margin:14px 0 10px' });
  const health = h('p', { class: 'small muted' });

  const edge = (az: number) => horizon(ob, set.mask, az);
  const enabled = (i: Item) => !set.off.includes(i.sys);

  /** Uydu listesi, konum ya da gün değişti: gökyüzü tablosu worker'da yeniden kurulur. */
  function compute() {
    if (!items.length) return;
    const t = k.time();
    // Geriye gidildiğinde pencere her adımda yeniden kurulmasın diye ortalanır
    const start = Math.floor((table && t < table.start ? t - DAY / 2 : t) / STEP) * STEP;
    tableItems = items;
    pending = true;
    worker.postMessage({ id: ++request, omms: items.map((i) => i.sat.omm), lat: set.lat, lon: set.lon, start, step: STEP, steps: STEPS } satisfies SkyRequest);
    drawNow();
  }
  worker.onmessage = (e: MessageEvent<SkyReply>) => {
    if (e.data.id !== request) return;
    pending = false;
    table = e.data;
    drawDay();
  };
  worker.onerror = () => {
    pending = false;
    note('Hesap yapılamadı. Sayfayı yenileyip yeniden deneyin.', true);
  };

  /** Süzgeç ya da engel değişti: tablo aynı kalır. */
  function apply() {
    k.save();
    drawControls();
    drawNow();
    drawDay();
  }

  function drawControls() {
    dir.row.hidden = ob.type === 'open' || ob.type === 'yard';
    angle.row.hidden = ob.type === 'open';
    dir.text.textContent = ob.type === 'street' ? `Uzanışı ${compass(ob.dir)}–${compass((ob.dir + 180) % 360)} (${ob.dir}°)` : `Yönü ${compass(ob.dir)} (${ob.dir}°)`;
    angle.text.textContent = `Yükselimi ${ob.angle}°`;
    angle.row.title = `10 m uzaktaki ${num(10 * Math.tan(ob.angle * DEG))} m yüksekliğe denk`;
  }

  function drawNow() {
    if (!visible || !items.length) return;
    const t = k.time();
    drawn = t;
    const f = stationFrame({ lat: set.lat, lon: set.lon, alt: 0 });
    const list: SkySat[] = [];
    const map: { p: Vec3; color: string; visible: boolean }[] = [];
    for (const i of items) {
      if (!enabled(i)) continue;
      const st = ecefState(i.rec, t);
      if (!st) continue;
      const l = lookFrom(f, st);
      const clear = l.el >= edge(l.az);
      const used = clear && i.healthy;
      const why = !i.healthy ? 'Kullanım dışı: uydu sağlıksız yayın bildiriyor' : !clear ? 'Engelin ya da açı sınırının altında' : i.km > 20 ? `Konumu yaklaşık, sapma ${num(i.km)} km` : undefined;
      list.push({ id: i.id, name: i.name, sys: i.sys, az: l.az, el: l.el, used, note: why });
      map.push({ p: st.r, color: SYSTEMS.find((s) => s.id === i.sys)!.color, visible: used });
    }
    sky.draw(list, edge);
    k.show(set, map);
    const used = list.filter((s) => s.used);
    const d = dop(used);
    big.textContent = d ? `PDOP ${dopText(d.pdop)}, ${rating(d.pdop)}` : 'Konum hesaplanamaz';
    const systems = new Set(used.map((s) => s.sys)).size;
    bigSub.textContent = d ? 'Uydu dizilişi ölçüm hatasını bu kadar kat büyütüyor.' : used.length ? `En az ${3 + systems} uydu ve uygun bir diziliş gerekir.` : 'Görünen uydu yok.';
    cH.dd.textContent = d ? dopText(d.hdop) : '–';
    cV.dd.textContent = d ? dopText(d.vdop) : '–';
    cN.dd.textContent = String(used.length);
    for (const s of SYSTEMS) counts.get(s.id)!.textContent = set.off.includes(s.id) ? '' : String(used.filter((x) => x.sys === s.id).length);
  }

  function drawDay() {
    chart = null;
    if (!table) return;
    const tb = table;
    const obstructed = ob.type !== 'open';
    const list: Epoch[] = [];
    for (let n = 0; n < tb.steps; n++) {
      const count: Record<System, number> = { G: 0, E: 0, R: 0, C: 0 };
      const free: { az: number; el: number; sys: System }[] = [];
      const used: typeof free = [];
      tableItems.forEach((i, r) => {
        const el = tb.el[r * tb.steps + n]!;
        if (!i.healthy || el < set.mask || !enabled(i)) return;
        const s = { az: tb.az[r * tb.steps + n]!, el, sys: i.sys };
        free.push(s);
        if (el < edge(s.az)) return;
        used.push(s);
        count[i.sys]++;
      });
      list.push({ t: tb.start + n * tb.step, dop: dop(used), open: obstructed ? (dop(free)?.pdop ?? null) : null, count });
    }
    chart = dayPlot(list, obstructed, k.tip, k.jump);
    chart.update(k.time());
    dayBox.replaceChildren(chart.root, ...(obstructed ? [h('div', { class: 'legend' }, h('span', {}, h('i'), 'Bu çevrede'), h('span', {}, h('i', { class: 'open' }), 'Engel olmasaydı'))] : []));
    const ok = list.filter((e) => e.dop);
    if (!ok.length) {
      summary.textContent = 'Seçilen koşullarda 24 saat boyunca konum hesaplanamıyor.';
      return;
    }
    const [best, worst] = [ok.reduce((x, y) => (y.dop!.pdop < x.dop!.pdop ? y : x)), ok.reduce((x, y) => (y.dop!.pdop > x.dop!.pdop ? y : x))];
    const median = (v: number[]) => v.sort((x, y) => x - y)[v.length >> 1]!;
    const parts = [`24 saatte en iyi an ${hhmm(best.t)} (PDOP ${dopText(best.dop!.pdop)}), en kötü an ${hhmm(worst.t)} (${dopText(worst.dop!.pdop)}).`];
    if (ok.length < list.length) parts.push(`Toplam yaklaşık ${duration((list.length - ok.length) * tb.step)} konum hesaplanamıyor.`);
    const free = list.flatMap((e) => e.open ?? []);
    if (obstructed && free.length) parts.push(`Engel, ortanca PDOP değerini ${dopText(median(free))} yerine ${dopText(median(ok.map((e) => e.dop!.pdop)))} yapıyor.`);
    summary.textContent = parts.join(' ');
  }

  function drawHealth() {
    if (status) {
      const bad = items.filter((i) => !i.healthy).map((i) => i.id).sort();
      health.textContent = `Yayın yapan ${items.length} uydu hesaba alındı.${bad.length ? ` Sağlıksız yayın bildirdiği için kullanılmayanlar: ${bad.join(', ')}.` : ''}`;
      health.className = 'small muted';
    } else {
      health.textContent = statusError ? `Uyduların sağlık bilgisi alınamadı (${statusError}). Hepsi çalışıyor sayıldı.` : 'Uyduların sağlık bilgisi alınıyor; gelene kadar hepsi çalışıyor sayılıyor.';
      health.className = statusError ? 'small warn' : 'small muted';
    }
  }

  async function load() {
    let sats: Sat[];
    if (!items.length) note('Yörünge verisi alınıyor…');
    const fresh = Date.now() - statusAt < 2 * 3600_000;
    const wait = fresh ? null : fetchGnssStatus();
    wait?.catch(() => null);
    try {
      sats = await k.sats();
    } catch (err) {
      note(`Yörünge verisi alınamadı: ${(err as Error).message}`, true);
      return;
    }
    note('');
    const use = () => {
      items = build(sats, status);
      drawHealth();
      compute();
    };
    use();
    if (!wait) return;
    try {
      status = await wait;
      statusAt = Date.now();
      statusError = '';
      use();
    } catch (err) {
      statusError = (err as Error).message;
      drawHealth();
    }
  }

  const root = h('div', {},
    h('h2', {}, 'GNSS görünürlüğü'),
    h('p', { class: 'small muted', style: 'margin:4px 0 12px' }, 'Bu noktada hangi konumlama uyduları görünür, konum ne kadar hassas hesaplanır?'),
    place.root,
    h('div', { class: 'row', style: 'margin-top:6px' }, h('div', { class: 'grow' }, type), h('div', { style: 'width:110px' }, mask)),
    dir.row,
    angle.row,
    h('div', { class: 'sensors systems' }, ...boxes),
    msg,
    h('div', { class: 'sky' }, big, bigSub, h('dl', { class: 'stats' }, cH.node, cV.node, cN.node)),
    h('div', { class: 'polar wide' }, sky.root),
    h('div', { class: 'legend' }, h('span', {}, h('i', { class: 'ring' }), 'Kullanılmayan uydu'), h('span', {}, h('i', { class: 'area' }), 'Kapalı gökyüzü')),
    summary,
    dayBox,
    health,
    h('p', { class: 'small muted' }, 'Yansıma, atmosfer ve alıcı kalitesi hesaba katılmaz; nokta deniz seviyesinde sayılır.'),
  );
  drawControls();
  return {
    root,
    open() {
      visible = true;
      place.sync();
      void load();
    },
    close() {
      visible = false;
    },
    redraw: drawDay,
    /** Sim zamanı ilerledikçe çağrılır. */
    update(t: number) {
      if (!visible) return;
      chart?.update(t);
      if (Math.abs(t - drawn) > 10_000) drawNow();
      if (table && !pending && (t < table.start || t > table.start + DAY)) compute();
    },
  };
}
