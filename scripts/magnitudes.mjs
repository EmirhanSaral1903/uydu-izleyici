// Uyduların standart parlaklığını Mike McCants'ın listesinden alır ve
// server/magnitudes.json dosyasına yazar. Liste yılda birkaç kez değişir;
// kişisel bir siteyi yormamak için derleme sırasında değil elle çalıştırılır.
//   node scripts/magnitudes.mjs
import { writeFile } from 'node:fs/promises';
import { inflateRawSync } from 'node:zlib';

const URL_ = 'https://www.mmccants.org/programs/qsmag.zip';
/** Daha sönükler hiçbir yörüngede çıplak gözle görülecek kadar parlamaz. */
const FAINTEST = 7;
/**
 * McCants listesinde değeri olmayan parlak uydular. Heavens-Above'ın %50 aydınlık
 * değerinden 0,7 çıkarılarak tam aydınlığa çevrildi (iki kaynağın ortak uydularında fark bu).
 */
const EXTRA = { 48274: -0.7, 59588: 1.3, 43649: 2.5, 39679: 2.7, 39766: 3, 61045: 3.8, 61046: 3.8, 61047: 3.8, 61048: 3.8, 61049: 3.8 };

const res = await fetch(URL_);
if (!res.ok) throw new Error(`${URL_}: ${res.status}`);
const zip = Buffer.from(await res.arrayBuffer());
// Tek dosyalı arşiv: boyut, sondaki dizin kaydından okunur
const dir = zip.lastIndexOf(Buffer.from('PK\x01\x02', 'latin1'));
const size = zip.readUInt32LE(dir + 20);
const at = zip.readUInt32LE(dir + 42);
const data = at + 30 + zip.readUInt16LE(at + 26) + zip.readUInt16LE(at + 28);
const text = inflateRawSync(zip.subarray(data, data + size)).toString('latin1');

const out = { ...EXTRA };
for (const line of text.split('\n').slice(1)) {
  const id = Number(line.slice(0, 5));
  const field = line.slice(33, 37).trim();
  // 6. sütundaki "d": yörüngeden düşmüş
  if (!id || !field || line[6] === 'd' || !(Number(field) <= FAINTEST)) continue;
  out[id] = Number(field);
}
if (Object.keys(out).length < 1500) throw new Error('Liste beklenenden kısa; biçimi değişmiş olabilir');
await writeFile(new URL('../server/magnitudes.json', import.meta.url), JSON.stringify(out) + '\n');
console.log(`${Object.keys(out).length} uydu yazıldı`);
