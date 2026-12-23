import type { Omm } from './core/orbit';
import { unpack, type Packed } from './core/pack';

export interface Group {
  id: string;
  name: string;
  color: string;
  size: number;
}

export const GROUPS: Group[] = [
  { id: 'custom', name: 'Eklediklerim', color: '#ffffff', size: 7 },
  { id: 'stations', name: 'Uzay istasyonları', color: '#e76624', size: 7 },
  { id: 'resource', name: 'Yer gözlem', color: '#00a888', size: 5 },
  { id: 'weather', name: 'Hava durumu', color: '#d28e05', size: 5 },
  { id: 'gnss', name: 'Konumlama (GPS, Galileo…)', color: '#9887ef', size: 5 },
  { id: 'geo', name: 'Yer sabit', color: '#0aac23', size: 4 },
  { id: 'visual', name: 'En parlaklar', color: '#eb6263', size: 5 },
  { id: 'oneweb', name: 'OneWeb', color: '#e24d8b', size: 3 },
  { id: 'starlink', name: 'Starlink', color: '#338ced', size: 2.6 },
];

export interface Sat {
  id: number;
  name: string;
  omm: Omm;
  group: Group;
}

export interface GroupData {
  sats: Sat[];
  time: number;
  stale: boolean;
}

export const toSats = (omms: Omm[], group: Group): Sat[] =>
  omms.map((omm) => ({ id: Number(omm.NORAD_CAT_ID), name: String(omm.OBJECT_NAME), omm, group }));

/** GitHub Pages gibi sunucusuz yayında veri derleme sırasında yazılan dosyalardan okunur. */
const STATIC = import.meta.env.MODE === 'static';
const STALE_AFTER = 24 * 3600_000;
let times: Promise<Record<string, string>> | null = null;

async function getJson<T>(path: string): Promise<{ body: T; headers: Headers }> {
  const res = await fetch(import.meta.env.BASE_URL + path);
  if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? `Sunucu hatası ${res.status}`);
  return { body: (await res.json()) as T, headers: res.headers };
}

/** Bir GNSS uydusunun yayın kodu ve sağlığı; `km`: yayınladığı konumla yörünge verisi arasındaki fark */
export interface GnssStatus {
  id: string;
  norad: number;
  healthy: boolean;
  km: number;
}
export const fetchGnssStatus = async () => (await getJson<GnssStatus[]>(STATIC ? 'data/gnss-status.json' : 'api/gp/gnss-status')).body;

async function fetchOmms(id: string): Promise<{ omms: Omm[]; time: number; stale: boolean }> {
  if (STATIC) {
    times ??= getJson<Record<string, string>>('data/times.json').then((r) => r.body);
    // Bir sonraki tazelemede ya da hatadan sonra yeniden okunsun
    setTimeout(() => (times = null), 60_000);
    const [{ body }, t] = await Promise.all([getJson<Omm[] | Packed>(`data/${id}.json`), times]);
    const time = Date.parse(t[id] ?? '') || 0;
    return { omms: Array.isArray(body) ? body : unpack(body), time, stale: Date.now() - time > STALE_AFTER };
  }
  const { body, headers } = await getJson<Omm[]>(`api/gp/${id}`);
  return { omms: body, time: Date.parse(headers.get('X-Data-Time') ?? '') || Date.now(), stale: headers.get('X-Data-Stale') === '1' };
}

/** Gözle görülebilecek uydular; kayıtlarda ayrıca STD_MAG (standart parlaklık) vardır. */
export async function fetchBright(): Promise<GroupData> {
  const { omms, time, stale } = await fetchOmms('bright');
  return { sats: toSats(omms, GROUPS.find((g) => g.id === 'visual')!), time, stale };
}

export async function fetchGroup(group: Group): Promise<GroupData> {
  // Yer gözlem grubu, CelesTrak'ın o gruba koymadığı Sentinel-1C/1D ve İMECE ile tamamlanır.
  // Ek liste alınamazsa ana grup yine açılır.
  const extra = group.id === 'resource' ? fetchOmms('imaging').catch(() => null) : null;
  const { omms, time, stale } = await fetchOmms(group.id);
  const known = new Set(omms.map((o) => Number(o.NORAD_CAT_ID)));
  const more = (await extra)?.omms.filter((o) => !known.has(Number(o.NORAD_CAT_ID))) ?? [];
  return { sats: toSats([...omms, ...more], group), time, stale };
}
