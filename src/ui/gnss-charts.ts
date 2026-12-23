import { SYSTEMS, type Dop, type System } from '../core/gnss';
import { compass, DEG } from '../core/orbit';
import { clock, hhmm, num, s } from './dom';
import type { Live } from './charts';

type Tip = (e: PointerEvent | null, rows?: string[]) => void;

/** 100 üstünde sayı anlam taşımaz: konum pratikte kullanılamaz. */
export const dopText = (v: number) => (v > 100 ? '100 üstü' : num(v, 1));

export interface SkySat {
  id: string;
  name: string;
  sys: System;
  az: number;
  el: number;
  /** Konum hesabında kullanılıyor mu? */
  used: boolean;
  /** Kullanılmıyorsa nedeni ya da konumla ilgili uyarı */
  note?: string;
}

const COLOR = Object.fromEntries(SYSTEMS.map((x) => [x.id, x.color])) as Record<System, string>;
const NAME = Object.fromEntries(SYSTEMS.map((x) => [x.id, x.name])) as Record<System, string>;
const [C, R] = [170, 142];
const xy = (az: number, el: number): [number, number] => {
  const r = (R * (90 - Math.max(0, el))) / 90;
  return [C + r * Math.sin(az * DEG), C - r * Math.cos(az * DEG)];
};

/** Alıcının üstündeki gökyüzü: merkez başucu, kenar ufuk; kapalı bölge koyu. */
export function skyPlot(tip: Tip): { root: Element; draw(sats: SkySat[], horizon: (az: number) => number): void } {
  const root = s('svg', { viewBox: '0 0 340 340', class: 'chart sats', role: 'img', 'aria-label': 'Uyduların gökyüzündeki yeri' });
  const blocked = s('path', { class: 'blocked', 'fill-rule': 'evenodd' });
  const layer = s('g');
  root.append(blocked);
  for (const el of [0, 30, 60]) {
    root.append(s('circle', { cx: C, cy: C, r: (R * (90 - el)) / 90, class: el ? 'grid' : 'axis' }));
    if (el) root.append(s('text', { x: C + 3, y: C + (R * (90 - el)) / 90 - 4, class: 'tick' }, `${el}°`));
  }
  root.append(s('path', { d: `M${C - R} ${C}H${C + R}M${C} ${C - R}V${C + R}`, class: 'grid' }));
  for (const [az, l] of [[0, 'K'], [90, 'D'], [180, 'G'], [270, 'B']] as const) {
    root.append(s('text', { x: C + (R + 14) * Math.sin(az * DEG), y: C - (R + 14) * Math.cos(az * DEG) + 4, class: 'dir', 'text-anchor': 'middle' }, l));
  }
  root.append(layer);
  let sats: SkySat[] = [];
  root.addEventListener('pointermove', (e) => {
    const b = root.getBoundingClientRect();
    const [mx, my] = [((e.clientX - b.left) / b.width) * 340, ((e.clientY - b.top) / b.height) * 340];
    let best: SkySat | null = null;
    let bd = 14;
    for (const q of sats) {
      const [x, y] = xy(q.az, q.el);
      const d = Math.hypot(x - mx, y - my);
      if (d < bd) [bd, best] = [d, q];
    }
    tip(best && e, best ? [`${best.id} ${NAME[best.sys]}`, best.name, `Yükselim ${num(best.el, 1)}°`, `Azimut ${num(best.az)}° ${compass(best.az)}`, ...(best.note ? [best.note] : [])] : []);
  });
  root.addEventListener('pointerleave', () => tip(null));
  return {
    root,
    draw(list, horizon) {
      sats = list.filter((q) => q.el > 0).sort((a, b) => Number(a.used) - Number(b.used) || a.el - b.el);
      const edge = Array.from({ length: 121 }, (_, i) => xy(i * 3, horizon(i * 3)));
      blocked.setAttribute('d', `M${C - R} ${C}a${R} ${R} 0 1 0 ${2 * R} 0a${R} ${R} 0 1 0 ${-2 * R} 0ZM${edge.map((p) => p.map((v) => v.toFixed(1)).join(' ')).join('L')}Z`);
      const marks: Element[] = [];
      const texts: Element[] = [];
      // Etiketler birbirine ve noktalara binmesin; yer bulamayanın adı ipucunda okunur
      const taken = sats.filter((q) => q.used).map((q) => {
        const [x, y] = xy(q.az, q.el);
        return [x - 5, y - 5, x + 5, y + 5];
      });
      for (const q of sats) {
        const [x, y] = xy(q.az, q.el);
        marks.push(s('circle', { cx: x, cy: y, r: q.used ? 5 : 3.5, class: q.used ? 'sat' : 'sat off', style: q.used ? `fill:${COLOR[q.sys]}` : undefined }));
      }
      for (const q of [...sats].reverse()) {
        if (!q.used) continue;
        const [x, y] = xy(q.az, q.el);
        const w = q.id.length * 6.2;
        for (const [dx, dy] of [[7, 4], [-7 - w, 4], [-w / 2, -8], [-w / 2, 15]] as const) {
          const b = [x + dx, y + dy - 8, x + dx + w, y + dy + 1];
          if (b[0]! < 2 || b[2]! > 338 || taken.some((t) => b[0]! < t[2]! && b[2]! > t[0]! && b[1]! < t[3]! && b[3]! > t[1]!)) continue;
          taken.push(b);
          texts.push(s('text', { x: x + dx, y: y + dy, class: 'id' }, q.id));
          break;
        }
      }
      layer.replaceChildren(...marks, ...texts);
    },
  };
}

