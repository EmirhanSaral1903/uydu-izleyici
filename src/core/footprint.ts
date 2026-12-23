import { DEG, length, type Vec3 } from './orbit';

/** WGS84 yarı eksenleri, km */
export const WGS84_A = 6378.137;
export const WGS84_B = 6356.7523142;

/** Yer merkezinden verilen yöndeki ışının elipsoidi deldiği nokta. */
export function onEllipsoid(d: Vec3): Vec3 {
  const k = 1 / Math.sqrt((d.x * d.x + d.y * d.y) / WGS84_A ** 2 + (d.z * d.z) / WGS84_B ** 2);
  return { x: d.x * k, y: d.y * k, z: d.z * k };
}

/** Yüzeydeki bir noktadan uydunun yükselimi (derece). */
export function elevationFrom(p: Vec3, sat: Vec3): number {
  const n = { x: p.x / WGS84_A ** 2, y: p.y / WGS84_A ** 2, z: p.z / WGS84_B ** 2 };
  const d = { x: sat.x - p.x, y: sat.y - p.y, z: sat.z - p.z };
  return Math.asin((n.x * d.x + n.y * d.y + n.z * d.z) / (length(n) * length(d))) / DEG;
}

/**
 * Uydunun en az `minEl` derece yükselimle görüldüğü bölgenin sınırı (ECEF, km).
 *
 * Küresel formül yerine her yönde elipsoit üzerinde çözülür. Böylece bir
 * istasyon ancak geçiş hesabı da "görünür" diyorsa çemberin içinde kalır.
 */
export function footprint(sat: Vec3, minEl = 0, segments = 128): Vec3[] {
  const r = length(sat);
  const s = { x: sat.x / r, y: sat.y / r, z: sat.z / r };
  // s'ye dik iki eksen
  const h = Math.hypot(s.x, s.y);
  const e = h > 1e-9 ? { x: -s.y / h, y: s.x / h, z: 0 } : { x: 0, y: 1, z: 0 };
  const n = { x: s.y * e.z - s.z * e.y, y: s.z * e.x - s.x * e.z, z: s.x * e.y - s.y * e.x };
  const out: Vec3[] = [];
  for (let i = 0; i < segments; i++) {
    const b = (i / segments) * 2 * Math.PI;
    const [cb, sb] = [Math.cos(b), Math.sin(b)];
    const u = { x: cb * n.x + sb * e.x, y: cb * n.y + sb * e.y, z: cb * n.z + sb * e.z };
    const at = (a: number) => {
      const [c, q] = [Math.cos(a), Math.sin(a)];
      return onEllipsoid({ x: c * s.x + q * u.x, y: c * s.y + q * u.y, z: c * s.z + q * u.z });
    };
    let lo = 0;
    let hi = Math.PI / 2;
    for (let k = 0; k < 26; k++) {
      const m = (lo + hi) / 2;
      if (elevationFrom(at(m), sat) >= minEl) lo = m;
      else hi = m;
    }
    out.push(at(lo));
  }
  return out;
}

/** Footprint'in yer yüzeyi boyunca yaklaşık yarıçapı (km). */
export function footprintRadiusKm(sat: Vec3, minEl = 0): number {
  const r = length(sat);
  const R = 6371.0088;
  const e = minEl * DEG;
  return R * (Math.acos((R * Math.cos(e)) / r) - e);
}
