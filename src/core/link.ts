import type { Obstruction, System } from './gnss';

export type Mode = 'sat' | 'night' | 'plan' | 'gnss';
export type Tab = 'passes' | 'sky' | 'stations' | 'close';

/** Bağlantının taşıdığı ekran. Verilmeyen alan, açan kişinin kendi ayarında kalır. */
export interface LinkView {
  mode: Mode;
  sat?: number;
  /** Uydunun bulunduğu grup; açan kişide kapalı olabilir */
  group?: string;
  place?: { lat: number; lon: number; alt: number };
  /** Yoksa bağlantı canlı saatle açılır */
  t?: number;
  camera?: { lat: number; lon: number; dist: number };
  tab?: Tab;
  minEl?: number;
  limit?: number;
  sizeKm?: number;
  days?: number;
  /** Kapatılan görüntüleme uyduları */
  offSats?: number[];
  mask?: number;
  offSystems?: System[];
  obstruction?: Obstruction;
}

const MODES: Record<string, Mode> = { uydu: 'sat', gece: 'night', cekim: 'plan', gnss: 'gnss' };
const TABS: Record<string, Tab> = { gecisler: 'passes', gokyuzu: 'sky', istasyonlar: 'stations', yaklasma: 'close' };
const TYPES: Record<string, Obstruction['type']> = { acik: 'open', cadde: 'street', duvar: 'wall', avlu: 'yard' };
const keyOf = <T>(o: Record<string, T>, v: T) => Object.keys(o).find((k) => o[k] === v)!;
const own = <T>(o: Record<string, T>, k: string | null): T | undefined => (k !== null && Object.hasOwn(o, k) ? o[k] : undefined);

/** `#ekran=gece&uydu=48274&yer=…`: sunucuya gönderilmeyen adres parçası. */
export function encodeLink(v: LinkView): string {
  const out: [string, string | number][] = [['ekran', keyOf(MODES, v.mode)]];
  const put = (k: string, x: string | number | undefined) => x !== undefined && x !== '' && out.push([k, x]);
  put('uydu', v.sat);
  put('grup', v.sat === undefined ? undefined : v.group);
  // 4 basamak yaklaşık 10 m
  if (v.place) put('yer', [v.place.lat.toFixed(4), v.place.lon.toFixed(4), ...(v.place.alt ? [Math.round(v.place.alt)] : [])].join(','));
  if (v.t !== undefined) put('saat', new Date(v.t).toISOString().replace(/\.\d+/, ''));
  if (v.camera) put('kamera', [v.camera.lat.toFixed(1), v.camera.lon.toFixed(1), v.camera.dist.toFixed(1)].join(','));
  if (v.tab) put('sekme', keyOf(TABS, v.tab));
  put('yukselim', v.minEl);
  put('kadir', v.limit);
  put('alan', v.sizeKm);
  put('gun', v.days);
  if (v.offSats) put('haric', v.offSats.join(',') || '0');
  put('aci', v.mask);
  if (v.offSystems) put('kapali', v.offSystems.join('') || '0');
  if (v.obstruction) put('engel', [keyOf(TYPES, v.obstruction.type), v.obstruction.dir, v.obstruction.angle].join(','));
  return '#' + out.map(([k, x]) => `${k}=${x}`).join('&');
}

/** Elle değiştirilmiş ya da bozuk alanlar yok sayılır; ekran adı yoksa bağlantı sayılmaz. */
export function decodeLink(hash: string): LinkView | null {
  const q = new URLSearchParams(hash.replace(/^#/, ''));
  const mode = own(MODES, q.get('ekran'));
  if (!mode) return null;
  const nums = (k: string) => (q.get(k) ?? '').split(',').map((x) => (x.trim() ? Number(x) : NaN));
  const num = (k: string, min: number, max: number) => {
    const [x] = nums(k);
    return x! >= min && x! <= max ? x : undefined;
  };
  const pick = (k: string, allowed: number[]) => {
    const [x] = nums(k);
    return allowed.includes(x!) ? x : undefined;
  };
  const v: LinkView = { mode };
  const sat = num('uydu', 1, 999_999_999);
  if (sat !== undefined && Number.isInteger(sat)) {
    v.sat = sat;
    const g = q.get('grup');
    if (g && /^[a-z]{1,20}$/.test(g)) v.group = g;
  }
  const [lat, lon, alt = 0] = nums('yer');
  if (Math.abs(lat!) <= 90 && Math.abs(lon!) <= 180) v.place = { lat: lat!, lon: lon!, alt: Math.abs(alt) < 10_000 ? alt : 0 };
  const t = Date.parse(q.get('saat') ?? '');
  // SGP4 aylar sonrası için anlamsızdır; saçma tarih uygulamayı kilitlemesin
  if (Math.abs(t - Date.UTC(2050, 0, 1)) < 40 * 365.25 * 86400_000) v.t = t;
  const [cLat, cLon, dist] = nums('kamera');
  if (Math.abs(cLat!) <= 90 && Math.abs(cLon!) <= 180 && dist! >= 7 && dist! <= 160) v.camera = { lat: cLat!, lon: cLon!, dist: dist! };
  v.tab = own(TABS, q.get('sekme'));
  v.minEl = pick('yukselim', [0, 5, 10, 20, 30]);
  v.limit = pick('kadir', [2, 3, 4, 5]);
  v.sizeKm = pick('alan', [0, 25, 50, 100, 200, 300]);
  v.days = pick('gun', [3, 7, 14]);
  if (q.has('haric')) v.offSats = nums('haric').filter((x) => Number.isInteger(x) && x > 0);
  v.mask = pick('aci', [0, 5, 10, 15, 20]);
  if (q.has('kapali')) v.offSystems = (['G', 'E', 'R', 'C'] as const).filter((s) => q.get('kapali')!.includes(s));
  const type = own(TYPES, (q.get('engel') ?? '').split(',')[0]!);
  const [, dir, angle] = nums('engel');
  if (type && dir! >= 0 && dir! < 360 && angle! >= 5 && angle! <= 85) v.obstruction = { type, dir: dir!, angle: angle! };
  for (const k of Object.keys(v) as (keyof LinkView)[]) if (v[k] === undefined) delete v[k];
  return v;
}
