import { describe, expect, it } from 'vitest';
import { pack } from '../server/pack.mjs';
import { closeApproaches } from '../src/core/close';
import { epochMs, makeSatrec, temeState, type Omm, type SatRec } from '../src/core/orbit';
import { unpack } from '../src/core/pack';
import { apparentEl, refraction, trueEl } from '../src/core/refraction';
import ref from './approaches.json';

const HOUR = 3600_000;
const omms = ref.omms as unknown as Omm[];
const recs = new Map(omms.map((o) => [Number(o.NORAD_CAT_ID), makeSatrec(o)]));
const rows = ref.rows as [number, number, number, number, number][];

describe('yakın geçiş', () => {
  it('CelesTrak SOCRATES listesindeki yaklaşmaları bulur', () => {
    expect(rows.length).toBeGreaterThan(50);
    for (const [a, b, t, km, speed] of rows) {
      const hit = closeApproaches(recs.get(a)!, recs.get(b)!, t - 6 * HOUR, t + 6 * HOUR, km + 0.5).find((x) => Math.abs(x.t - t) < 1000);
      expect(hit, `${a} / ${b}`).toBeDefined();
      expect(Math.abs(hit!.km - km)).toBeLessThan(0.02);
      expect(Math.abs(hit!.t - t)).toBeLessThan(50);
      expect(Math.abs(hit!.speed - speed)).toBeLessThan(0.005);
    }
  });

  it('atlayarak arama, saniye saniye taramayla aynı dönemleri verir', () => {
    const dist = (x: SatRec, y: SatRec, t: number) => {
      const [p, q] = [temeState(x, t)!.r, temeState(y, t)!.r];
      return Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z);
    };
    for (const [a, b, t] of rows.filter((_, i) => i % 12 === 0)) {
      const [x, y] = [recs.get(a)!, recs.get(b)!];
      const [start, end] = [t - 3 * HOUR, t + 3 * HOUR];
      const mins: number[] = [];
      let [d0, d1] = [dist(x, y, start), dist(x, y, start + 1000)];
      for (let u = start + 2000; u <= end; u += 1000) {
        const d2 = dist(x, y, u);
        if (d1 < d0 && d1 <= d2 && d1 < 49) mins.push(u - 1000);
        [d0, d1] = [d1, d2];
      }
      const found = closeApproaches(x, y, start, end, 50);
      for (const m of mins) expect(found.some((f) => Math.abs(f.t - m) < 60_000), `${a} / ${b}`).toBe(true);
      for (const f of found) expect(f.km).toBeLessThanOrEqual(dist(x, y, f.t + 500));
    }
  });

  it('hep yan yana uçanı yaklaşma saymaz', () => {
    const o = omms[0]!;
    const t = epochMs(makeSatrec(o));
    expect(closeApproaches(makeSatrec(o), makeSatrec({ ...o, MEAN_ANOMALY: Number(o.MEAN_ANOMALY) + 0.01 }), t, t + 6 * HOUR, 10)).toEqual([]);
  });
});

describe('atmosferik kırılma', () => {
  // skyfield.earthlib.refract(el, 10 °C, 1010 mbar) − el
  const skyfield = [[-0.5, 0.5612], [-0.3, 0.5278], [0, 0.4819], [0.5, 0.4163], [1, 0.3624], [2, 0.2823], [5, 0.1605], [10, 0.0891], [20, 0.0449], [30, 0.0286], [45, 0.0166], [60, 0.0096], [89, 0.0003]];
  it('Skyfield ile aynı', () => {
    for (const [el, r] of skyfield) expect(Math.abs(refraction(el!) - r!)).toBeLessThan(0.002);
  });
  it('görünen yükselim artar ve geri çevrilir', () => {
    for (let el = -8; el < 90; el += 0.05) expect(apparentEl(el + 0.05)).toBeGreaterThan(apparentEl(el));
    for (const el of [0, 5, 10, 20, 30]) expect(Math.abs(apparentEl(trueEl(el)) - el)).toBeLessThan(1e-6);
  });
});

it('paketlenen yörünge listesi aynı konumu verir', () => {
  const extra = omms.map((o, i) => (i ? o : { ...o, STD_MAG: 4.2 }));
  const back = new Map(unpack(JSON.parse(JSON.stringify(pack(extra)))).map((o) => [Number(o.NORAD_CAT_ID), o]));
  expect(back.size).toBe(omms.length);
  expect((back.get(Number(omms[0]!.NORAD_CAT_ID)) as unknown as { STD_MAG: number }).STD_MAG).toBe(4.2);
  expect('STD_MAG' in back.get(Number(omms[1]!.NORAD_CAT_ID))!).toBe(false);
  for (const o of omms) {
    const a = recs.get(Number(o.NORAD_CAT_ID))!;
    const t = epochMs(a) + 24 * HOUR;
    const [p, q] = [temeState(a, t)!.r, temeState(makeSatrec(back.get(Number(o.NORAD_CAT_ID))!), t)!.r];
    expect(Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z)).toBeLessThan(0.01);
  }
});
