import { fetchBright, type Sat } from '../catalog';
import { calendar, type CalendarEvent } from '../core/ics';
import type { Edge, Night, Sighting } from '../core/night';
import { compass, makeSatrec, type Station } from '../core/orbit';
import { samplePass } from '../core/passes';
import type { BrightOmm, NightReply, NightRequest } from '../worker/night';
import { polarPlot, type Live } from './charts';
import { clock, day, duration, h, hhmm, num } from './dom';
import { createPlace, type Place } from './place';

export interface NightSettings extends Place {
  /** Listelenen en sönük parlaklık, kadir */
  limit: number;
}

interface Hooks {
  settings: NightSettings;
  save(): void;
  stations(): Station[];
  pickGround(done: (p: Place) => void): void;
  tip(e: PointerEvent | null, rows?: string[]): void;
  time(): number;
  /** Uyduyu seçer, saati ve kamerayı geçişe götürür */
  show(sat: Sat, t: number): void;
  share(s: { sat: Sat; t: number }): void;
}

const LIMITS: [number, string][] = [[2, 'Çok parlak (2 kadire kadar)'], [3, 'Şehirden görünen (3)'], [4, 'Şehir dışından (4)'], [5, 'Karanlık yerden (5)']];
const WHY: Record<Edge, [start: string, end: string]> = {
  alt: ['10° üstüne çıkınca', '10° altına inince'],
  far: ['yeterince yaklaşınca', 'uzaklaşıp sönünce'],
  shadow: ['Dünya’nın gölgesinden çıkınca', 'Dünya’nın gölgesine girince'],
  night: ['hava kararınca', 'hava aydınlanınca'],
};

function pretty(name: string): string {
  if (name.startsWith('ISS (ZARYA')) return 'ISS';
  if (name.startsWith('CSS (')) return 'Tiangong';
  return name.replace(/ R\/B(\(\d+\))?/, ' roketi');
}

const magText = (m: number) => num(m, 1);

