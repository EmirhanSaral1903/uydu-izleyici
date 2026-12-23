import { onEllipsoid } from './footprint';
import {
  DEG,
  ecefState,
  length,
  lookAt,
  periodMinutes,
  stationFrame,
  sunElevation,
  type SatRec,
  type StationFrame,
  type Vec3,
} from './orbit';

/**
 * Bakış açıları uydudan ölçülür: 0 tam aşağı, uçuş yönünün sağı pozitif.
 * - sweep: şerit sabittir, uydu geçtiği her yerde aynı genişliği tarar.
 * - sar: sağa bakan radar; sınırlar yerdeki gelme açısıyla tanımlıdır.
 * - agile: uydu yana yatıp hedefe döner; dar bir şeridi hedefin üstüne koyar.
 */
export type Geometry =
  | { type: 'sweep'; halfFov: number }
  | { type: 'sar'; minInc: number; maxInc: number }
  | { type: 'agile'; maxRoll: number; swathKm: number };

export interface Sensor {
  norad: number;
  name: string;
  mission: string;
  geometry: Geometry;
  /** Kullanıcıya gösterilen kısa açıklama */
  note: string;
}

const S1: Geometry = { type: 'sar', minInc: 30.7, maxInc: 45.9 };
const S2: Geometry = { type: 'sweep', halfFov: 10.3 };
const LS: Geometry = { type: 'sweep', halfFov: 7.5 };

/** Değerlerin kaynağı README'de. */
export const SENSORS: Sensor[] = [
  { norad: 62261, name: 'Sentinel-1C', mission: 'Sentinel-1', geometry: S1, note: 'Radar, 250 km şerit' },
  { norad: 66315, name: 'Sentinel-1D', mission: 'Sentinel-1', geometry: S1, note: 'Radar, 250 km şerit' },
  { norad: 40697, name: 'Sentinel-2A', mission: 'Sentinel-2', geometry: S2, note: 'Optik, 290 km şerit' },
  { norad: 42063, name: 'Sentinel-2B', mission: 'Sentinel-2', geometry: S2, note: 'Optik, 290 km şerit' },
  { norad: 60989, name: 'Sentinel-2C', mission: 'Sentinel-2', geometry: S2, note: 'Optik, 290 km şerit' },
  { norad: 39084, name: 'Landsat 8', mission: 'Landsat', geometry: LS, note: 'Optik, 185 km şerit' },
  { norad: 49260, name: 'Landsat 9', mission: 'Landsat', geometry: LS, note: 'Optik, 185 km şerit' },
  { norad: 41875, name: 'Göktürk-1', mission: 'Göktürk-1', geometry: { type: 'agile', maxRoll: 30, swathKm: 15 }, note: 'Optik, 15 km, yönlenebilir' },
  { norad: 39030, name: 'Göktürk-2', mission: 'Göktürk-2', geometry: { type: 'agile', maxRoll: 30, swathKm: 20 }, note: 'Optik, 20 km, yönlenebilir' },
  { norad: 56178, name: 'İMECE', mission: 'İMECE', geometry: { type: 'agile', maxRoll: 30, swathKm: 14 }, note: 'Optik, 14 km, yönlenebilir' },
];

export const isRadar = (s: Sensor) => s.geometry.type === 'sar';
/** Optik çekim için hedefte gereken en düşük Güneş yükselimi, derece. */
export const MIN_SUN_EL = 5;

export interface Target {
  lat: number;
  lon: number;
  /** Kare alanın kenarı, km. 0: tek nokta */
  sizeKm: number;
}

export interface Opportunity {
  norad: number;
  /** Hedef merkezinin uçuş yönüne dik düzleme girdiği an */
  t: number;
  /** Merkeze bakış açısı, sağ pozitif */
  look: number;
  /** Merkezdeki gelme açısı */
  inc: number;
  sunEl: number;
  ascending: boolean;
  /** Alanın kapsanan oranı, 0-1 */
  coverage: number;
  /** Kapsanan ızgara noktaları (alanGrid sırasıyla) */
  mask: boolean[];
}

export const GRID = 11;

