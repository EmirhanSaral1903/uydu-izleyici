// GNSS uydularının sinyal kodu (G22, E11…) ve sağlık durumu.
//
// CelesTrak hangi uydunun hangi kodla yayın yaptığını ve hizmette olup olmadığını
// tam olarak vermez. Kaynak, IGS'nin birleşik yayın efemerisidir (BKG sunucusu).
// Her kodun yayınladığı konum hesaplanır ve yörünge verisindeki en yakın uyduyla
// eşleştirilir; böylece elle tutulan bir tabloya gerek kalmaz.
import { gunzipSync } from 'node:zlib';
import { eciToEcf, gstime, json2satrec, propagate } from 'satellite.js';

const BASE = 'https://igs.bkg.bund.de/root_ftp/IGS/BRDC';
const DAY = 86400_000;
const GPS_EPOCH = Date.UTC(1980, 0, 6);
const LEAP = 18_000; // GPS - UTC, 2017'den beri
/**
 * Eşleşme sayılacak en büyük uzaklık. Normalde fark birkaç km'dir; manevra yapmış ya da
 * CelesTrak grubunda bulunmayan bir uydunun yerini yuvadaki en yakın uydu yaklaşık tutar
 * (2000 km, yerden bakınca 5°'den az). Komşu yuvalar 15.000 km'den uzaktadır.
 */
const MAX_KM = 2000;
const SYSTEM = { G: /^GPS /, R: /^COSMOS /, E: /GALILEO/, C: /^BEIDOU/ };

export function brdcUrl(t) {
  const d = new Date(t);
  const y = d.getUTCFullYear();
  const doy = String(Math.floor((t - Date.UTC(y, 0, 1)) / DAY) + 1).padStart(3, '0');
  return `${BASE}/${y}/${doy}/BRDC00WRD_R_${y}${doy}0000_01D_MN.rnx.gz`;
}

/** RINEX 3 seyrüsefer dosyasından her uydunun, `at` anına en yakın kaydı. */
export function parseNav(text, at) {
  const lines = text.split('\n');
  const best = new Map();
  for (let i = 0; i < lines.length; i++) {
    const m = /^([GREC]\d\d) (\d{4}) (\d\d) (\d\d) (\d\d) (\d\d) (\d\d)/.exec(lines[i]);
    if (!m) continue;
    const sys = m[1][0];
    const own = Date.UTC(+m[2], +m[3] - 1, +m[4], +m[5], +m[6], +m[7]);
    // Uydu saatinden UTC'ye: GPS ve Galileo +18 s, BeiDou +4 s, GLONASS zaten UTC
    const toc = own - (sys === 'R' ? 0 : sys === 'C' ? LEAP - 14_000 : LEAP);
    const old = best.get(m[1]);
    if (old && Math.abs(old.toc - at) <= Math.abs(toc - at)) continue;
    const v = [];
    for (let k = 1; k <= (sys === 'R' ? 3 : 7); k++) {
      for (let n = 0; n < 4; n++) v.push(Number((lines[i + k] ?? '').slice(4 + 19 * n, 23 + 19 * n).replace('D', 'E')));
    }
    best.set(m[1], { id: m[1], toc, v });
  }
  return [...best.values()];
}

