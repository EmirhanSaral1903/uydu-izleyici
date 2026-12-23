import { DEG, ecefState, lookFrom, type SatRec, type StationFrame } from './orbit';

export type System = 'G' | 'E' | 'R' | 'C';
export const SYSTEMS: { id: System; name: string; color: string }[] = [
  { id: 'G', name: 'GPS', color: '#338ced' },
  { id: 'E', name: 'Galileo', color: '#e76624' },
  { id: 'R', name: 'GLONASS', color: '#00a888' },
  { id: 'C', name: 'BeiDou', color: '#d28e05' },
];

/** Çevredeki engel. `dir` ve `angle` derece. */
export interface Obstruction {
  type: 'open' | 'street' | 'wall' | 'yard';
  /** Cadde: caddenin uzandığı yön. Duvar: duvarın bulunduğu yön. */
  dir: number;
  /** Engelin tepesinin, tam karşısından bakınca yükselimi */
  angle: number;
}

/**
 * Verilen azimutta gökyüzünün açılmaya başladığı yükselim (derece).
 * Uzun ve düz bir duvarın tepesi, yana doğru bakıldıkça alçalır:
 * tan(yükselim) = tan(angle) · cos(duvarın dikine olan açı)
 */
export function horizon(o: Obstruction, mask: number, az: number): number {
  let h = 0;
  const c = Math.cos((az - o.dir) * DEG);
  if (o.type === 'yard') h = o.angle;
  else if (o.type !== 'open') {
    const k = o.type === 'street' ? Math.sqrt(Math.max(0, 1 - c * c)) : Math.max(0, c);
    h = Math.atan(Math.tan(o.angle * DEG) * k) / DEG;
  }
  return Math.max(mask, h);
}

export interface Dop {
  pdop: number;
  hdop: number;
  vdop: number;
}

/**
 * Uydu geometrisinin konum hatasını kaç kat büyüttüğü. Bilinmeyenler: üç konum
 * bileşeni ve her sistem için ayrı bir alıcı saati (sistem saatleri farklıdır).
 * Uydu sayısı bilinmeyenlerden azsa ya da geometri tekilse null.
 */
export function dop(sats: { az: number; el: number; sys: System }[]): Dop | null {
  const systems = [...new Set(sats.map((s) => s.sys))];
  const n = 3 + systems.length;
  if (sats.length < n) return null;
  // Normal matris ve birim matris yan yana: Gauss-Jordan ile tersi
  const m = Array.from({ length: n }, (_, i) => Array.from({ length: 2 * n }, (_, j) => (j === n + i ? 1 : 0)));
  for (const s of sats) {
    const c = Math.cos(s.el * DEG);
    const row = [c * Math.sin(s.az * DEG), c * Math.cos(s.az * DEG), Math.sin(s.el * DEG), ...systems.map((k) => (k === s.sys ? 1 : 0))];
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) m[i]![j]! += row[i]! * row[j]!;
  }
  for (let i = 0; i < n; i++) {
    let p = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(m[r]![i]!) > Math.abs(m[p]![i]!)) p = r;
    if (Math.abs(m[p]![i]!) < 1e-9) return null;
    [m[i], m[p]] = [m[p]!, m[i]!];
    const d = m[i]![i]!;
    for (let j = 0; j < 2 * n; j++) m[i]![j]! /= d;
    for (let r = 0; r < n; r++) {
      const f = m[r]![i]!;
      if (r === i || !f) continue;
      for (let j = 0; j < 2 * n; j++) m[r]![j]! -= f * m[i]![j]!;
    }
  }
  const q = (i: number) => m[i]![n + i]!;
  if (!(q(0) > 0 && q(1) > 0 && q(2) > 0)) return null;
  return { pdop: Math.sqrt(q(0) + q(1) + q(2)), hdop: Math.sqrt(q(0) + q(1)), vdop: Math.sqrt(q(2)) };
}

/** Uyduların belirli anlardaki azimut ve yükselimi; [uydu][an] sırasıyla düz dizi. */
export interface SkyTable {
  start: number;
  step: number;
  steps: number;
  az: Float32Array<ArrayBuffer>;
  el: Float32Array<ArrayBuffer>;
}

export function skyTable(recs: SatRec[], f: StationFrame, start: number, step: number, steps: number): SkyTable {
  const az = new Float32Array(recs.length * steps);
  const el = new Float32Array(recs.length * steps).fill(-90);
  recs.forEach((rec, i) => {
    for (let k = 0; k < steps; k++) {
      const s = ecefState(rec, start + k * step);
      if (!s) continue;
      const l = lookFrom(f, s);
      az[i * steps + k] = l.az;
      el[i * steps + k] = l.el;
    }
  });
  return { start, step, steps, az, el };
}

export function rating(pdop: number | null): string {
  if (pdop === null) return 'konum hesaplanamaz';
  if (pdop <= 2) return 'çok iyi';
  if (pdop <= 5) return 'iyi';
  if (pdop <= 10) return 'orta';
  return 'zayıf';
}
