import {
  DEG,
  dot,
  ecefState,
  isSunlit,
  length,
  lookFrom,
  stationFrame,
  sunDirection,
  sunElevation,
  temeState,
  type SatRec,
  type Station,
  type StationFrame,
  type Vec3,
} from './orbit';
import { DARK_SUN_EL, VISIBLE_MIN_EL } from './passes';

type Site = Pick<Station, 'lat' | 'lon' | 'alt'>;

/**
 * Görünen parlaklık (kadir; küçük olan parlak). `std`: 1000 km uzakta ve tam
 * aydınlıkken parlaklık (McCants tanımı). Uydu, yaygın yansıtan bir küre gibi
 * alınır ve aydınlık kesri faz açısından bulunur. Hava sönümü eklenmez.
 */
export function magnitude(std: number, range: number, phaseCos: number): number {
  return std + 5 * Math.log10(range / 1000) - 2.5 * Math.log10(Math.max(1e-4, (1 + phaseCos) / 2));
}

/** Uydudan bakınca Güneş ile gözlemci arasındaki açının kosinüsü. */
function phaseCos(f: StationFrame, sat: Vec3, t: number): number {
  const d = { x: f.p.x - sat.x, y: f.p.y - sat.y, z: f.p.z - sat.z };
  return dot(d, sunDirection(t)) / length(d);
}

/** Listelenen en sönük parlaklık, kadir (karanlık yerde çıplak göz sınırına yakın) */
export const FAINTEST = 5;

export interface Night {
  /** Bu andan `end` anına kadar "bu gece" aynı gecedir */
  from: number;
  start: number;
  end: number;
}

const MIN = 60_000;
const HOUR = 60 * MIN;

/** Güneş'in 6° altta olduğu, `t` anını içeren ya da ondan sonraki ilk dönem. */
export function nightAt(site: Site, t: number): Night | null {
  const f = stationFrame(site);
  const dark = (x: number) => sunElevation(f, x) < DARK_SUN_EL;
  /** Karanlık durumunun değiştiği ilk an; `limit` içinde değişmiyorsa null */
  const change = (from: number, dir: 1 | -1, limit: number): number | null => {
    const was = dark(from);
    for (let x = from; Math.abs(x - from) < limit; x += dir * 10 * MIN) {
      if (dark(x + dir * 10 * MIN) === was) continue;
      let [a, b] = [x, x + dir * 10 * MIN];
      while (Math.abs(b - a) > 500) {
        const m = (a + b) / 2;
        if (dark(m) === was) a = m;
        else b = m;
      }
      return (a + b) / 2;
    }
    return null;
  };
  if (dark(t)) {
    // Kutup gecesinde sınır yoktur; 24 saatlik bir pencere alınır
    const start = change(t, -1, 24 * HOUR) ?? t - 12 * HOUR;
    return { from: start, start, end: change(t, 1, 24 * HOUR) ?? t + 12 * HOUR };
  }
  const start = change(t, 1, 24 * HOUR);
  if (start === null) return null;
  const inside = start + 1000;
  return { from: change(t, -1, 24 * HOUR) ?? t, start, end: change(inside, 1, 24 * HOUR) ?? inside + 24 * HOUR };
}

export interface SkyPoint {
  t: number;
  az: number;
  el: number;
  range: number;
  mag: number;
}
/** Görünmenin başlama ya da bitme nedeni: 10° sınırı, Dünya'nın gölgesi, uzaklık, gecenin sınırı */
export type Edge = 'alt' | 'far' | 'shadow' | 'night';

export interface Sighting {
  norad: number;
  first: SkyPoint;
  /** Görünen bölümün en yüksek noktası */
  top: SkyPoint;
  last: SkyPoint;
  brightest: SkyPoint;
  startsBy: Edge;
  endsBy: Edge;
}

/**
 * Uydunun gece boyunca karanlık gökyüzünde, aydınlık ve 10° üstünde olduğu aralıklar.
 * Hiçbir anında 5 kadire ulaşmayan geçişler atlanabilir.
 */
