// GNSS testinin referansı: İstanbul'daki ISTA (İTÜ, IGS ağı) alıcısının bir gün
// boyunca gerçekten izlediği uydular. Kayıt bellekte okunur, yalnızca 5 dakikada
// bir izlenen uydu listesi tests/gnss-obs.json dosyasına yazılır.
//   node scripts/gnss-obs.mjs 2026-12-21
import { writeFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { fetchNav, matchStatus } from '../server/gnss.mjs';

const day = Date.parse(`${process.argv[2]}T00:00:00Z`);
if (!day) throw new Error('Kullanım: node scripts/gnss-obs.mjs YYYY-AA-GG');
const y = new Date(day).getUTCFullYear();
const doy = String((day - Date.UTC(y, 0, 1)) / 86400_000 + 1).padStart(3, '0');

const get = async (url) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(45_000) });
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r;
};
const [obs, nav, omms] = await Promise.all([
  get(`https://igs.bkg.bund.de/root_ftp/IGS/obs/${y}/${doy}/ISTA00TUR_R_${y}${doy}0000_01D_30S_MO.crx.gz`)
    .then(async (r) => gunzipSync(Buffer.from(await r.arrayBuffer())).toString('latin1').split('\n')),
  fetchNav(day + 43200_000),
  get('https://celestrak.org/NORAD/elements/gp.php?GROUP=gnss&FORMAT=json').then((r) => r.json()),
]);

const xyz = obs.find((l) => l.includes('APPROX POSITION XYZ')).slice(0, 42).trim().split(/\s+/).map(Number);
const types = {};
for (const l of obs) {
  if (l.includes('END OF HEADER')) break;
  const m = /^([A-Z]) +(\d+) .*SYS \/ # \/ OBS TYPES/.exec(l);
  if (m) types[m[1]] = +m[2];
}
// Sıkıştırılmış RINEX 3 (Hatanaka): dönem satırı '>' ile başlarsa tam, yoksa bir
// öncekiyle farkıdır (boşluk: aynı, '&': boşluk oldu). Gözlem satırları atlanır.
const epochs = [];
let line = '';
for (let i = obs.findIndex((l) => l.includes('END OF HEADER')) + 1; i < obs.length; ) {
  const l = obs[i];
  if (!l && i >= obs.length - 1) break;
  if (l[0] === '>') line = l;
  else {
    const out = [...line.padEnd(l.length)];
    [...l].forEach((c, k) => c !== ' ' && (out[k] = c === '&' ? ' ' : c));
    line = out.join('');
  }
  const [, Y, M, D, h, m, s] = line.split(/\s+/).map(Number);
  const n = Number(line.slice(32, 35));
  if (!(n > 0) || !(Y > 2000)) throw new Error(`Dönem satırı okunamadı (${i}): ${line.slice(0, 60)}`);
  const t = Date.UTC(Y, M - 1, D, h, m, s) - 18_000; // GPS zamanından UTC'ye
  if (m % 5 === 0 && s === 0) epochs.push({ t, sats: (line.slice(41, 41 + 3 * n).match(/[A-Z]\d\d/g) ?? []).filter((x) => 'GREC'.includes(x[0])) });
  i += 2 + n;
}
const status = matchStatus(nav, omms, day + 43200_000);
const ids = new Set(status.map((s) => s.norad));
await writeFile(new URL('../tests/gnss-obs.json', import.meta.url), JSON.stringify({ station: 'ISTA', xyz, types, status, omms: omms.filter((o) => ids.has(Number(o.NORAD_CAT_ID))), epochs }));
console.log(epochs.length, 'dönem,', status.length, 'uydu, ilk dönem:', epochs[0].sats.join(' '));