/** Alanı temsil eden noktalar; sizeKm 0 ise yalnızca merkez. */
export function areaGrid(a: Target): { lat: number; lon: number }[] {
  if (!a.sizeKm) return [{ lat: a.lat, lon: a.lon }];
  const out = [];
  for (let i = 0; i < GRID; i++) {
    for (let j = 0; j < GRID; j++) {
      const dy = (i / (GRID - 1) - 0.5) * a.sizeKm;
      const dx = (j / (GRID - 1) - 0.5) * a.sizeKm;
      out.push(offset(a, dx, dy));
    }
  }
  return out;
}

export function offset(a: { lat: number; lon: number }, dx: number, dy: number) {
  const lat = Math.max(-89.9, Math.min(89.9, a.lat + dy / 111.2));
  return { lat, lon: a.lon + dx / (111.32 * Math.cos(a.lat * DEG)) };
}

interface Crossing {
  t: number;
  look: number;
  inc: number;
}

/**
 * Noktanın, uydunun uçuş yönüne dik düzleme girdiği an ve o andaki açılar.
 * Şerit tarayıcı ve yan bakışlı radar bir noktayı tam bu anda görür.
 */
export function crossing(rec: SatRec, f: StationFrame, near: number): Crossing | null {
  let t = near;
  for (let i = 0; i < 15; i++) {
    const s = ecefState(rec, t);
    if (!s) return null;
    const v2 = s.v.x ** 2 + s.v.y ** 2 + s.v.z ** 2;
    const step = (((f.p.x - s.r.x) * s.v.x + (f.p.y - s.r.y) * s.v.y + (f.p.z - s.r.z) * s.v.z) / v2) * 1000;
    t += step * 0.9; // yörünge eğriliği yüzünden tam adım biraz fazla gelir
    if (Math.abs(step) < 5) break;
  }
  if (Math.abs(t - near) > 5 * 60_000) return null;
  const s = ecefState(rec, t)!;
  const d = { x: f.p.x - s.r.x, y: f.p.y - s.r.y, z: f.p.z - s.r.z };
  const R = length(d);
  const right = cross(s.v, s.r);
  const down = -(d.x * s.r.x + d.y * s.r.y + d.z * s.r.z) / (R * length(s.r));
  const up = -(d.x * f.up.x + d.y * f.up.y + d.z * f.up.z) / R;
  if (up <= 0) return null;
  return {
    t,
    look: (Math.acos(Math.min(1, down)) / DEG) * Math.sign(d.x * right.x + d.y * right.y + d.z * right.z),
    inc: Math.acos(Math.min(1, up)) / DEG,
  };
}

const cross = (a: Vec3, b: Vec3): Vec3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });

/** Nokta görüntülenir mi? `roll`: yönlenebilir uydunun hedefe yatış açısı. */
function sees(g: Geometry, c: Crossing, roll: number, altKm: number): boolean {
  if (g.type === 'sweep') return Math.abs(c.look) <= g.halfFov;
  if (g.type === 'sar') return c.look > 0 && c.inc >= g.minInc && c.inc <= g.maxInc;
  return Math.abs(c.look - roll) <= Math.atan(g.swathKm / 2 / altKm) / DEG;
}

export function findOpportunities(sensor: Sensor, rec: SatRec, area: Target, start: number, end: number): Opportunity[] {
  const g = sensor.geometry;
  const center = stationFrame({ lat: area.lat, lon: area.lon, alt: 0 });
  const grid = areaGrid(area).map((p) => stationFrame({ ...p, alt: 0 }));
  const step = Math.min(60_000, (periodMinutes(rec) * 60_000) / 60);
  const el = (t: number) => lookAt(rec, center, t)?.el ?? -90;
  const out: Opportunity[] = [];
  let [a, b] = [el(start - step), el(start)];
  for (let t = start; t <= end; t += step) {
    const c = el(t + step);
    // Her yaklaşma yükselimde bir tepe bırakır; alçak tepeleri hiçbir algılayıcı göremez.
    if (b >= a && b > c && b > 15) {
      const o = evaluate(t);
      if (o && o.t >= start && o.t <= end) out.push(o);
    }
    [a, b] = [b, c];
  }
  return out;

  function evaluate(near: number): Opportunity | null {
    const c = crossing(rec, center, near);
    if (!c) return null;
    if (g.type === 'agile' && Math.abs(c.look) > g.maxRoll) return null;
    const sunEl = sunElevation(center, c.t);
    if (g.type !== 'sar' && sunEl < MIN_SUN_EL) return null;
    const s = ecefState(rec, c.t)!;
    const alt = length(s.r) - length(center.p);
    const mask = grid.map((f) => {
      const p = grid.length === 1 ? c : crossing(rec, f, c.t);
      return !!p && sees(g, p, c.look, alt);
    });
    const hit = mask.filter(Boolean).length;
    if (!hit) return null;
    return { norad: sensor.norad, t: c.t, look: c.look, inc: c.inc, sunEl, ascending: s.v.z > 0, coverage: hit / mask.length, mask };
  }
}

