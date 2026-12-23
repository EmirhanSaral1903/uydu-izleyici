// Görüntüleme planı testinin referansı: gerçekten çekilmiş sahneler.
// Element 84 Earth Search kataloğundan, noktayı içeren sahneleri ve o günkü
// yörünge verisini tests/scenes.json dosyasına yazar.
//   node scripts/scenes.mjs
import { writeFile } from 'node:fs/promises';

const POINTS = [
  { name: 'İstanbul', lat: 41.0082, lon: 28.9784 },
  { name: 'Erzurum', lat: 39.9043, lon: 41.2679 },
  { name: 'Sidney', lat: -33.8688, lon: 151.2093 },
  { name: 'Nairobi', lat: -1.2864, lon: 36.8172 },
];
const SATS = { 'sentinel-1c': 62261, 'sentinel-1d': 66315, 'sentinel-2a': 40697, 'sentinel-2b': 42063, 'sentinel-2c': 60989, 'landsat-8': 39084, 'landsat-9': 49260 };
const DAY = 86400_000;
// Son gün katalogda eksik olabilir
const end = Math.floor(Date.now() / DAY) * DAY - DAY;
const start = end - 13 * DAY;

const json = async (url, init) => {
  const r = await fetch(url, init);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.json();
};

const omms = [];
for (const id of Object.values(SATS)) omms.push(...(await json(`https://celestrak.org/NORAD/elements/gp.php?CATNR=${id}&FORMAT=json`)));

const points = await Promise.all(
  POINTS.map(async (p) => {
    const { features } = await json('https://earth-search.aws.element84.com/v1/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        collections: ['sentinel-1-grd', 'sentinel-2-l1c', 'landsat-c2-l2'],
        intersects: { type: 'Point', coordinates: [p.lon, p.lat] },
        datetime: `${new Date(start).toISOString()}/${new Date(end).toISOString()}`,
        limit: 200,
      }),
    });
    const scenes = features
      .filter((f) => SATS[f.properties.platform] && !/^S1._(EW|S\d|WV)/.test(f.id))
      .map((f) => ({ id: f.id, norad: SATS[f.properties.platform], t: Date.parse(f.properties.datetime) }));
    return { ...p, scenes };
  }),
);
await writeFile(new URL('../tests/scenes.json', import.meta.url), JSON.stringify({ start, end, omms, points }));
for (const p of points) console.log(p.name, p.scenes.length, 'sahne');
