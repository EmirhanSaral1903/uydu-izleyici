// Statik yayın için CelesTrak verisini dosyaya yazar.
//   node scripts/fetch-data.mjs <çıktı klasörü> [önceki yayının adresi]
// CelesTrak bir grubu vermezse önceki yayındaki kopya, kendi tarihiyle kullanılır.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCelestrak, GROUPS } from '../server/celestrak.mjs';
import { pack } from '../server/pack.mjs';

const [out, previous] = process.argv.slice(2);
if (!out) throw new Error('Kullanım: node scripts/fetch-data.mjs <çıktı klasörü> [önceki yayının adresi]');

const cacheDir = join(fileURLToPath(new URL('..', import.meta.url)), '.cache', 'celestrak');
const api = createCelestrak({ cacheDir });

async function fromPrevious(path) {
  if (!previous) return null;
  try {
    const res = await fetch(new URL(`data/${path}`, previous), { signal: AbortSignal.timeout(30_000) });
    return res.ok ? await res.text() : null;
  } catch {
    return null;
  }
}

await mkdir(out, { recursive: true });
const oldTimes = JSON.parse((await fromPrevious('times.json')) ?? '{}');
const times = {};
const missing = [];
// Sırayla: CelesTrak'a eşzamanlı yük bindirme
for (const g of GROUPS) {
  let body;
  try {
    const r = await api.get(g);
    body = r.body;
    times[g] = new Date(r.time).toISOString();
  } catch (err) {
    console.warn(`${g}: ${err.message}${err.cause ? ` (${err.cause.code ?? err.cause.message})` : ''}`);
    body = await fromPrevious(`${g}.json`);
    if (!body || !oldTimes[g]) {
      missing.push(g);
      continue;
    }
    times[g] = oldTimes[g];
  }
  // Önceki yayından gelen dosya zaten paketli olabilir
  let data = JSON.parse(body);
  if (Array.isArray(data) && data[0]?.EPOCH) data = pack(data);
  await writeFile(join(out, `${g}.json`), JSON.stringify(data));
  console.log(`${g}: ${data.n ?? data.length} uydu, ${times[g]}`);
}
await writeFile(join(out, 'times.json'), JSON.stringify(times));
// Yeni eklenen bir grubun önceki kopyası yoktur; o eksik kalsa da site yayımlanır ve
// arayüz grubu "alınamadı" diye gösterir. Hiç veri yoksa önceki yayın yerinde kalsın.
if (missing.length) console.warn(`::warning::Veri alınamadı: ${missing.join(', ')}`);
if (missing.length === GROUPS.length) throw new Error('Hiçbir grup alınamadı');