/** Yayın kaydının kendi referans anındaki ECEF konumu, km. */
export function broadcastPosition(rec) {
  const { id, v } = rec;
  if (id[0] === 'R') return { t: rec.toc, healthy: v[3] === 0, p: { x: v[0], y: v[4], z: v[8] } };
  const [, crs, dn, m0, cuc, e, cus, sqrtA, toe, cic, om0, cis, i0, crc, w, omDot, iDot] = v;
  const mu = id[0] === 'G' ? 3.986005e14 : 3.986004418e14;
  const we = id[0] === 'C' ? 7.292115e-5 : 7.2921151467e-5;
  // toe anında hesap: tk = toc - toe (genellikle 0)
  const week = 604800;
  const own = (rec.toc + (id[0] === 'C' ? LEAP - 14_000 : LEAP) - GPS_EPOCH) / 1000;
  let tk = (own % week) - toe;
  if (tk > week / 2) tk -= week;
  if (tk < -week / 2) tk += week;
  const a = sqrtA ** 2;
  const M = m0 + (Math.sqrt(mu / a ** 3) + dn) * tk;
  let E = M;
  for (let k = 0; k < 12; k++) E = M + e * Math.sin(E);
  const nu = Math.atan2(Math.sqrt(1 - e * e) * Math.sin(E), Math.cos(E) - e);
  const ph = nu + w;
  const [s2, c2] = [Math.sin(2 * ph), Math.cos(2 * ph)];
  const u = ph + cus * s2 + cuc * c2;
  const r = a * (1 - e * Math.cos(E)) + crs * s2 + crc * c2;
  const inc = i0 + iDot * tk + cis * s2 + cic * c2;
  const [xo, yo] = [r * Math.cos(u), r * Math.sin(u)];
  const geo = id[0] === 'C' && (+id.slice(1) <= 5 || +id.slice(1) >= 59);
  const om = om0 + (geo ? omDot : omDot - we) * tk - we * toe;
  let p = {
    x: xo * Math.cos(om) - yo * Math.cos(inc) * Math.sin(om),
    y: xo * Math.sin(om) + yo * Math.cos(inc) * Math.cos(om),
    z: yo * Math.sin(inc),
  };
  if (geo) {
    // BeiDou yer sabit uyduları 5° eğik bir çerçevede yayımlanır (BDS-SIS-ICD)
    const [cf, sf] = [Math.cos((-5 * Math.PI) / 180), Math.sin((-5 * Math.PI) / 180)];
    const [cz, sz] = [Math.cos(we * tk), Math.sin(we * tk)];
    const q = { x: p.x, y: cf * p.y + sf * p.z, z: -sf * p.y + cf * p.z };
    p = { x: cz * q.x + sz * q.y, y: -sz * q.x + cz * q.y, z: q.z };
  }
  return { t: rec.toc, healthy: v[21] === 0, p: { x: p.x / 1000, y: p.y / 1000, z: p.z / 1000 } };
}

/** Yayın konumlarını yörünge verisiyle eşleştirir. */
export function matchStatus(navText, omms, at) {
  const recs = omms.map((o) => ({ norad: Number(o.NORAD_CAT_ID), name: String(o.OBJECT_NAME), rec: json2satrec(o) }));
  const pairs = [];
  for (const nav of parseNav(navText, at)) {
    if (nav.id[0] === 'R' && +nav.id.slice(1) > 24) continue; // deneme yayını
    const b = broadcastPosition(nav);
    if (!Number.isFinite(b.p.x)) continue;
    const when = new Date(b.t);
    const g = gstime(when);
    for (const r of recs) {
      if (!SYSTEM[nav.id[0]].test(r.name)) continue;
      const pv = propagate(r.rec, when);
      if (!pv?.position) continue;
      const q = eciToEcf(pv.position, g);
      const km = Math.hypot(q.x - b.p.x, q.y - b.p.y, q.z - b.p.z);
      if (km <= MAX_KM) pairs.push({ id: nav.id, norad: r.norad, healthy: b.healthy, km: Math.round(km * 10) / 10 });
    }
  }
  // En yakın çiftten başla; her kod ve her uydu bir kez kullanılır
  pairs.sort((a, b) => a.km - b.km);
  const out = [];
  const used = new Set();
  for (const p of pairs) {
    if (used.has(p.id) || used.has(p.norad)) continue;
    used.add(p.id).add(p.norad);
    out.push(p);
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

export async function fetchNav(t, fetchImpl = fetch) {
  const res = await fetchImpl(brdcUrl(t), { signal: AbortSignal.timeout(45_000) });
  if (!res.ok) throw new Error(`BKG ${res.status}`);
  return gunzipSync(Buffer.from(await res.arrayBuffer())).toString('latin1');
}

/** Bugünün dosyası günün ilk saatlerinde eksik olabilir; o zaman dünle tamamlanır. */
export async function fetchGnssStatus(omms, { now = Date.now(), fetchImpl = fetch } = {}) {
  const days = await Promise.allSettled([fetchNav(now, fetchImpl), fetchNav(now - DAY, fetchImpl)]);
  const found = new Map();
  for (const d of days) {
    if (d.status !== 'fulfilled') continue;
    for (const s of matchStatus(d.value, omms, now)) if (!found.has(s.id)) found.set(s.id, s);
  }
  if (found.size < 40) throw new Error(days.find((d) => d.status === 'rejected')?.reason?.message ?? 'Yayın efemerisi eksik');
  return [...found.values()].sort((a, b) => a.id.localeCompare(b.id));
}
