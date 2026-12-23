import type { Sat } from '../catalog';
import type { Approach } from '../core/close';
import type { CloseReply, CloseRequest } from '../worker/close';
import { clock, day, h, hhmm, num } from './dom';

interface Hooks {
  /** Bilinen bütün uydular; gerekirse indirir */
  sats(): Promise<{ all: Map<number, Sat>; missing: boolean }>;
  time(): number;
  /** Ana git ve öteki uyduyu haritada göster; null ise kaldır */
  show(other: Sat | null, t?: number): void;
}

const DAY = 86400_000;
/** Bundan yavaş geçenler yan yana uçuyordur (kenetli modül, aynı takımdan uydu); km/s */
const TOGETHER = 0.1;

export function createClose(k: Hooks) {
  /** İlk taramada kurulur; uydular aralarında paylaştırılır */
  let workers: Worker[] = [];
  let progress: number[] = [];
  let waiting = 0;
  let found: Approach[] = [];
  let request = 0;
  let sent: Map<number, Sat> | null = null;
  let sats = new Map<number, Sat>();
  let sat: Sat | null = null;
  let start = 0;
  let list: Approach[] | null = null;
  let picked: Approach | null = null;
  let running = false;
  /** Bazı gruplar alınamadı, liste eksik olabilir */
  let missing = false;

  const pick = (label: string, values: number[], cur: number, text: (v: number) => string) => {
    return h('select', { 'aria-label': label, onchange: () => void run() }, ...values.map((v) => h('option', { value: String(v), selected: v === cur }, text(v))));
  };
  const km = pick('En çok uzaklık', [5, 10, 25, 50], 10, (v) => `${v} km içinde`);
  const days = pick('Süre', [1, 3, 7], 3, (v) => `${v} gün`);
  const msg = h('p', { class: 'small', role: 'status', style: 'margin:10px 0' });
  const bar = h('progress', { max: '1', value: '0', style: 'width:100%', 'aria-label': 'Tarama' });
  const out = h('div');

  async function run() {
    if (!sat) return;
    const me = sat;
    const id = ++request;
    running = true;
    list = picked = null;
    k.show(null);
    msg.className = 'small';
    msg.textContent = 'Uydu listeleri alınıyor…';
    bar.value = 0;
    out.replaceChildren(bar);
    try {
      const got = await k.sats();
      sats = got.all;
      missing = got.missing;
    } catch (err) {
      if (id !== request) return;
      running = false;
      msg.className = 'small warn';
      msg.textContent = `Uydu listeleri alınamadı: ${(err as Error).message}`;
      out.replaceChildren();
      return;
    }
    if (id !== request) return;
    msg.textContent = `${num(sats.size)} uyduyla karşılaştırılıyor…`;
    start = k.time();
    if (!workers.length) {
      const n = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
      workers = Array.from({ length: n }, (_, i) => {
        const w = new Worker(new URL('../worker/close.ts', import.meta.url), { type: 'module' });
        w.onmessage = (e: MessageEvent<CloseReply>) => receive(i, e.data);
        w.onerror = fail;
        return w;
      });
    }
    const omms = sent === sats ? null : [...sats.values()].map((s) => s.omm);
    sent = sats;
    progress = workers.map(() => 0);
    waiting = workers.length;
    found = [];
    workers.forEach((w, i) =>
      w.postMessage({
        id,
        omms: omms?.filter((_, k) => k % workers.length === i),
        omm: me.omm,
        start,
        end: start + Number(days.value) * DAY,
        maxKm: Number(km.value),
      } satisfies CloseRequest),
    );
  }
  function receive(i: number, m: CloseReply) {
    if (m.id !== request) return;
    if ('done' in m) {
      progress[i] = m.done;
      bar.value = progress.reduce((a, b) => a + b, 0) / progress.length;
      return;
    }
    found.push(...m.list);
    if (--waiting) return;
    running = false;
    list = found.sort((a, b) => a.t - b.t);
    draw();
  }
  function fail() {
    request++;
    running = false;
    for (const w of workers) w.terminate();
    workers = [];
    sent = null;
    msg.className = 'small warn';
    msg.textContent = 'Hesap yapılamadı. Sayfayı yenileyip yeniden deneyin.';
    out.replaceChildren();
  }

  function draw() {
    if (!list || running) return;
    const items = list.filter((a) => a.speed >= TOGETHER);
    const beside = new Set(list.filter((a) => a.speed < TOGETHER).map((a) => sats.get(a.norad)!.name));
    const near = items.reduce<Approach | null>((a, b) => (a && a.km <= b.km ? a : b), null);
    msg.textContent =
      (near ? `${days.value} günde ${items.length} yaklaşma. En yakını ${sats.get(near.norad)!.name}: ${day(near.t)} ${hhmm(near.t)}, yaklaşık ${num(near.km, 1)} km.` : `${days.value} gün içinde ${km.value} km'den yakın geçen uydu yok.`) +
      (beside.size ? ` Yan yana uçtuğu için listelenmeyen: ${[...beside].slice(0, 4).join(', ')}${beside.size > 4 ? ` ve ${beside.size - 4} uydu daha` : ''}.` : '') +
      (missing ? ' Bazı uydu grupları alınamadı, liste eksik olabilir.' : '');
    if (!items.length) return out.replaceChildren();
    const rows: HTMLElement[] = [];
    let last = '';
    for (const a of items) {
      const d = day(a.t);
      if (d !== last) rows.push(h('tr', { class: 'day' }, h('td', { colspan: '4' }, d)));
      last = d;
      const open = () => {
        picked = a === picked ? null : a;
        k.show(picked && sats.get(a.norad)!, a.t);
        draw();
      };
      rows.push(
        h('tr', { class: `pass${a === picked ? ' on' : ''}`, tabindex: '0', 'aria-pressed': String(a === picked), onclick: open, onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && open() },
          h('td', {}, clock(a.t)),
          h('td', { class: 'who' }, sats.get(a.norad)!.name),
          h('td', {}, `${num(a.km, 1)} km`),
          h('td', {}, `${num(a.speed, 1)} km/s`)),
      );
    }
    out.replaceChildren(h('table', { class: 'night' }, h('thead', {}, h('tr', {}, ...['Saat', 'Uydu', 'Uzaklık', 'Bağıl hız'].map((t) => h('th', {}, t)))), h('tbody', {}, ...rows)));
  }

  const root = h('div', {},
    h('div', { class: 'row' }, km, days),
    msg,
    out,
    h('p', { class: 'small muted' }, 'Çarpışma uyarısı değildir: açık yörünge verisinin hatası günde birkaç km’yi bulabilir ve uydular manevra yapar. Enkaz parçaları taranmaz.'),
  );
  return {
    root,
    /** Başka sekmeye geçildi: ikinci uydu haritadan kalkar. */
    hide() {
      if (picked) k.show(null);
      picked = null;
    },
    /** Sekme açıldığında ya da seçili uydu değiştiğinde. */
    open(s: Sat) {
      const t = k.time();
      if (s === sat && (running || (list && t >= start - 60_000 && t < start + Number(days.value) * DAY))) return draw();
      sat = s;
      void run();
    },
  };
}
