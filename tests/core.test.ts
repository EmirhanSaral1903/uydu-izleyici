import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { elevationFrom, footprint, onEllipsoid } from '../src/core/footprint';
import {
  DEG,
  dopplerShift,
  ecefState,
  lookAt,
  makeSatrec,
  stationFrame,
  subPoint,
  sunDirection,
  temeState,
  type Omm,
  type Station,
} from '../src/core/orbit';
import { findPasses } from '../src/core/passes';
import { parseTle } from '../src/core/tle';

interface Ref {
  stations: Station[];
  satellites: {
    omm: Omm;
    start: number;
    hours: number;
    stations: Record<string, { looks: number[][]; events: [number, number][] }>;
  }[];
}
const ref: Ref = JSON.parse(readFileSync(new URL('./reference.json', import.meta.url), 'utf8'));
const angle = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

describe('Skyfield karşılaştırması', () => {
  for (const s of ref.satellites) {
    const rec = makeSatrec(s.omm);
    for (const st of ref.stations) {
      const r = s.stations[st.id]!;
      it(`${s.omm.OBJECT_NAME} / ${st.name}: bakış açıları`, () => {
        const f = stationFrame(st);
        for (const [m, az, el, range, rate] of r.looks as [number, number, number, number, number][]) {
          const l = lookAt(rec, f, s.start + m * 60_000)!;
          expect(Math.abs(l.el - el)).toBeLessThan(0.05);
          expect(angle(l.az, az) * Math.cos(el * DEG)).toBeLessThan(0.05);
          expect(Math.abs(l.range - range)).toBeLessThan(2);
          expect(Math.abs(l.rangeRate - rate)).toBeLessThan(0.005);
        }
      });
      it(`${s.omm.OBJECT_NAME} / ${st.name}: geçiş anları`, () => {
        const end = s.start + s.hours * 3600_000;
        // Tepesi 0,05° altında kalan sıyırmalar modelin hassasiyetinin altında:
        // iki taraf da haklı olarak farklı karar verebilir, ikisinden de çıkarılır.
        const f = stationFrame(st);
        const graze = (t: number) => lookAt(rec, f, t)!.el < 0.05;
        const passes = findPasses(rec, st, s.start, end, 0, false).filter((p) => p.maxEl >= 0.05);
        const events = r.events.filter((e, i, all) => {
          const peak = e[1] === 1 ? e : e[1] === 0 ? all[i + 1] : all[i - 1];
          return !peak || peak[1] !== 1 || !graze(peak[0]);
        });
        const pick = (k: number) => events.filter((e) => e[1] === k).map((e) => e[0]);
        const inWin = (t: number) => t >= s.start && t <= end;
        const cmp = (mine: number[], theirs: number[]) => {
          expect(mine.length).toBe(theirs.length);
          mine.forEach((t, i) => expect(Math.abs(t - theirs[i]!)).toBeLessThan(2000));
        };
        cmp(passes.map((p) => p.aos).filter(inWin), pick(0));
        cmp(passes.map((p) => p.tMax).filter(inWin), pick(1));
        cmp(passes.map((p) => p.los).filter(inWin), pick(2));
      });
    }
  }
});

const iss = ref.satellites[0]!;
const issRec = makeSatrec(iss.omm);
const ist = ref.stations[0]!;