export function findSightings(norad: number, std: number, rec: SatRec, site: Site, night: Pick<Night, 'start' | 'end'>): Sighting[] {
  const f = stationFrame(site);
  const RE = length(f.p);
  const a = (398600.4418 / (rec.no / 60) ** 2) ** (1 / 3);
  // Uydunun 10° üstünde olabileceği en büyük yer merkez açısı (en yüksek noktasındayken)
  const reach = Math.acos(Math.min(1, (6357 / (a * (1 + rec.ecco))) * Math.cos(VISIBLE_MIN_EL * DEG))) - VISIBLE_MIN_EL * DEG;
  // En hızlı (yerberideki) açısal hız, Dünya'nın dönüşüyle birlikte; rad/ms
  const rate = (rec.no * (1 + rec.ecco) ** 2 / (1 - rec.ecco ** 2) ** 1.5 + 0.0044) / MIN;
  // Bundan uzakta tam aydınlık olsa da görülmez. Alt sınır, alçak yörüngedekilerin
  // geçişi 10°'de başlayıp bitsin diye; basık yörüngedekiler ise saatlerce listelenmesin.
  const near = Math.max(3000, 1000 * 10 ** ((FAINTEST - std) / 5));
  const STEP = 20_000;

  const state = (t: number) => {
    const s = ecefState(rec, t);
    if (!s) return null;
    const l = lookFrom(f, s);
    const up = l.el >= VISIBLE_MIN_EL;
    const far = l.range > near;
    return { s, l, up, far, seen: up && !far && isSunlit(temeState(rec, t)!.r, t) };
  };
  const point = (t: number): SkyPoint => {
    const { s, l } = state(t)!;
    return { t, az: l.az, el: l.el, range: l.range, mag: magnitude(std, l.range, phaseCos(f, s.r, t)) };
  };
  const edge = (out: number, inside: number) => {
    let [x, y] = [out, inside];
    while (Math.abs(y - x) > 200) {
      const m = (x + y) / 2;
      if (state(m)?.seen) y = m;
      else x = m;
    }
    const o = state(x);
    return { t: y, by: (!o?.up ? 'alt' : o.far ? 'far' : 'shadow') as Edge };
  };

  const out: Sighting[] = [];
  let begin: { t: number; by: Edge } | null = null;
  let prev = night.start;
  const close = (end: { t: number; by: Edge }) => {
    const n = Math.max(2, Math.ceil((end.t - begin!.t) / 2000));
    const pts = Array.from({ length: n + 1 }, (_, i) => point(begin!.t + ((end.t - begin!.t) * i) / n));
    out.push({
      norad,
      first: pts[0]!,
      top: pts.reduce((p, q) => (q.el > p.el ? q : p)),
      last: pts[n]!,
      brightest: pts.reduce((p, q) => (q.mag < p.mag ? q : p)),
      startsBy: begin!.by,
      endsBy: end.by,
    });
    begin = null;
  };
  for (let t = night.start; ; ) {
    const c = state(t);
    if (!c) return out;
    if (c.seen && !begin) begin = t === night.start ? { t, by: 'night' } : edge(prev, t);
    else if (!c.seen && begin) close(edge(t, prev));
    if (t >= night.end) break;
    prev = t;
    // Uydu görüş alanından uzaksa oraya varamayacağı süre atlanır
    const gap = Math.acos(Math.max(-1, Math.min(1, dot(c.s.r, f.p) / length(c.s.r) / RE))) - reach;
    // Uzaklık, kaçış hızı ile Dünya'nın dönüşünün toplamından hızlı azalamaz
    const wait = Math.max((gap / rate) * 0.95, ((c.l.range - near) / 11.7) * 1000);
    t = Math.min(night.end, t + Math.max(STEP, begin ? 0 : wait));
  }
  if (begin) close({ t: night.end, by: 'night' });
  return out;
}
