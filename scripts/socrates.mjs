// Yakın geçiş testinin referansını yeniler: CelesTrak SOCRATES listesinden, bizdeki
// yörünge verisiyle aynı epoch'a sahip çiftlerin küçük bir örneği.
//   node scripts/socrates.mjs [indirilmiş csv]
// Önce uygulama CelesTrak verisini indirmiş olmalı (.cache/celestrak).
import { readFile, writeFile } from 'node:fs/promises';

const URL_CSV = 'https://celestrak.org/SOCRATES/sort-minRange.csv';
const file = process.argv[2];
let csv;
if (file) csv = await readFile(file, 'utf8');
else {
  const res = await fetch(URL_CSV, { signal: AbortSignal.timeout(300_000) });
  if (!res.ok) throw new Error(`SOCRATES: ${res.status}`);
  csv = await res.text();
}

const omms = new Map();
for (const g of ['stations', 'resource', 'weather', 'visual', 'bright', 'oneweb', 'starlink'])
  for (const o of JSON.parse(await readFile(new URL(`../.cache/celestrak/${g}.json`, import.meta.url), 'utf8'))) if (!omms.has(Number(o.NORAD_CAT_ID))) omms.set(Number(o.NORAD_CAT_ID), o);

const same = [];
for (const line of csv.trim().split('\n').slice(1)) {
  const [a, , da, b, , db, tca, km, speed] = line.split(',');
  const t = Date.parse(`${tca.replace(' ', 'T')}Z`);
  // DSE: epoch'tan yaklaşma anına kadar geçen gün
  const fits = (id, dse) => omms.has(Number(id)) && Math.abs(Date.parse(`${omms.get(Number(id)).EPOCH}Z`) + dse * 86400_000 - t) < 60_000;
  if (fits(a, da) && fits(b, db)) same.push([Number(a), Number(b), t, Number(km), Number(speed)]);
}
const rows = same.filter((_, i) => i % Math.ceil(same.length / 120) === 0);
if (rows.length < 50) throw new Error(`Aynı epoch'lu yalnızca ${rows.length} çift var; uygulamanın verisini tazeleyip yeniden deneyin`);
const used = [...new Set(rows.flatMap((r) => [r[0], r[1]]))].map((id) => {
  const { OBJECT_NAME, NORAD_CAT_ID, EPOCH, MEAN_MOTION, ECCENTRICITY, INCLINATION, RA_OF_ASC_NODE, ARG_OF_PERICENTER, MEAN_ANOMALY, BSTAR, MEAN_MOTION_DOT, MEAN_MOTION_DDOT } = omms.get(id);
  return { OBJECT_NAME, NORAD_CAT_ID, EPOCH, MEAN_MOTION, ECCENTRICITY, INCLINATION, RA_OF_ASC_NODE, ARG_OF_PERICENTER, MEAN_ANOMALY, BSTAR, MEAN_MOTION_DOT, MEAN_MOTION_DDOT };
});
const out = new URL('../tests/approaches.json', import.meta.url);
await writeFile(out, `{"omms":[\n${used.map((o) => JSON.stringify(o)).join(',\n')}\n],"rows":[\n${rows.map((r) => JSON.stringify(r)).join(',\n')}\n]}\n`);
console.log(`${same.length} uygun çiftten ${rows.length} satır, ${used.length} uydu`);
