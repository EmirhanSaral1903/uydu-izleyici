import { compass, DEG, dopplerShift } from '../core/orbit';
import type { Pass, PassPoint } from '../core/passes';
import { clock, day, duration, hhmm, num, s } from './dom';

export interface Live {
  root: Element;
  /** Sim zamanı değişince yalnızca işaretçiyi taşır. */
  update(t: number): void;
}

function nearest(pts: PassPoint[], t: number): PassPoint {
  const [a, b] = [pts[0]!.t, pts[pts.length - 1]!.t];
  return pts[Math.max(0, Math.min(pts.length - 1, Math.round(((t - a) / (b - a)) * (pts.length - 1))))]!;
}

const path = (p: [number, number][]) => p.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');

/** Gökyüzü grafiği: merkez başucu, kenar ufuk, kuzey yukarıda, doğu sağda. */
export function polarPlot(pts: PassPoint[], tip: (e: PointerEvent | null, rows?: string[]) => void): Live {
  const [C, R] = [150, 118];
  const xy = (p: { az: number; el: number }): [number, number] => {
    const r = (R * (90 - Math.max(0, p.el))) / 90;
    return [C + r * Math.sin(p.az * DEG), C - r * Math.cos(p.az * DEG)];
  };
  const root = s('svg', { viewBox: '0 0 300 300', class: 'chart', role: 'img', 'aria-label': 'Geçişin gökyüzündeki yolu' });
  const top = pts.reduce((a, b) => (b.el > a.el ? b : a));
  for (const el of [0, 30, 60]) {
    const r = (R * (90 - el)) / 90;
    root.append(s('circle', { cx: C, cy: C, r, class: el ? 'grid' : 'axis' }));
    // Derece yazıları geçişin tepesinin karşı yarısında durur
    if (el) root.append(s('text', { x: C + 3, y: Math.cos(top.az * DEG) > 0 ? C + r - 4 : C - r + 11, class: 'tick' }, `${el}°`));
  }
  root.append(s('path', { d: `M${C - R} ${C}H${C + R}M${C} ${C - R}V${C + R}`, class: 'grid' }));
  for (const [az, l] of [[0, 'K'], [90, 'D'], [180, 'G'], [270, 'B']] as const) {
    root.append(s('text', { x: C + (R + 14) * Math.sin(az * DEG), y: C - (R + 14) * Math.cos(az * DEG) + 4, class: 'dir', 'text-anchor': 'middle' }, l));
  }
  root.append(s('path', { d: path(pts.map(xy)), class: 'pass' }));
  let run: [number, number][] = [];
  const flush = () => {
    if (run.length > 1) root.append(s('path', { d: path(run), class: 'vis' }));
    run = [];
  };
  for (const p of pts) p.visible ? run.push(xy(p)) : flush();
  flush();

  const mark = (p: PassPoint, label: string) => {
    const [x, y] = xy(p);
    const right = x < C;
    // Yazıyı çizginin dışına, çemberin dışına taşmadan koy
    root.append(
      s('circle', { cx: x, cy: y, r: 3.5, class: 'end' }),
      s('text', { x: x + (right ? -7 : 7), y: y + (y > C ? 13 : -6), class: 'time', 'text-anchor': right ? 'end' : 'start' }, label),
    );
  };
  mark(pts[0]!, hhmm(pts[0]!.t));
  mark(pts[pts.length - 1]!, hhmm(pts[pts.length - 1]!.t));
  const [tx, ty] = xy(top);
  // Etiket, yolun kirişine dik yönde ve merkez tarafında durur; böylece çizgiye binmez.
  const [[ax, ay], [bx, by]] = [xy(pts[0]!), xy(pts[pts.length - 1]!)];
  const chord = Math.hypot(bx - ax, by - ay) || 1;
  let [nx, ny] = [(ay - by) / chord, (bx - ax) / chord];
  if (nx * (C - tx) + ny * (C - ty) < 0) [nx, ny] = [-nx, -ny];
  root.append(s('text', { x: tx + nx * 17, y: ty + ny * 17 + 4, class: 'time', 'text-anchor': 'middle' }, `${num(top.el)}°`));
  const dot = s('circle', { r: 5.5, class: 'now' });
  root.append(dot);

  root.addEventListener('pointermove', (e) => {
    const b = root.getBoundingClientRect();
    const k = 300 / b.width;
    const [mx, my] = [(e.clientX - b.left) * k, (e.clientY - b.top) * k];
    let best = pts[0]!;
    let bd = Infinity;
    for (const p of pts) {
      const [x, y] = xy(p);
      const d = Math.hypot(x - mx, y - my);
      if (d < bd) [bd, best] = [d, p];
    }
    if (bd > 24) return tip(null);
    tip(e, [clock(best.t), `Yükselim ${num(best.el, 1)}°`, `Azimut ${num(best.az)}° ${compass(best.az)}`, `Uzaklık ${num(best.range)} km`, best.visible ? 'Çıplak gözle görülebilir' : best.sunlit ? 'Uydu güneşte' : 'Uydu gölgede']);
  });
  root.addEventListener('pointerleave', () => tip(null));
  return {
    root,
    update(t) {
      const on = t >= pts[0]!.t && t <= pts[pts.length - 1]!.t;
      dot.style.display = on ? '' : 'none';
      if (on) {
        const [x, y] = xy(nearest(pts, t));
        dot.setAttribute('cx', String(x));
        dot.setAttribute('cy', String(y));
      }
    },
  };
}