export function createNight(k: Hooks) {
  const set = k.settings;
  const worker = new Worker(new URL('../worker/night.ts', import.meta.url), { type: 'module' });
  let request = 0;
  let pending = false;
  let visible = false;
  let sats = new Map<number, Sat>();
  let sent = false;
  let loadedAt = 0;
  let unknown = 0;
  let night: Night | null = null;
  let all: Sighting[] = [];
  let picked: Sighting | null = null;
  let plot: Live | null = null;
  let passed = -1;
  let focus: { norad: number; t: number } | null = null;

  const msg = h('p', { class: 'small', role: 'status', style: 'margin:12px 0 8px' });
  const note = (text: string, warn = false) => {
    msg.className = warn ? 'small warn' : 'small';
    msg.textContent = text;
  };
  const out = h('div');
  const foot = h('p', { class: 'small muted' });
  const place = createPlace({ value: set, stations: k.stations, pickGround: k.pickGround, changed: () => (k.save(), run()), message: note });
  const limit = h('select', {
    'aria-label': 'Parlaklık sınırı',
    onchange: () => {
      set.limit = Number(limit.value);
      k.save();
      draw();
    },
  }, ...LIMITS.map(([v, text]) => h('option', { value: String(v), selected: v === set.limit }, text)));

  const list = () => all.filter((s) => s.brightest.mag <= set.limit);
  const name = (s: Sighting) => pretty(sats.get(s.norad)!.name);

  function run() {
    if (!sats.size) return;
    picked = null;
    all = [];
    night = null;
    out.replaceChildren();
    note('Gece taranıyor…');
    pending = true;
    worker.postMessage({ id: ++request, omms: sent ? undefined : [...sats.values()].map((s) => s.omm as BrightOmm), lat: set.lat, lon: set.lon, t: k.time() } satisfies NightRequest);
    sent = true;
  }
  worker.onmessage = (e: MessageEvent<NightReply>) => {
    if (e.data.id !== request) return;
    pending = false;
    ({ night, list: all } = e.data);
    const want = focus;
    focus = null;
    if (want) picked = list().find((s) => s.norad === want.norad && want.t > s.first.t - 60_000 && want.t < s.last.t + 60_000) ?? null;
    draw();
  };
  worker.onerror = () => {
    pending = false;
    note('Hesap yapılamadı. Sayfayı yenileyip yeniden deneyin.', true);
  };

  function placeName(): string {
    const s = k.stations().find((x) => Math.abs(x.lat - set.lat) < 1e-4 && Math.abs(x.lon - set.lon) < 1e-4);
    return s?.name ?? `${num(set.lat, 3)}, ${num(set.lon, 3)}`;
  }

  const event = (s: Sighting): CalendarEvent => ({
    uid: `${s.norad}-${Math.round(s.first.t / 60_000)}@uydu-izleyici`,
    start: s.first.t,
    end: s.last.t,
    title: `${name(s)} geçişi (${magText(s.brightest.mag)} kadir)`,
    text: `${compass(s.first.az)} yönünde ${num(s.first.el)}° yükseklikte görünür, en çok ${num(s.top.el)}° yükselir (${compass(s.top.az)}), ${compass(s.last.az)} yönünde kaybolur.\nNORAD ${s.norad}. Saat, yörünge verisi eskidikçe birkaç saniyeden fazla kayabilir.`,
    place: placeName(),
  });
  function download(items: Sighting[], file: string) {
    const url = URL.createObjectURL(new Blob([calendar(items.map(event), Date.now())], { type: 'text/calendar;charset=utf-8' }));
    h('a', { href: url, download: file }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  function detail(s: Sighting): HTMLElement {
    const sat = sats.get(s.norad)!;
    const site = { id: '', name: '', lat: set.lat, lon: set.lon, alt: 0 };
    const pts = samplePass(makeSatrec(sat.omm), site, { aos: s.first.t, los: s.last.t }, 2000, false).map((p) => ({ ...p, visible: false }));
    const polar = polarPlot(pts, k.tip);
    plot = polar;
    polar.update(k.time());
    const row = (label: string, p: Sighting['first'], extra = '') => h('tr', {}, h('td', {}, label), h('td', {}, clock(p.t)), h('td', {}, `${num(p.el)}°`), h('td', {}, compass(p.az)), h('td', {}, `${magText(p.mag)}${extra}`));
    return h('div', {},
      h('p', { style: 'margin:0 0 6px' }, `${WHY[s.startsBy][0]} görünür, ${duration(s.last.t - s.first.t)} sonra ${WHY[s.endsBy][1]} kaybolur. NORAD ${s.norad}.`.replace(/^./, (c) => c.toLocaleUpperCase('tr'))),
      h('table', { class: 'events' },
        h('thead', {}, h('tr', {}, ...['', 'Saat', 'Yükselim', 'Yön', 'Parlaklık'].map((t) => h('th', {}, t)))),
        h('tbody', {}, row('Başlangıç', s.first), row('En yüksek', s.top), row('En parlak', s.brightest), row('Bitiş', s.last))),
      h('div', { class: 'polar' }, polar.root),
      h('div', { class: 'row' },
        h('button', { onclick: () => k.show(sat, s.top.t) }, 'Haritada göster'),
        h('button', { onclick: () => download([s], `gecis-${s.norad}.ics`) }, 'Takvime ekle'),
        h('button', { onclick: () => k.share({ sat, t: s.top.t }) }, 'Paylaş')),
    );
  }

  function draw() {
    plot = null;
    k.tip(null);
    if (pending || !sats.size) return;
    if (!night) {
      out.replaceChildren();
      note('Bu tarihte burada hava yeterince kararmıyor; Güneş gece boyunca ufkun 6° altına inmiyor.');
      return;
    }
    const items = list();
    const best = items.reduce<Sighting | null>((a, b) => (a && a.brightest.mag <= b.brightest.mag ? a : b), null);
    note(`${day(night.start)} ${hhmm(night.start)} – ${day(night.end)} ${hhmm(night.end)} arası karanlık. ${best ? `${items.length} geçiş var; en parlağı ${name(best)} (saat ${hhmm(best.brightest.t)}, ${magText(best.brightest.mag)} kadir).` : 'Bu parlaklık sınırında görünen uydu yok.'}`);
    const now = k.time();
    passed = items.filter((s) => s.last.t < now).length;
    if (!items.length) return out.replaceChildren();
    const rows: HTMLElement[] = [];
    let last = '';
    for (const s of items) {
      const d = day(s.first.t);
      if (d !== last) rows.push(h('tr', { class: 'day' }, h('td', { colspan: '4' }, d)));
      last = d;
      const open = () => {
        picked = s === picked ? null : s;
        draw();
      };
      rows.push(
        h('tr', { class: `pass${s === picked ? ' on' : ''}${s.last.t < now ? ' past' : ''}`, tabindex: '0', 'aria-expanded': String(s === picked), onclick: open, onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && open() },
          h('td', {}, hhmm(s.first.t)),
          h('td', { class: 'who' }, h('div', {}, name(s)), h('div', { class: 'small muted' }, `${compass(s.first.az)} → ${compass(s.last.az)}, ${duration(s.last.t - s.first.t)}`)),
          h('td', {}, `${num(s.top.el)}°`),
          h('td', { class: s.brightest.mag <= 1 ? 'eye' : '' }, magText(s.brightest.mag))),
      );
      if (s === picked) rows.push(h('tr', { class: 'detail' }, h('td', { colspan: '4' }, detail(s))));
    }
    const ahead = items.filter((s) => s.last.t >= now);
    out.replaceChildren(
      h('table', { class: 'plan night' },
        h('thead', {}, h('tr', {}, ...['Saat', 'Uydu', 'En yüksek', 'Parlaklık'].map((t) => h('th', {}, t)))),
        h('tbody', {}, ...rows)),
      ...(ahead.length ? [h('button', { style: 'margin-top:12px', onclick: () => download(ahead, 'bu-gece-uydular.ics') }, ahead.length === items.length ? `${ahead.length} geçişin hepsini takvime ekle` : `Kalan ${ahead.length} geçişi takvime ekle`)] : []),
    );
  }

  async function load() {
    if (Date.now() - loadedAt < 2 * 3600_000) {
      // Yalnızca saat ya da istasyon listesi değişmiş olabilir
      if (!pending && !fits(k.time())) run();
      else draw();
      return;
    }
    if (!sats.size) note('Parlak uyduların yörünge verisi alınıyor…');
    try {
      const g = await fetchBright();
      sats = new Map(g.sats.map((s) => [s.id, s]));
      unknown = g.sats.filter((s) => (s.omm as BrightOmm).STD_MAG === undefined).length;
      loadedAt = Date.now();
      sent = false;
      foot.textContent = `${sats.size - unknown} uydu tarandı. Parlaklığı bilinmeyen ${unknown} parlak uydu (yeni BlueBird’ler gibi) ve Starlink’ler listede yok.`;
    } catch (err) {
      if (!sats.size) return note(`Yörünge verisi alınamadı: ${(err as Error).message}`, true);
    }
    run();
  }
  const fits = (t: number) => !!night && t >= night.from && t <= night.end;

  const root = h('div', {},
    h('h2', {}, 'Bu gece ne görünür?'),
    h('p', { class: 'small muted', style: 'margin:4px 0 12px' }, 'Çıplak gözle görülebilecek uydular. Parlaklıkta küçük sayı daha parlaktır: Venüs −4, en parlak yıldız −1,5.'),
    place.root,
    h('div', { style: 'margin-top:6px' }, limit),
    msg,
    out,
    foot,
    h('p', { class: 'small muted' }, 'Parlaklık tahmindir: uydunun duruşuna göre 1 kadir kadar değişebilir, ufka yakın geçişler daha sönük görünür. Bulut hesaba katılmaz.'),
  );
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
    /** Liste hazır olunca bu geçişi açar (paylaşılan bağlantı). */
    focus: (norad: number, t: number) => void (focus = { norad, t }),
    /** Açık olan geçişin uydusu ve en yüksek anı */
    picked: () => picked && { sat: sats.get(picked.norad)!, t: picked.top.t },
    redraw: draw,
    /** Sim zamanı ilerledikçe çağrılır. */
    update(t: number) {
      if (!visible) return;
      plot?.update(t);
      if (pending || !night) return;
      if (!fits(t)) run();
      else if (list().filter((s) => s.last.t < t).length !== passed) draw();
    },
  };
}