/** Fırsatlar sırayla eklendiğinde her birinden sonra alanın toplam kapsanan oranı. */
export function cumulativeCoverage(list: Opportunity[]): number[] {
  const seen: boolean[] = [];
  return list.map((o) => {
    o.mask.forEach((m, i) => (seen[i] ||= m));
    return seen.filter(Boolean).length / o.mask.length;
  });
}

/** Uydudan, uçuş yönüne dik düzlemde verilen açıyla çıkan ışının yere değdiği nokta (ECEF, km). */
function groundAt(s: { r: Vec3; v: Vec3 }, look: number): Vec3 | null {
  const r = length(s.r);
  const right = cross(s.v, s.r);
  const n = length(right);
  const [sa, ca] = [Math.sin(look * DEG), Math.cos(look * DEG)];
  const d = {
    x: (-s.r.x / r) * ca + (right.x / n) * sa,
    y: (-s.r.y / r) * ca + (right.y / n) * sa,
    z: (-s.r.z / r) * ca + (right.z / n) * sa,
  };
  // Elipsoitle kesişim: z eksenini ölçekleyip küreye indir
  const [A, B] = [6378.137, 6356.7523142];
  const k = A / B;
  const [oz, dz] = [s.r.z * k, d.z * k];
  const a = d.x ** 2 + d.y ** 2 + dz ** 2;
  const h = s.r.x * d.x + s.r.y * d.y + oz * dz;
  const c = s.r.x ** 2 + s.r.y ** 2 + oz ** 2 - A ** 2;
  const disc = h * h - a * c;
  if (disc < 0) return null;
  const q = (-h - Math.sqrt(disc)) / a;
  return onEllipsoid({ x: s.r.x + d.x * q, y: s.r.y + d.y * q, z: s.r.z + d.z * q });
}

/** Radarın gelme açısı sınırını bu irtifadaki bakış açısına çevirir. */
function lookForIncidence(s: { r: Vec3; v: Vec3 }, inc: number): number {
  let [lo, hi] = [0, 60];
  for (let i = 0; i < 24; i++) {
    const m = (lo + hi) / 2;
    const p = groundAt(s, m);
    if (!p) {
      hi = m;
      continue;
    }
    const n = { x: p.x / 6378.137 ** 2, y: p.y / 6378.137 ** 2, z: p.z / 6356.7523142 ** 2 };
    const d = { x: s.r.x - p.x, y: s.r.y - p.y, z: s.r.z - p.z };
    const at = Math.acos((n.x * d.x + n.y * d.y + n.z * d.z) / (length(n) * length(d))) / DEG;
    if (at < inc) lo = m;
    else hi = m;
  }
  return lo;
}

/** Haritada çizilecek şeridin iki kenarı; hedefin `halfSec` saniye öncesi ve sonrası. */
export function swathEdges(sensor: Sensor, rec: SatRec, o: Opportunity, halfSec: number, n = 40): [Vec3, Vec3][] {
  const g = sensor.geometry;
  const out: [Vec3, Vec3][] = [];
  for (let i = 0; i <= n; i++) {
    const s = ecefState(rec, o.t + (i / n - 0.5) * 2 * halfSec * 1000);
    if (!s) continue;
    let lim: [number, number];
    if (g.type === 'sweep') lim = [-g.halfFov, g.halfFov];
    else if (g.type === 'sar') lim = [lookForIncidence(s, g.minInc), lookForIncidence(s, g.maxInc)];
    else {
      const h = Math.atan(g.swathKm / 2 / (length(s.r) - 6371)) / DEG;
      lim = [o.look - h, o.look + h];
    }
    const [a, b] = [groundAt(s, lim[0]), groundAt(s, lim[1])];
    if (a && b) out.push([a, b]);
  }
  return out;
}
