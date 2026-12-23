import { dot, length, temeState, type SatRec, type Vec3 } from './orbit';

export interface Approach {
  norad: number;
  /** En yakın an */
  t: number;
  km: number;
  /** Bağıl hız, km/s */
  speed: number;
}

const MU = 398600.4418;
/** Ortalama yörünge öğeleri ile gerçek yükseklik arasındaki salınım payı, km */
const SLACK = 50;

interface Shell {
  low: number;
  high: number;
  /** En yüksek hız (yerberide), küçük bir payla; km/s */
  vMax: number;
}
function shell(rec: SatRec): Shell {
  const a = (MU / (rec.no / 60) ** 2) ** (1 / 3);
  const low = a * (1 - rec.ecco);
  return { low, high: a * (1 + rec.ecco), vMax: Math.sqrt((MU / a) * ((1 + rec.ecco) / (1 - rec.ecco))) * 1.01 };
}

type State = { r: Vec3; v: Vec3 };
const GRID_MS = 20_000;

/**
 * Seçili uydu binlerce uyduyla karşılaştırılır; konumu her seferinde baştan hesaplanmasın
 * diye 20 saniyelik ızgarada saklanır, arası kübik Hermite ile bulunur (hata 1 m'nin altında).
 */
export function track(rec: SatRec, start: number, end: number): (t: number) => State | null {
  const n = Math.ceil((end - start) / GRID_MS) + 2;
  const g = new Float64Array(n * 6).fill(NaN);
  const fill = (i: number) => {
    const s = temeState(rec, start + i * GRID_MS);
    if (s) g.set([s.r.x, s.r.y, s.r.z, s.v.x, s.v.y, s.v.z], i * 6);
    return !!s;
  };
  const h = GRID_MS / 1000;
  return (t) => {
    const x = (t - start) / GRID_MS;
    const i = Math.floor(x);
    if (i < 0 || i + 1 >= n) return temeState(rec, t);
    const [a, b] = [i * 6, i * 6 + 6];
    if ((Number.isNaN(g[a]!) && !fill(i)) || (Number.isNaN(g[b]!) && !fill(i + 1))) return null;
    const u = x - i;
    const w = 1 - u;
    const p0 = w * w * (1 + 2 * u);
    const p1 = u * u * (3 - 2 * u);
    const m0 = h * u * w * w;
    const m1 = -h * u * u * w;
    const q = (6 * u * w) / h;
    const n0 = w * (1 - 3 * u);
    const n1 = u * (3 * u - 2);
    return {
      r: {
        x: p0 * g[a]! + p1 * g[b]! + m0 * g[a + 3]! + m1 * g[b + 3]!,
        y: p0 * g[a + 1]! + p1 * g[b + 1]! + m0 * g[a + 4]! + m1 * g[b + 4]!,
        z: p0 * g[a + 2]! + p1 * g[b + 2]! + m0 * g[a + 5]! + m1 * g[b + 5]!,
      },
      v: {
        x: q * (g[b]! - g[a]!) + n0 * g[a + 3]! + n1 * g[b + 3]!,
        y: q * (g[b + 1]! - g[a + 1]!) + n0 * g[a + 4]! + n1 * g[b + 4]!,
        z: q * (g[b + 2]! - g[a + 2]!) + n0 * g[a + 5]! + n1 * g[b + 5]!,
      },
    };
  };
}

/**
 * İki uydunun [start, end] aralığında `maxKm` içine girdiği her dönemin en yakın anı.
 *
 * Aradaki uzaklık ne iki hızın toplamından hızlı kapanabilir ne de yerçekiminin izin
 * verdiğinden çabuk yön değiştirebilir; uzaktayken bu süre güvenle atlanır, böylece
 * hiçbir yaklaşma kaçmadan adım sayısı çok azalır.
 * `stateA`: aynı uydu çok sayıda uyduyla karşılaştırılırken paylaşılan konum tablosu.
 * Bütün aralığı `maxKm` içinde geçirenler (kenetli modül, birlikte uçan uydu) yaklaşma sayılmaz.
 */
export function closeApproaches(a: SatRec, b: SatRec, start: number, end: number, maxKm: number, stateA = track(a, start, end)): Omit<Approach, 'norad'>[] {
  const [sa, sb] = [shell(a), shell(b)];
  if (sa.low - SLACK - maxKm > sb.high || sb.low - SLACK - maxKm > sa.high) return [];
  const closing = sa.vMax + sb.vMax;
  // Bağıl ivme, iki uydunun en alçak noktasındaki yerçekimi toplamını geçemez; km/s²
  const pull = MU / (sa.low - SLACK) ** 2 + MU / (sb.low - SLACK) ** 2;
  const STEP = 10_000;

  const rel = (t: number) => {
    const [p, q] = [stateA(t), temeState(b, t)];
    if (!p || !q) return null;
    const d = { x: p.r.x - q.r.x, y: p.r.y - q.r.y, z: p.r.z - q.r.z };
    const v = { x: p.v.x - q.v.x, y: p.v.y - q.v.y, z: p.v.z - q.v.z };
    return { km: length(d), rate: dot(d, v), speed: length(v) };
  };

  const out: Omit<Approach, 'norad'>[] = [];
  let best: Omit<Approach, 'norad'> | null = null;
  let prev: { t: number; rate: number } | null = null;
  let left = false;
  const flush = () => {
    if (best) out.push(best);
    best = null;
  };
  for (let t = start; t <= end; ) {
    const s = rel(t);
    if (!s) break;
    if (prev && prev.rate < 0 && s.rate >= 0) {
      let [x, y] = [prev.t, t];
      while (y - x > 1) {
        const m = (x + y) / 2;
        if ((rel(m)?.rate ?? 0) < 0) x = m;
        else y = m;
      }
      const c = rel(y);
      if (c && c.km <= maxKm && (!best || c.km < best.km)) best = { t: y, km: c.km, speed: c.speed };
    }
    const far = s.km - maxKm;
    if (far > 0) {
      left = true;
      // Uzaklaşıyorsa bu dönem bitti; yaklaşıyorsa en yakın an henüz önümüzde
      if (s.rate >= 0) flush();
    }
    let skip = 0;
    if (far > 0) {
      // Uzaklık en az km + hız·s − pull·s²/2 kalır
      const speed = s.rate / s.km;
      skip = Math.max(far / closing, (speed + Math.sqrt(speed * speed + 2 * pull * far)) / pull);
      // Yaklaşırken düz gitse en yakın geçeceği uzaklıktan da en çok pull·s²/2 sapar
      const miss = s.rate < 0 ? Math.sqrt(Math.max(0, s.km ** 2 - (s.rate / s.speed) ** 2)) : s.km;
      if (miss > maxKm) skip = Math.max(skip, Math.sqrt((2 * (miss - maxKm)) / pull));
      skip *= 1000;
    }
    if (skip > STEP) {
      prev = null;
      t += skip;
    } else {
      prev = { t, rate: s.rate };
      // Yan yana uçanların uzaklığı yarım turda bir döner; dakikada bir bakmak yeter
      t += s.km < 100 && s.speed < 0.1 ? 6 * STEP : STEP;
    }
  }
  flush();
  return left ? out : [];
}
