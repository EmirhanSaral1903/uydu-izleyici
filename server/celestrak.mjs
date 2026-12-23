// CelesTrak verisini disk önbelleğiyle sunar. Hem Vite geliştirme sunucusu hem
// de üretim sunucusu (server/index.mjs) bu dosyayı kullanır.
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import { fetchGnssStatus } from './gnss.mjs';

const zip = promisify(gzip);

// Serbest metin değil izin listesi: sunucu CelesTrak'a açık bir vekil olmasın.
const QUERIES = {
  stations: ['GROUP=stations'],
  visual: ['GROUP=visual'],
  resource: ['GROUP=resource'],
  // CelesTrak'ın yer gözlem grubunda bulunmayan görüntüleme uyduları: Sentinel-1C/1D ve İMECE
  imaging: ['NAME=SENTINEL-1', 'CATNR=56178'],
  weather: ['GROUP=weather'],
  gnss: ['GROUP=gnss'],
  geo: ['GROUP=geo'],
  starlink: ['GROUP=starlink'],
  oneweb: ['GROUP=oneweb'],
};
// CelesTrak'tan değil IGS yayın efemerisinden türetilir: sinyal kodu ve sağlık
const STATUS = 'gnss-status';
export const GROUPS = [...Object.keys(QUERIES), STATUS];

// CelesTrak veriyi yaklaşık 2 saatte bir yeniler ve daha sık indirenleri engeller.
const MAX_AGE = 2 * 3600_000;
const RETRY_AFTER_FAILURE = 15 * 60_000;

export function createCelestrak({ cacheDir, fetchImpl = fetch, now = Date.now }) {
  const inflight = new Map();
  const failedAt = new Map();

  async function cached(group) {
    try {
      const file = join(cacheDir, `${group}.json`);
      const [body, info] = await Promise.all([readFile(file, 'utf8'), stat(file)]);
      return { body, time: info.mtimeMs };
    } catch {
      return null;
    }
  }

  async function query(q) {
    const res = await fetchImpl(`https://celestrak.org/NORAD/elements/gp.php?${q}&FORMAT=json`, {
      signal: AbortSignal.timeout(60_000),
    });
    const body = await res.text();
    if (!res.ok) throw new Error(`CelesTrak ${res.status}: ${body.slice(0, 120)}`);
    // CelesTrak bazı hataları 200 koduyla düz metin olarak döndürür.
    const data = JSON.parse(body);
    if (!Array.isArray(data) || !data.length) throw new Error('CelesTrak boş veri döndürdü');
    return body;
  }

  async function download(group) {
    let body;
    if (group === STATUS) {
      const omms = JSON.parse((await get('gnss')).body);
      body = JSON.stringify(await fetchGnssStatus(omms, { now: now(), fetchImpl }));
    } else {
      const parts = [];
      for (const q of QUERIES[group]) parts.push(await query(q));
      body = parts.length === 1 ? parts[0] : JSON.stringify(parts.flatMap((p) => JSON.parse(p)));
    }
    await mkdir(cacheDir, { recursive: true });
    const file = join(cacheDir, `${group}.json`);
    await writeFile(`${file}.tmp`, body);
    await rename(`${file}.tmp`, file);
    return { body, time: now() };
  }

  async function get(group) {
    const hit = await cached(group);
    if (hit && now() - hit.time < MAX_AGE) return { ...hit, stale: false };
    if (now() - (failedAt.get(group) ?? -Infinity) < RETRY_AFTER_FAILURE) {
      if (hit) return { ...hit, stale: true };
      throw new Error('CelesTrak az önce yanıt vermedi, birazdan yeniden denenecek');
    }
    if (!inflight.has(group)) {
      inflight.set(group, download(group).finally(() => inflight.delete(group)));
    }
    try {
      return { ...(await inflight.get(group)), stale: false };
    } catch (err) {
      failedAt.set(group, now());
      if (hit) return { ...hit, stale: true };
      throw err;
    }
  }

  /** /api/gp/<grup> isteğini yanıtlar; başka bir yol ise false döner. */
  async function handle(req, res) {
    const m = /^\/api\/gp\/([a-z-]+)$/.exec((req.url ?? '').split('?')[0]);
    if (!m) return false;
    const send = (code, body, headers = {}) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache', ...headers });
      res.end(body);
    };
    if (!GROUPS.includes(m[1])) {
      send(404, JSON.stringify({ error: 'Bilinmeyen grup' }));
      return true;
    }
    try {
      const { body, time, stale } = await get(m[1]);
      const headers = { 'X-Data-Time': new Date(time).toISOString(), 'X-Data-Stale': stale ? '1' : '0' };
      if (/\bgzip\b/.test(req.headers['accept-encoding'] ?? '')) {
        send(200, await zip(body, { level: 5 }), { ...headers, 'Content-Encoding': 'gzip' });
      } else send(200, body, headers);
    } catch (err) {
      send(502, JSON.stringify({ error: String(err?.message ?? err) }));
    }
    return true;
  }

  return { get, handle };
}
