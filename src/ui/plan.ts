import type { Sat } from '../catalog';
import { cumulativeCoverage, isRadar, SENSORS, type Opportunity, type Target } from '../core/imaging';
import type { Station } from '../core/orbit';
import type { PlanReply, PlanRequest } from '../worker/planner';
import { clock, day, h, hhmm, num } from './dom';

export interface PlanSettings extends Target {
  days: number;
  /** Kapatılan uydular */
  off: number[];
}

interface Hooks {
  settings: PlanSettings;
  save(): void;
  stations(): Station[];
  /** Plandaki uyduların yörünge verisi; gerekirse indirir */
  sats(): Promise<Map<number, Sat>>;
  pickGround(done: (p: { lat: number; lon: number }) => void): void;
  /** Seçilen fırsatı haritada gösterir; null ise şeridi kaldırır */
  show(o: Opportunity | null): void;
  area(a: Target): void;
}

const byNorad = new Map(SENSORS.map((s) => [s.norad, s]));

export function createPlan(k: Hooks) {
  const set = k.settings;
  const worker = new Worker(new URL('../worker/planner.ts', import.meta.url), { type: 'module' });
  let request = 0;
  let list: Opportunity[] = [];
  let cum: number[] = [];
  let picked: Opportunity | null = null;
  let missing: string[] = [];

  const lat = h('input', { type: 'number', step: 'any', min: '-85', max: '85', 'aria-label': 'Hedef enlem' });
  const lon = h('input', { type: 'number', step: 'any', min: '-180', max: '180', 'aria-label': 'Hedef boylam' });
  const place = h('select', { 'aria-label': 'Hedef' });
  const msg = h('p', { class: 'small', role: 'status', style: 'margin:12px 0 8px' });
  const out = h('div');
  const option = (v: number, text: string, cur: number) => h('option', { value: String(v), selected: v === cur }, text);
  const size = h('select', { 'aria-label': 'Alan' }, ...[0, 25, 50, 100, 200, 300].map((v) => option(v, v ? `${v} × ${v} km alan` : 'Tek nokta', set.sizeKm)));
  const days = h('select', { 'aria-label': 'Süre' }, ...[3, 7, 14].map((v) => option(v, `${v} gün`, set.days)));

  function moveTo(la: number, lo: number) {
    set.lat = la;
    set.lon = lo;
    sync();
    run();
  }
  function sync() {
    lat.value = set.lat.toFixed(4);
    lon.value = set.lon.toFixed(4);
    const at = k.stations().find((s) => Math.abs(s.lat - set.lat) < 1e-4 && Math.abs(s.lon - set.lon) < 1e-4);
    place.replaceChildren(...k.stations().map((s) => h('option', { value: s.id }, s.name)), h('option', { value: '' }, 'Başka bir nokta'));
    place.value = at?.id ?? '';
  }
  place.addEventListener('change', () => {
    const s = k.stations().find((x) => x.id === place.value);
    if (s) moveTo(s.lat, s.lon);
  });
  for (const f of [lat, lon]) {
    f.addEventListener('change', () => {
      const [la, lo] = [lat.valueAsNumber, lon.valueAsNumber];
      if (Math.abs(la) <= 85 && Math.abs(lo) <= 180) moveTo(la, lo);
      else fail('Enlem −85 ile 85, boylam −180 ile 180 arasında olmalı.');
    });
  }
  size.addEventListener('change', () => ((set.sizeKm = Number(size.value)), run()));
  days.addEventListener('change', () => ((set.days = Number(days.value)), run()));

  const boxes = SENSORS.map((s) => {
    const box = h('input', {
      type: 'checkbox',
      checked: !set.off.includes(s.norad),
      onchange: () => {
        set.off = box.checked ? set.off.filter((n) => n !== s.norad) : [...set.off, s.norad];
        run();
      },
    });
    return h('label', { title: s.note }, box, s.name);
  });

  function fail(text: string) {
    msg.className = 'small warn';
    msg.textContent = text;
  }

  async function run() {
    const id = ++request;
    k.save();
    k.area(set);
    picked = null;
    k.show(null);
    list = [];
    out.replaceChildren();
    msg.className = 'small muted';
    msg.textContent = 'Hesaplanıyor…';
    let sats: Map<number, Sat>;
    try {
      sats = await k.sats();
    } catch (err) {
      if (id === request) fail(`Yörünge verisi alınamadı: ${(err as Error).message}`);
      return;
    }
    if (id !== request) return;
    const want = SENSORS.filter((s) => !set.off.includes(s.norad));
    missing = want.filter((s) => !sats.has(s.norad)).map((s) => s.name);
    const start = Date.now();
    worker.postMessage({
      id,
      omms: want.flatMap((s) => sats.get(s.norad)?.omm ?? []),
      area: { lat: set.lat, lon: set.lon, sizeKm: set.sizeKm },
      start,
      end: start + set.days * 86400_000,
    } satisfies PlanRequest);
  }
  worker.onmessage = (e: MessageEvent<PlanReply>) => {
    if (e.data.id !== request) return;
    list = e.data.list;
    cum = cumulativeCoverage(list);
    draw();
  };
  worker.onerror = () => fail('Hesap yapılamadı. Sayfayı yenileyip yeniden deneyin.');

  function summary(): string {
    if (!list.length) return `${set.days} gün içinde bu hedef için uygun geçiş yok.`;
    const n = `${set.days} günde ${list.length} çekim fırsatı.`;
    if (!set.sizeKm) return n;
    const full = cum.findIndex((c) => c > 0.999);
    const last = cum[cum.length - 1]!;
    if (full < 0) return `${n} Hepsi birlikte alanın %${num(last * 100)} kadarını kapsıyor.`;
    const o = list[full]!;
    const when = `${day(o.t)} ${hhmm(o.t)}`;
    return o.coverage > 0.999
      ? `${n} Alanın tamamını ilk kez ${byNorad.get(o.norad)!.name} kapsıyor: ${when}.`
      : `${n} Alanın tamamı ilk ${full + 1} fırsatın birleşimiyle kapsanıyor: ${when}.`;
  }

  function draw() {
    msg.className = 'small';
    const idle = SENSORS.filter((s) => !set.off.includes(s.norad) && !missing.includes(s.name) && !list.some((o) => o.norad === s.norad));
    msg.textContent = summary() + (list.length && idle.length ? ` Uygun geçişi olmayanlar: ${idle.map((s) => s.name).join(', ')}.` : '') + (missing.length ? ` Yörünge verisi bulunamayanlar: ${missing.join(', ')}.` : '');
    if (!list.length) return out.replaceChildren();
    const rows: HTMLElement[] = [];
    let last = '';
    for (const [i, o] of list.entries()) {
      const s = byNorad.get(o.norad)!;
      const d = day(o.t);
      if (d !== last) rows.push(h('tr', { class: 'day' }, h('td', { colspan: '4' }, d)));
      last = d;
      const open = () => {
        picked = o === picked ? null : o;
        k.show(picked);
        draw();
      };
      rows.push(
        h('tr', { class: `pass${o === picked ? ' on' : ''}`, tabindex: '0', 'aria-expanded': String(o === picked), onclick: open, onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && open() },
          h('td', {}, hhmm(o.t)),
          h('td', {}, s.name),
          h('td', {}, isRadar(s) ? 'radar' : `${num(o.sunEl)}°`),
          h('td', {}, set.sizeKm ? h('span', { class: 'cover' }, h('i', { style: `width:${o.coverage * 100}%` })) : `${num(Math.abs(o.look))}°`, set.sizeKm ? `%${num(o.coverage * 100)}` : ''),
        ),
      );
      if (o === picked) {
        rows.push(
          h('tr', { class: 'detail' }, h('td', { colspan: '4' },
            `${clock(o.t)}, uydu ${o.ascending ? 'kuzeye' : 'güneye'} gidiyor. Hedefe ${num(Math.abs(o.look), 1)}° ${o.look > 0 ? 'sağa' : 'sola'} bakıyor, gelme açısı ${num(o.inc, 1)}°. ${s.note}.${set.sizeKm ? ` Bu ana kadar toplam %${num(cum[i]! * 100)} kapsandı.` : ''}`)),
        );
      }
    }
    out.replaceChildren(
      h('table', { class: 'plan' },
        h('thead', {}, h('tr', {}, ...['Saat', 'Uydu', 'Güneş', set.sizeKm ? 'Kapsama' : 'Yana bakış'].map((t) => h('th', {}, t)))),
        h('tbody', {}, ...rows)),
    );
  }

  const root = h('div', {},
    h('h2', {}, 'Görüntüleme planı'),
    h('p', { class: 'small muted', style: 'margin:4px 0 12px' }, 'Seçtiğiniz yeri hangi uydu ne zaman görüntüleyebilir?'),
    h('div', { class: 'row' }, place, h('button', {
      style: 'white-space:nowrap',
      onclick: () => {
        msg.className = 'small';
        msg.textContent = 'Dünya üzerinde bir noktaya tıklayın.';
        k.pickGround((p) => moveTo(p.lat, p.lon));
      },
    }, 'Haritadan seç')),
    h('div', { class: 'row', style: 'margin-top:6px' }, lat, lon),
    h('div', { class: 'row', style: 'margin-top:6px' }, size, days),
    h('div', { class: 'sensors' }, ...boxes),
    msg,
    out,
    h('p', { class: 'small muted' }, 'Geçiş, çekim garantisi değildir: Sentinel-1 ve Türk uyduları program ya da talep üzerine çeker, bulut durumu hesaba katılmaz. Göktürk ve İMECE için 30° yana yatış varsayıldı.'),
    h('p', { class: 'small muted' }, 'Landsat 8 başlangıçta kapalı: 11–22 Aralık 2026 arasında açık katalogda yeni sahnesi yoktu.'),
  );
  return {
    root,
    /** Panel açıldığında çağrılır; istasyonlar değişmiş olabilir. */
    open() {
      sync();
      void run();
    },
    redraw() {
      if (list.length) draw();
    },
  };
}