describe('geçişler', () => {
  it('kaba tarama ile aynı geçişleri bulur (kısa olanlar dahil)', () => {
    const f = stationFrame(ist);
    const end = iss.start + 24 * 3600_000;
    for (const min of [0, 10, 40]) {
      let n = 0;
      let up = lookAt(issRec, f, iss.start)!.el >= min;
      if (up) n++;
      for (let t = iss.start; t <= end; t += 1000) {
        const now = lookAt(issRec, f, t)!.el >= min;
        if (now && !up) n++;
        up = now;
      }
      expect(findPasses(issRec, ist, iss.start, end, min, false).length).toBe(n);
    }
  });

  it('yer sabit uyduyu tek ve kesintisiz geçiş sayar', () => {
    const geo = makeSatrec({ ...iss.omm, MEAN_MOTION: 1.00273791, ECCENTRICITY: 0.0001, INCLINATION: 0.05, BSTAR: 0, MEAN_MOTION_DOT: 0 });
    const lon = subPoint(temeState(geo, iss.start)!.r, iss.start).lon;
    const p = findPasses(geo, { ...ist, lat: 10, lon }, iss.start, iss.start + 48 * 3600_000);
    expect(p.length).toBe(1);
    expect(p[0]!.openStart && p[0]!.openEnd).toBe(true);
    expect(p[0]!.visible).toBeNull();
  });
});

describe('footprint', () => {
  it('sınırdaki yükselim seçilen eşiğe eşittir', () => {
    const sat = ecefState(issRec, iss.start)!.r;
    for (const min of [0, 10, 25]) for (const p of footprint(sat, min)) expect(elevationFrom(p, sat)).toBeCloseTo(min, 3);
  });

  it('elipsoit normali istasyon ekseniyle aynıdır', () => {
    const f = stationFrame({ lat: 41, lon: 29, alt: 0 });
    const p = onEllipsoid(f.p);
    expect(Math.hypot(p.x - f.p.x, p.y - f.p.y, p.z - f.p.z)).toBeLessThan(1e-3);
    const sat = ecefState(issRec, iss.start)!.r;
    expect(elevationFrom(p, sat)).toBeCloseTo(lookAt(issRec, f, iss.start)!.el, 4);
  });
});

describe('Doppler ve Güneş', () => {
  it('menzil değişimi sayısal türevle aynıdır', () => {
    const f = stationFrame(ist);
    for (let m = 0; m < 90; m += 7) {
      const t = iss.start + m * 60_000;
      const d = (lookAt(issRec, f, t + 500)!.range - lookAt(issRec, f, t - 500)!.range) / 1;
      expect(lookAt(issRec, f, t)!.rangeRate).toBeCloseTo(d, 3);
    }
  });
  it('yaklaşırken kayma pozitiftir', () => {
    expect(dopplerShift(145.8e6, -7)).toBeCloseTo(3404.4, 0);
  });
  it('21 Aralık 2026 gündönümünde Güneş 23,44° güneydedir, öğlen Greenwich üstündedir', () => {
    const s = sunDirection(Date.UTC(2026, 11, 21, 12, 0));
    expect(Math.asin(s.z) / DEG).toBeCloseTo(-23.44, 1);
    expect(Math.abs(Math.atan2(s.y, s.x) / DEG)).toBeLessThan(1);
  });
});

describe('TLE okuma', () => {
  // Vallado ve ark. (2006) SGP4 doğrulama kümesindeki 00005 numaralı uydu
  const tle = `VANGUARD 1
1 00005U 58002B   00179.78495062  .00000023  00000-0  28098-4 0  4753
2 00005  34.2682 348.7242 1859667 331.7664  19.3264 10.82419157413667`;

  it('yayımlanmış SGP4 doğrulama değerini verir', () => {
    const [o] = parseTle(tle);
    expect(o!.OBJECT_NAME).toBe('VANGUARD 1');
    expect(o!.BSTAR).toBeCloseTo(2.8098e-5, 12);
    const r = temeState(makeSatrec(o!), Date.parse(`${(o!.EPOCH as string).slice(0, 23)}Z`))!.r;
    expect(r.x).toBeCloseTo(7022.46529266, 1);
    expect(r.y).toBeCloseTo(-1400.08296755, 1);
    expect(r.z).toBeCloseTo(0.03995155, 1);
  });
  it('bozuk satırı reddeder', () => {
    expect(() => parseTle(tle.replace('34.2682', '34.2683'))).toThrow(/sağlama/);
    expect(() => parseTle('merhaba')).toThrow(/bulunamadı/);
  });
});
