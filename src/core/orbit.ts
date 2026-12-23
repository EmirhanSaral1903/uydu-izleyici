import {
  eciToEcf,
  eciToEcfVelocity,
  eciToGeodetic,
  geodeticToEcf,
  gstime,
  jday,
  json2satrec,
  sgp4,
  shadowFraction,
  sunPos,
  type OMMJsonObject,
  type SatRec,
} from 'satellite.js';

export type Omm = OMMJsonObject;
export type { SatRec };

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Station {
  id: string;
  name: string;
  /** Derece, kuzey pozitif (jeodezik enlem) */
  lat: number;
  /** Derece, doğu pozitif */
  lon: number;
  /** Elipsoit üstü yükseklik, metre */
  alt: number;
}

export interface Look {
  /** Derece, kuzeyden doğuya */
  az: number;
  /** Derece, geometrik (atmosferik kırılma yok) */
  el: number;
  /** km */
  range: number;
  /** km/s, uzaklaşırken pozitif */
  rangeRate: number;
}

export const DEG = Math.PI / 180;
export const C_KM_S = 299792.458;

export const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
export const length = (v: Vec3) => Math.sqrt(dot(v, v));

export function makeSatrec(omm: Omm): SatRec {
  return json2satrec(omm);
}

/** TEME konum (km) ve hız (km/s). Uydu düşmüşse ya da veri bozuksa null. */
export function temeState(rec: SatRec, t: number): { r: Vec3; v: Vec3 } | null {
  // propagate() ile aynı; Date'i takvim alanlarına bölüp geri çevirmediği için iki kat hızlı
  const pv = sgp4(rec, (t - epochMs(rec)) / 60_000);
  if (!pv || !pv.position || !Number.isFinite(pv.position.x)) return null;
  return { r: pv.position, v: pv.velocity };
}

export const gmst = (t: number) => gstime(new Date(t));

/** Dünya'ya sabit (ECEF) konum ve gerçek ECEF hızı. */
export function ecefState(rec: SatRec, t: number): { r: Vec3; v: Vec3 } | null {
  const s = temeState(rec, t);
  if (!s) return null;
  const g = gmst(t);
  return { r: eciToEcf(s.r, g), v: eciToEcfVelocity(s.r, s.v, g) };
}

export interface SubPoint {
  lat: number;
  lon: number;
  /** km */
  alt: number;
}

export function subPoint(rTeme: Vec3, t: number): SubPoint {
  const g = eciToGeodetic(rTeme, gmst(t));
  return { lat: g.latitude / DEG, lon: g.longitude / DEG, alt: g.height };
}

/** Bir istasyonun ECEF konumu ve yerel doğu/kuzey/yukarı eksenleri. */
export interface StationFrame {
  p: Vec3;
  east: Vec3;
  north: Vec3;
  up: Vec3;
}

export function stationFrame(s: Pick<Station, 'lat' | 'lon' | 'alt'>): StationFrame {
  const la = s.lat * DEG;
  const lo = s.lon * DEG;
  const [sa, ca, so, co] = [Math.sin(la), Math.cos(la), Math.sin(lo), Math.cos(lo)];
  return {
    p: geodeticToEcf({ latitude: la, longitude: lo, height: s.alt / 1000 }),
    east: { x: -so, y: co, z: 0 },
    north: { x: -sa * co, y: -sa * so, z: ca },
    up: { x: ca * co, y: ca * so, z: sa },
  };
}

export function lookFrom(f: StationFrame, sat: { r: Vec3; v: Vec3 }): Look {
  const d = { x: sat.r.x - f.p.x, y: sat.r.y - f.p.y, z: sat.r.z - f.p.z };
  const range = length(d);
  const az = Math.atan2(dot(d, f.east), dot(d, f.north)) / DEG;
  return {
    az: (az + 360) % 360,
    el: Math.asin(Math.max(-1, Math.min(1, dot(d, f.up) / range))) / DEG,
    range,
    rangeRate: dot(d, sat.v) / range,
  };
}

export function lookAt(rec: SatRec, f: StationFrame, t: number): Look | null {
  const s = ecefState(rec, t);
  return s ? lookFrom(f, s) : null;
}

/** Alınan frekanstaki kayma (Hz). Yaklaşırken pozitif. */
export const dopplerShift = (freqHz: number, rangeRate: number) => (-rangeRate / C_KM_S) * freqHz;

function sunTeme(t: number) {
  const d = new Date(t);
  return sunPos(
    jday(
      d.getUTCFullYear(),
      d.getUTCMonth() + 1,
      d.getUTCDate(),
      d.getUTCHours(),
      d.getUTCMinutes(),
      d.getUTCSeconds() + d.getUTCMilliseconds() / 1000,
    ),
  ).rsun;
}

/** Güneş yönü, ECEF birim vektörü. */
export function sunDirection(t: number): Vec3 {
  const s = eciToEcf(sunTeme(t), gmst(t));
  const n = length(s);
  return { x: s.x / n, y: s.y / n, z: s.z / n };
}

export function sunElevation(f: StationFrame, t: number): number {
  return Math.asin(dot(sunDirection(t), f.up)) / DEG;
}

/** Güneş diskinin yarıdan fazlası görünüyorsa uydu aydınlık sayılır. */
export function isSunlit(rTeme: Vec3, t: number): boolean {
  return shadowFraction(sunTeme(t), rTeme) < 0.5;
}

/** Dakika cinsinden yörünge periyodu. */
export const periodMinutes = (rec: SatRec) => (2 * Math.PI) / rec.no;

/** Yörünge verisinin referans anı (epoch), Unix ms. */
export const epochMs = (rec: SatRec) => (rec.jdsatepoch - 2440587.5) * 86400000;

const DIRS = ['K', 'KKD', 'KD', 'DKD', 'D', 'DGD', 'GD', 'GGD', 'G', 'GGB', 'GB', 'BGB', 'B', 'BKB', 'KB', 'KKB'];
/** Azimutu Türkçe pusula yönüne çevirir. */
export const compass = (az: number) => DIRS[Math.round(az / 22.5) % 16]!;