/** Geçiş boyunca Doppler kayması (kHz). */
export function dopplerPlot(pts: PassPoint[], freqHz: number, tip: (e: PointerEvent | null, rows?: string[]) => void): Live {
  const [W, H, L, T, B] = [340, 150, 44, 10, 22];
  const [a, b] = [pts[0]!.t, pts[pts.length - 1]!.t];
  const shift = (p: PassPoint) => dopplerShift(freqHz, p.rangeRate) / 1000;
  const peak = Math.max(...pts.map((p) => Math.abs(shift(p))), 1e-6);
  const mag = 10 ** Math.floor(Math.log10(peak));
  const lim = [1, 1.5, 2, 3, 4, 5, 6, 8, 10].map((k) => k * mag).find((k) => k >= peak)!;
  const x = (t: number) => L + ((t - a) / (b - a)) * (W - L - 8);
  const y = (v: number) => T + ((lim - v) / (2 * lim)) * (H - T - B);
  const root = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': 'Doppler kayması' });
  const digits = lim >= 10 ? 0 : lim >= 1 ? 1 : 2;
  for (const v of [lim, 0, -lim]) {
    root.append(
      s('path', { d: `M${L} ${y(v)}H${W - 8}`, class: v ? 'grid' : 'axis' }),
      s('text', { x: L - 6, y: y(v) + 4, class: 'tick', 'text-anchor': 'end' }, `${v > 0 ? '+' : v < 0 ? '−' : ''}${num(Math.abs(v), v ? digits : 0)}`),
    );
  }
  for (const [t, anchor] of [[a, 'start'], [(a + b) / 2, 'middle'], [b, 'end']] as const) {
    root.append(s('text', { x: x(t), y: H - 6, class: 'tick', 'text-anchor': anchor }, hhmm(t)));
  }
  root.append(s('path', { d: path(pts.map((p) => [x(p.t), y(shift(p))])), class: 'pass' }));
  const cross = s('path', { class: 'cross', d: '' });
  const dot = s('circle', { r: 4.5, class: 'now' });
  root.append(cross, dot);
  root.addEventListener('pointermove', (e) => {
    const r = root.getBoundingClientRect();
    const t = a + ((((e.clientX - r.left) / r.width) * W - L) / (W - L - 8)) * (b - a);
    const p = nearest(pts, t);
    cross.setAttribute('d', `M${x(p.t)} ${T}V${H - B}`);
    const v = shift(p);
    tip(e, [clock(p.t), `Kayma ${v >= 0 ? '+' : '−'}${num(Math.abs(v), 2)} kHz`, `Alınan ${num((freqHz + v * 1000) / 1e6, 4)} MHz`]);
  });
  root.addEventListener('pointerleave', () => {
    cross.setAttribute('d', '');
    tip(null);
  });
  return {
    root,
    update(t) {
      const on = t >= a && t <= b;
      dot.style.display = on ? '' : 'none';
      if (on) {
        const p = nearest(pts, t);
        dot.setAttribute('cx', String(x(p.t)));
        dot.setAttribute('cy', String(y(shift(p))));
      }
    },
  };
}

/** Zaman ekseni üzerinde geçiş şeridi; zaman çubuğu ve istasyon tablosu kullanır. */
export function passStrip(passes: Pass[], start: number, end: number, tip: (e: PointerEvent | null, rows?: string[]) => void, onPick: (p: Pass) => void, minWidth = 2.5): Live {
  const root = s('svg', { viewBox: '0 0 1000 20', preserveAspectRatio: 'none', class: 'strip' });
  const x = (t: number) => ((Math.max(start, Math.min(end, t)) - start) / (end - start)) * 1000;
  for (const p of passes) {
    const w = Math.max(minWidth, x(p.los) - x(p.aos));
    // Yükseklik en yüksek yükselimi gösterir
    const hgt = 5 + (15 * Math.min(90, p.maxEl)) / 90;
    root.append(
      s('rect', { x: x(p.aos), y: 20 - hgt, width: w, height: hgt, class: p.visible ? 'bar vis' : 'bar' }),
      s('rect', {
        x: x(p.aos) - 5,
        y: 0,
        width: w + 10,
        height: 20,
        class: 'hit',
        onpointermove: (e: PointerEvent) => tip(e, [`${day(p.aos)} ${hhmm(p.aos)}`, `En yüksek ${num(p.maxEl)}°`, `Süre ${duration(p.los - p.aos)}`, ...(p.visible ? ['Çıplak gözle görülebilir'] : [])]),
        onpointerleave: () => tip(null),
        onclick: () => onPick(p),
      }),
    );
  }
  const now = s('path', { class: 'cursor', 'vector-effect': 'non-scaling-stroke' });
  root.append(now);
  return {
    root,
    update(t) {
      now.setAttribute('d', t >= start && t <= end ? `M${x(t)} 0V20` : '');
    },
  };
}
