import {
  ecefState,
  isSunlit,
  lookAt,
  lookFrom,
  periodMinutes,
  stationFrame,
  sunElevation,
  temeState,
  type Look,
  type SatRec,
  type Station,
} from './orbit';
import { apparentEl } from './refraction';

export interface PassPoint extends Look {
  t: number;
  sunlit: boolean;
  /** Çıplak gözle görülebilir: uydu aydınlık, istasyon karanlık, uydu yeterince yüksek ve yakın */
  visible: boolean;
}

export interface Pass {
  aos: number;
  los: number;
  tMax: number;
  maxEl: number;
  aosAz: number;
  maxAz: number;
  losAz: number;
  minRange: number;
  /** AOS/LOS arama sınırının dışında kaldı (örn. yer sabit uydu) */
  openStart: boolean;
  openEnd: boolean;
  /** Çıplak gözle görülebilen aralık */
  visible: { start: number; end: number; maxEl: number } | null;
}

export const VISIBLE_MIN_EL = 10;
export const DARK_SUN_EL = -6;
/** km. Daha uzaktaki uydular (konumlama, yer sabit) aydınlık olsa da gözle seçilemez. */
export const VISIBLE_MAX_RANGE = 2500;
/** Arama penceresinin dışına en çok bu kadar taşılır. */
const OVERRUN = 2 * 3600_000;

function bisect(f: (t: number) => number, below: number, above: number, level: number): number {
  for (let i = 0; i < 40 && Math.abs(above - below) > 1; i++) {
    const m = (below + above) / 2;
    if (f(m) >= level) above = m;
    else below = m;
  }
  return above;
}

function goldenMax(f: (t: number) => number, a: number, b: number): number {
  const g = (Math.sqrt(5) - 1) / 2;
  let c = b - g * (b - a);
  let d = a + g * (b - a);
  let fc = f(c);
  let fd = f(d);
  while (b - a > 20) {
    if (fc > fd) {
      b = d;
      d = c;
      fd = fc;
      c = b - g * (b - a);
      fc = f(c);
    } else {
      a = c;
      c = d;
      fc = fd;
      d = a + g * (b - a);
      fd = f(d);
    }
  }
  return (a + b) / 2;
}

/**
 * [start, end] aralığıyla kesişen geçişler.
 *
 * Yükselimin yerel tepelerini arar, sonra her tepeden iki yana yürüyüp eşik
 * geçişini ikiye bölmeyle bulur. Eşik üstü örnek aramak yerine tepe aradığı
 * için örnek adımından kısa, ufku sıyıran geçişleri de kaçırmaz.
 *
 * `air` açıkken yükselimler atmosferik kırılmayla birlikte, yani göründüğü gibidir.
 */
export function findPasses(rec: SatRec, station: Station, start: number, end: number, minEl = 0, air = true): Pass[] {
  const frame = stationFrame(station);
  const look = (t: number) => {
    const l = lookAt(rec, frame, t);
    if (l && air) l.el = apparentEl(l.el);
    return l;
  };
  const el = (t: number) => look(t)?.el ?? -90;
  const step = Math.min(60_000, (periodMinutes(rec) * 60_000) / 60);

  const t0 = start - 20 * 60_000;
  const n = Math.ceil((end + 20 * 60_000 - t0) / step);
  const e = new Float64Array(n + 1);
  for (let i = 0; i <= n; i++) e[i] = el(t0 + i * step);

  const peaks: number[] = [];
  if (e[0]! >= minEl) peaks.push(t0);
  for (let i = 1; i < n; i++) {
    // Eşiğin çok altındaki tepeler geçiş olamaz; 60 s'de yükselim en çok ~60° değişir.
    if (e[i]! >= e[i - 1]! && e[i]! > e[i + 1]! && e[i]! > minEl - 60) {
      const t = goldenMax(el, t0 + (i - 1) * step, t0 + (i + 1) * step);
      if (el(t) >= minEl) peaks.push(t);
    }
  }
  if (e[n]! >= minEl) peaks.push(t0 + n * step);

  const passes: Pass[] = [];
  for (const peak of peaks) {
    const last = passes[passes.length - 1];
    if (last && peak <= last.los) {
      // Aynı geçişin ikinci tepesi (yüksek ya da eliptik yörünge)
      const l = look(peak)!;
      if (l.el > last.maxEl) Object.assign(last, { tMax: peak, maxEl: l.el, maxAz: l.az });
      continue;
    }
    let a = peak;
    while (a > start - OVERRUN && el(a - step) >= minEl) a -= step;
    const openStart = a <= start - OVERRUN;
    const aos = openStart ? a : bisect(el, a - step, a, minEl);
    let b = peak;
    while (b < end + OVERRUN && el(b + step) >= minEl) b += step;
    const openEnd = b >= end + OVERRUN;
    const los = openEnd ? b : bisect(el, b + step, b, minEl);
    if (los < start || aos > end) continue;
    const l = look(peak)!;
    passes.push({
      aos,
      los,
      tMax: peak,
      maxEl: l.el,
      aosAz: look(aos)!.az,
      maxAz: l.az,
      losAz: look(los)!.az,
      minRange: l.range,
      openStart,
      openEnd,
      visible: null,
    });
  }

  for (const p of passes) {
    let vis: Pass['visible'] = null;
    for (const s of samplePass(rec, station, p, Math.max(5_000, (p.los - p.aos) / 300), air)) {
      p.minRange = Math.min(p.minRange, s.range);
      if (!s.visible) continue;
      if (!vis) vis = { start: s.t, end: s.t, maxEl: s.el };
      vis.end = s.t;
      vis.maxEl = Math.max(vis.maxEl, s.el);
    }
    p.visible = vis;
  }
  return passes;
}

/** Geçiş boyunca örnekler; ilk ve son örnek tam AOS ve LOS anıdır. */
export function samplePass(rec: SatRec, station: Station, p: Pick<Pass, 'aos' | 'los'>, stepMs: number, air = true): PassPoint[] {
  const frame = stationFrame(station);
  const n = Math.max(2, Math.ceil((p.los - p.aos) / stepMs));
  const out: PassPoint[] = [];
  for (let i = 0; i <= n; i++) {
    const t = p.aos + ((p.los - p.aos) * i) / n;
    const ecef = ecefState(rec, t);
    const teme = temeState(rec, t);
    if (!ecef || !teme) continue;
    const l = lookFrom(frame, ecef);
    if (air) l.el = apparentEl(l.el);
    const sunlit = isSunlit(teme.r, t);
    out.push({
      ...l,
      t,
      sunlit,
      visible: sunlit && l.el >= VISIBLE_MIN_EL && l.range <= VISIBLE_MAX_RANGE && sunElevation(frame, t) < DARK_SUN_EL,
    });
  }
  return out;
}

