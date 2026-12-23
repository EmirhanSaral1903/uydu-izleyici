import type { Omm } from './core/orbit';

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

export async function fetchGroup(group: Group): Promise<GroupData> {
  const res = await fetch(`${import.meta.env.BASE_URL}api/gp/${group.id}`);
  if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? `Sunucu hatası ${res.status}`);
  const omms = (await res.json()) as Omm[];
  return {
    sats: toSats(omms, group),
    time: Date.parse(res.headers.get('X-Data-Time') ?? '') || Date.now(),
    stale: res.headers.get('X-Data-Stale') === '1',
  };
}