export interface Epoch {
  t: number;
  dop: Dop | null;
  /** Engel olmasaydı PDOP */
  open: number | null;
  count: Record<System, number>;
}

const [W, L, RIGHT] = [340, 30, 6];

/** Gün boyunca görünen uydu sayısı (üstte) ve PDOP (altta), ortak zaman ekseninde. */
export function dayPlot(list: Epoch[], obstructed: boolean, tip: Tip, jump: (t: number) => void): Live {
  const [a, b] = [list[0]!.t, list[list.length - 1]!.t];
  const x = (t: number) => L + ((t - a) / (b - a)) * (W - L - RIGHT);
  const total = (e: Epoch) => SYSTEMS.reduce((n, k) => n + e.count[k.id], 0);
  const [T1, H1, T2, H2] = [22, 96, 156, 96];
  const H = T2 + H2 + 22;
  const root = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart daily', role: 'img', 'aria-label': '24 saatlik uydu sayısı ve PDOP' });

  const top = Math.max(10, Math.ceil(Math.max(...list.map(total)) / 10) * 10);
  const y1 = (v: number) => T1 + H1 - (v / top) * H1;
  root.append(s('text', { x: 0, y: 11, class: 'dir small' }, 'Kullanılabilir uydu sayısı'));
  for (const v of [0, top / 2, top]) {
    root.append(s('path', { d: `M${L} ${y1(v)}H${W - RIGHT}`, class: v ? 'grid' : 'axis' }), s('text', { x: L - 6, y: y1(v) + 4, class: 'tick', 'text-anchor': 'end' }, num(v)));
  }
  const under = list.map(() => 0);
  for (const k of SYSTEMS) {
    if (!list.some((e) => e.count[k.id])) continue;
    const low = list.map((e, i) => `${x(e.t).toFixed(1)} ${y1(under[i]!).toFixed(1)}`);
    list.forEach((e, i) => (under[i]! += e.count[k.id]));
    const high = list.map((e, i) => `${x(e.t).toFixed(1)} ${y1(under[i]!).toFixed(1)}`);
    root.append(s('path', { d: `M${high.join('L')}L${low.reverse().join('L')}Z`, class: 'stack', style: `fill:${k.color}` }));
  }

  // Çok kötü anlar ekseni ezmesin: 20 üstü tepede kesilir
  const peak = Math.max(1, ...list.flatMap((e) => [e.dop?.pdop ?? 0, obstructed ? (e.open ?? 0) : 0]));
  const lim = [2, 4, 6, 10, 20].find((v) => v >= peak) ?? 20;
  const y2 = (v: number) => T2 + H2 - (Math.min(v, lim) / lim) * H2;
  root.append(s('text', { x: 0, y: T2 - 11, class: 'dir small' }, `PDOP (küçük olan iyi)${peak > lim ? `, ${lim} üstü kesildi` : ''}`));
  for (const v of [0, lim / 2, lim]) {
    root.append(s('path', { d: `M${L} ${y2(v)}H${W - RIGHT}`, class: v ? 'grid' : 'axis' }), s('text', { x: L - 6, y: y2(v) + 4, class: 'tick', 'text-anchor': 'end' }, num(v)));
  }
  const half = (list[1]!.t - a) / 2;
  const runs = (get: (e: Epoch) => number | null) => {
    let d = '';
    let pen = false;
    for (const e of list) {
      const v = get(e);
      if (v !== null) d += `${pen ? 'L' : 'M'}${x(e.t).toFixed(1)} ${y2(v).toFixed(1)}`;
      pen = v !== null;
    }
    return d;
  };
  for (let i = 0; i < list.length; i++) {
    if (list[i]!.dop) continue;
    let j = i;
    while (j + 1 < list.length && !list[j + 1]!.dop) j++;
    const x0 = Math.max(L, x(list[i]!.t - half));
    root.append(s('rect', { x: x0, y: T2, width: Math.min(W - RIGHT, x(list[j]!.t + half)) - x0, height: H2, class: 'nofix' }));
    i = j;
  }
  if (obstructed) root.append(s('path', { d: runs((e) => e.open), class: 'open' }));
  root.append(s('path', { d: runs((e) => e.dop?.pdop ?? null), class: 'pass' }));
  for (let i = 0; i <= 4; i++) {
    const t = a + ((b - a) * i) / 4;
    root.append(s('text', { x: x(t), y: H - 6, class: 'tick', 'text-anchor': i === 0 ? 'start' : i === 4 ? 'end' : 'middle' }, hhmm(t)));
  }
  const now = s('path', { class: 'nowline' });
  const cross = s('path', { class: 'cross' });
  root.append(now, cross);

  const at = (e: PointerEvent | MouseEvent) => {
    const r = root.getBoundingClientRect();
    const f = (((e.clientX - r.left) / r.width) * W - L) / (W - L - RIGHT);
    return list[Math.max(0, Math.min(list.length - 1, Math.round(f * (list.length - 1))))]!;
  };
  root.addEventListener('pointermove', (ev) => {
    const e = at(ev);
    cross.setAttribute('d', `M${x(e.t)} ${T1}V${T1 + H1}M${x(e.t)} ${T2}V${T2 + H2}`);
    tip(ev, [
      clock(e.t).slice(0, 5),
      e.dop ? `PDOP ${dopText(e.dop.pdop)}, yatay ${dopText(e.dop.hdop)}, dikey ${dopText(e.dop.vdop)}` : 'Konum hesaplanamaz',
      ...(obstructed && e.open !== null ? [`Engelsiz PDOP ${dopText(e.open)}`] : []),
      ...SYSTEMS.filter((k) => e.count[k.id]).map((k) => `${k.name} ${e.count[k.id]}`),
    ]);
  });
  root.addEventListener('pointerleave', () => {
    cross.setAttribute('d', '');
    tip(null);
  });
  root.addEventListener('click', (ev) => jump(at(ev).t));
  return {
    root,
    update(t) {
      now.setAttribute('d', t >= a && t <= b ? `M${x(t)} ${T1}V${T1 + H1}M${x(t)} ${T2}V${T2 + H2}` : '');
    },
  };
}
