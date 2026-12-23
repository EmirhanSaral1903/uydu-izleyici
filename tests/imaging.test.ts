import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { crossing, cumulativeCoverage, findOpportunities, offset, SENSORS, swathEdges, type Opportunity } from '../src/core/imaging';
import { ecefState, makeSatrec, stationFrame, type Omm } from '../src/core/orbit';

interface Scenes {
  start: number;
  end: number;
  omms: Omm[];
  points: { name: string; lat: number; lon: number; scenes: { id: string; norad: number; t: number }[] }[];
}
const real: Scenes = JSON.parse(readFileSync(new URL('./scenes.json', import.meta.url), 'utf8'));
const recs = new Map(real.omms.map((o) => [Number(o.NORAD_CAT_ID), makeSatrec(o)]));
const sensors = SENSORS.filter((s) => recs.has(s.norad));
// Sahne zamanı sahnenin ortasıdır; nokta sahnenin kenarında olabilir (Landsat ±15 s)
const TOL = 20_000;

/**
 * Karaların üstünde her geçişte çeken uydular: Sentinel-2B, 2C ve Landsat 9.
 * Dışarıda kalanlar: Sentinel-1 (çekim programına bağlı), Sentinel-2A (bu
 * dönemde eşlerinin üçte biri kadar sahne), Landsat 8 (10 Aralık 2026'dan
 * sonra katalogda dünya genelinde hiç sahnesi yok).
 */
const ALWAYS_ON = new Set([42063, 60989, 49260]);

describe('gerçek çekimler', () => {
  for (const p of real.points) {
    const plan = sensors.flatMap((s) => findOpportunities(s, recs.get(s.norad)!, { ...p, sizeKm: 0 }, real.start, real.end));
    it(`${p.name}: çekilmiş her sahne planda var`, () => {
      expect(p.scenes.length).toBeGreaterThan(5);
      const missing = p.scenes.filter((x) => !plan.some((o) => o.norad === x.norad && Math.abs(o.t - x.t) < TOL));
      expect(missing.map((x) => x.id)).toEqual([]);
    });
    it(`${p.name}: planlanan her geçişte gerçekten çekim yapılmış`, () => {
      const extra = plan.filter((o) => ALWAYS_ON.has(o.norad) && !p.scenes.some((x) => x.norad === o.norad && Math.abs(o.t - x.t) < TOL));
      expect(extra.map((o) => `${o.norad} ${new Date(o.t).toISOString()} ${o.look.toFixed(2)}`)).toEqual([]);
    });
  }
});

describe('geometri', () => {
  const s2 = sensors.find((s) => s.mission === 'Sentinel-2')!;
  const s1 = sensors.find((s) => s.mission === 'Sentinel-1')!;
  const ist = real.points[0]!;
  const plan = (s: typeof s2, sizeKm: number) => findOpportunities(s, recs.get(s.norad)!, { ...ist, sizeKm }, real.start, real.end);

  it('şerit genişlikleri yayımlanan değerlere uyar', () => {
    for (const [s, km] of [[s2, 290], [s1, 250], [sensors.find((x) => x.mission === 'Landsat')!, 185]] as const) {
      const o = plan(s, 0)[0]!;
      const [a, b] = swathEdges(s, recs.get(s.norad)!, o, 1, 2)[1]!;
      expect(Math.abs(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) - km)).toBeLessThan(km * 0.04);
    }
  });

  it('çizilen şeridin kenarı hesaplanan sınırla aynı yerdedir', () => {
    const rec = recs.get(s2.norad)!;
    const o = plan(s2, 0)[0]!;
    const [a] = swathEdges(s2, rec, o, 1, 2)[1]!;
    const p = Math.hypot(a.x, a.y);
    const lat = (Math.atan2(a.z * 6378.137 ** 2, p * 6356.7523142 ** 2) * 180) / Math.PI;
    const c = crossing(rec, stationFrame({ lat, lon: (Math.atan2(a.y, a.x) * 180) / Math.PI, alt: 0 }), o.t)!;
    expect(c.look).toBeCloseTo(-10.3, 2);
  });

  it('sağ taraf uçuş yönünün sağıdır', () => {
    const rec = recs.get(s2.norad)!;
    const o = plan(s2, 0)[0]!; // gündüz geçişi: güneye iner, sağı batıdır
    expect(o.ascending).toBe(false);
    const s = ecefState(rec, o.t)!;
    const lon = (Math.atan2(s.r.y, s.r.x) * 180) / Math.PI;
    expect(Math.sign(o.look)).toBe(Math.sign(lon - ist.lon));
  });

  it('büyük alan kısmen kapsanır ve toplam kapsama azalmaz', () => {
    const list = plan(s2, 300);
    expect(list.some((o) => o.coverage > 0 && o.coverage < 1)).toBe(true);
    const cum = cumulativeCoverage(list);
    cum.forEach((c, i) => expect(c).toBeGreaterThanOrEqual(Math.max(list[i]!.coverage, cum[i - 1] ?? 0)));
  });

  it('yönlenebilir uydu hedefi hep görür ama geniş alanı tek geçişte bitiremez', () => {
    const agile = { ...SENSORS.find((s) => s.geometry.type === 'agile')!, norad: s2.norad };
    const small: Opportunity[] = findOpportunities(agile, recs.get(s2.norad)!, { ...ist, sizeKm: 0 }, real.start, real.end);
    const big = findOpportunities(agile, recs.get(s2.norad)!, { ...ist, sizeKm: 100 }, real.start, real.end);
    expect(small.length).toBe(big.length);
    expect(small.length).toBeGreaterThan(plan(s2, 0).length);
    for (const o of big) expect(o.coverage).toBeLessThan(0.4);
  });

  it('kilometre ötelemesi doğru', () => {
    const [a, b] = [stationFrame({ ...ist, alt: 0 }).p, stationFrame({ ...offset(ist, 30, 40), alt: 0 }).p];
    expect(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)).toBeCloseTo(50, 0);
  });
});
