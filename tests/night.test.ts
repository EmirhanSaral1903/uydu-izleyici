import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { brightOnly } from '../server/celestrak.mjs';
import { calendar } from '../src/core/ics';
import { findSightings, magnitude, nightAt } from '../src/core/night';
import { lookAt, makeSatrec, stationFrame, sunElevation, type Omm } from '../src/core/orbit';

interface Row { loc: string; lat: number; lon: number; alt: number; norad: number; t: number; mag: number; topEl: number }
const ref: { passes: Row[]; omms: (Omm & { STD_MAG: number })[] } = JSON.parse(readFileSync(new URL('./bright-passes.json', import.meta.url), 'utf8'));

describe('Heavens-Above gece listesi, 23 Aralık 2026', () => {
  for (const loc of ['Istanbul', 'Sydney', 'Nairobi']) {
    it(`${loc}: geçişler, saatler ve parlaklık uyuşur`, () => {
      const rows = ref.passes.filter((r) => r.loc === loc);
      const site = rows[0]!;
      const f = stationFrame(site);
      const night = nightAt(site, rows[rows.length >> 1]!.t)!;
      const want = new Set(rows.map((r) => r.norad));
      const got = ref.omms.filter((o) => want.has(Number(o.NORAD_CAT_ID))).flatMap((o) => findSightings(Number(o.NORAD_CAT_ID), o.STD_MAG, makeSatrec(o), site, night));
      const diff: number[] = [];
      const el: number[] = [];
      // Heavens-Above alacakaranlıktaki geçişleri de listeler; burada sınır Güneş'in 6° altta olması
      for (const r of rows.filter((x) => sunElevation(f, x.t) < -6)) {
        const m = got.find((s) => s.norad === r.norad && Math.abs(s.top.t - r.t) < 60_000);
        expect(m, `${r.norad} ${new Date(r.t).toISOString()}`).toBeTruthy();
        expect(Math.abs(m!.top.t - r.t)).toBeLessThan(35_000);
        // Aynı anda; gölgeye giriş anı iki hesapta birkaç saniye farklı olabilir
        const rec = makeSatrec(ref.omms.find((o) => Number(o.NORAD_CAT_ID) === r.norad)!);
        el.push(Math.abs(lookAt(rec, f, r.t)!.el - r.topEl));
        diff.push(Math.abs(m!.top.mag - r.mag));
      }
      expect(diff.length).toBeGreaterThan(30);
      // Atmosfere sürtünen birkaç uyduda farklı tarihli yörünge verisi 2-3° fark yaratır
      el.sort((a, b) => a - b);
      expect(el[Math.floor(el.length * 0.95)]).toBeLessThan(1);
      expect(el[el.length - 1]).toBeLessThan(3);
      diff.sort((a, b) => a - b);
      expect(diff[diff.length >> 1]).toBeLessThan(0.12);
      expect(diff[Math.floor(diff.length * 0.9)]).toBeLessThan(0.5);
    });
  }
});

describe('gece', () => {
  const ist = { lat: 41, lon: 29, alt: 0 };
  it('gündüz sıradaki geceyi, gece içinde bulunulan geceyi verir', () => {
    const noon = Date.UTC(2026, 11, 23, 10);
    const n = nightAt(ist, noon)!;
    const f = stationFrame(ist);
    expect(sunElevation(f, n.start)).toBeCloseTo(-6, 1);
    expect(sunElevation(f, n.end)).toBeCloseTo(-6, 1);
    expect(n.from).toBeLessThan(noon);
    expect((n.end - n.start) / 3600_000).toBeGreaterThan(13);
    expect(Math.abs(nightAt(ist, n.start + 3 * 3600_000)!.start - n.start)).toBeLessThan(2000);
  });
  it('kutup yazında gece yok, kutup gecesinde 24 saat', () => {
    const svalbard = { lat: 78.2, lon: 15.4, alt: 0 };
    expect(nightAt(svalbard, Date.UTC(2026, 5, 21))).toBeNull();
    const n = nightAt(svalbard, Date.UTC(2026, 11, 21))!;
    expect((n.end - n.start) / 3600_000).toBeCloseTo(24, 5);
  });
});

it('parlaklık: 1000 km ve tam aydınlıkta standart değer, yarı aydınlıkta 0,75 kadir sönük', () => {
  expect(magnitude(2, 1000, 1)).toBe(2);
  expect(magnitude(2, 1000, 0)).toBeCloseTo(2.753, 3);
  expect(magnitude(2, 2000, 1)).toBeCloseTo(3.505, 3);
});

it('parlak uydu listesi: tekrarlar atılır, sönükler elenir, parlaklığı bilinmeyen korunur', () => {
  const o = (id: number, mm = 15) => ({ NORAD_CAT_ID: id, MEAN_MOTION: mm, ECCENTRICITY: 0 });
  const got = brightOnly([[o(1), o(2)], [o(1), o(3), o(4), o(5, 1)]], { 1: 3, 3: 7, 4: 3, 5: 3 });
  // 2: visual grubunda ama değeri yok; 3: çok sönük; 5: çok uzak
  expect(got.map((x) => [x.NORAD_CAT_ID, x.STD_MAG])).toEqual([[1, 3], [2, undefined], [4, 3]]);
});

it('takvim dosyası: UTC saat, kaçış karakterleri, 75 bayt sınırı', () => {
  const t = Date.UTC(2026, 11, 23, 16, 5, 7);
  const ics = calendar([{ uid: 'a@b', start: t, end: t + 60_000, title: 'ISS, çok parlak; görünür', text: `Güneybatıdan doğar\n${'ışık '.repeat(40)}`, place: 'İstanbul' }], t);
  expect(ics).toContain('DTSTART:20261223T160507Z\r\n');
  expect(ics).toContain('SUMMARY:ISS\\, çok parlak\\; görünür\r\n');
  const lines = ics.split('\r\n');
  expect(Math.max(...lines.map((l) => new TextEncoder().encode(l).length))).toBeLessThanOrEqual(75);
  expect(ics.replace(/\r\n /g, '')).toContain(`Güneybatıdan doğar\\n${'ışık '.repeat(40)}`);
});
