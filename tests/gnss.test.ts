import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { dop, horizon, skyTable, type System } from '../src/core/gnss';
import { matchStatus } from '../server/gnss.mjs';
import { DEG, lookAt, makeSatrec, stationFrame, type Omm } from '../src/core/orbit';

interface Obs {
  xyz: number[];
  status: { id: string; norad: number; healthy: boolean; km: number }[];
  omms: Omm[];
  epochs: { t: number; sats: string[] }[];
}
const real: Obs = JSON.parse(readFileSync(new URL('./gnss-obs.json', import.meta.url), 'utf8'));
const [x, y, z] = real.xyz.map((v) => v / 1000) as [number, number, number];
const frame = stationFrame({
  lat: Math.atan2(z * 6378.137 ** 2, Math.hypot(x, y) * 6356.7523142 ** 2) / DEG,
  lon: Math.atan2(y, x) / DEG,
  alt: 147,
});
const sats = real.status.map((s) => ({ ...s, sys: s.id[0] as System, rec: makeSatrec(real.omms.find((o) => Number(o.NORAD_CAT_ID) === s.norad)!) }));

describe('İstanbul ISTA alıcısının 21 Aralık 2026 kaydı', () => {
  it('istasyon konumu alıcının bildirdiği konumla aynı', () => {
    expect(Math.hypot(frame.p.x - x, frame.p.y - y, frame.p.z - z)).toBeLessThan(0.1);
  });

  it('yörünge verisi, uyduların yayınladığı konumla uyuşur', () => {
    const km = sats.map((s) => s.km).sort((a, b) => a - b);
    expect(sats.length).toBeGreaterThan(115);
    expect(km[km.length >> 1]).toBeLessThan(3);
    // Manevra yapmış ya da listede bulunmayan birkaç uydu yaklaşık eşleşir
    expect(km.filter((v) => v > 20).length).toBeLessThanOrEqual(5);
  });

  it('alıcının izlediği her uydu hesapta ufkun üstünde', () => {
    let n = 0;
    for (const e of real.epochs) {
      const seen = new Set(e.sats);
      for (const s of sats) {
        if (!seen.has(s.id)) continue;
        n++;
        expect(lookAt(s.rec, frame, e.t)!.el, s.id).toBeGreaterThan(s.km > 20 ? -3 : 0);
      }
    }
    expect(n).toBeGreaterThan(8000);
  });

  // Galileo ve BeiDou burada kullanılmaz: bu alıcı Galileo'yu ~30° altında,
  // BeiDou'nun C30 ve sonrasını hiç izlemiyor.
  it('15° üstünde beklenen GPS ve GLONASS uydularını alıcı da izlemiş, DOP aynı', () => {
    let [want, got] = [0, 0];
    const diff: number[] = [];
    let outages = 0;
    for (const e of real.epochs) {
      const seen = new Set(e.sats);
      const up = sats.filter((s) => s.healthy && 'GR'.includes(s.sys)).map((s) => ({ ...lookAt(s.rec, frame, e.t)!, sys: s.sys, id: s.id })).filter((s) => s.el > 15);
      const tracked = up.filter((s) => seen.has(s.id));
      want += up.length;
      got += tracked.length;
      const d = dop(tracked);
      if (d) diff.push(Math.abs(dop(up)!.pdop - d.pdop));
      else outages++;
    }
    expect(got / want).toBeGreaterThan(0.99);
    // Alıcının kaydında kısa kesintiler var; o anlarda çözüm yok
    expect(outages).toBeLessThanOrEqual(2);
    diff.sort((a, b) => a - b);
    expect(diff[Math.floor(diff.length * 0.95)]).toBeLessThan(0.15);
  });
});

describe('yayın efemerisi', () => {
  it('kod, konum eşleşmesinden bulunur; sağlıksız uydu işaretlenir', () => {
    const nav = readFileSync(new URL('./nav-sample.rnx', import.meta.url), 'utf8');
    const got = matchStatus(nav, real.omms, Date.UTC(2026, 11, 21, 12));
    expect(got.map((s) => s.id)).toEqual(['C02', 'C07', 'C30', 'E11', 'E14', 'G22', 'R03']);
    const name = (id: string) => String(real.omms.find((o) => Number(o.NORAD_CAT_ID) === got.find((s) => s.id === id)!.norad)!.OBJECT_NAME);
    // GPS ve BeiDou adları kodu içerir: bağımsız kontrol
    expect(name('G22')).toContain('PRN 22');
    for (const c of ['C02', 'C07', 'C30']) expect(name(c)).toContain(`(${c})`);
    expect(got.filter((s) => !s.healthy).map((s) => s.id)).toEqual(['E14']);
    for (const s of got) expect(s.km, s.id).toBeLessThan(20);
  });
});

describe('DOP', () => {
  it('çözümü bilinen geometride doğru: başucunda bir, E yükseliminde üç uydu', () => {
    for (const E of [5, 30, 60]) {
      const s = Math.sin(E * DEG);
      const d = dop([{ az: 0, el: 90, sys: 'G' }, ...[0, 120, 240].map((az) => ({ az, el: E, sys: 'G' as const }))])!;
      expect(d.hdop).toBeCloseTo(2 / (Math.sqrt(3) * Math.cos(E * DEG)), 9);
      expect(d.vdop).toBeCloseTo(Math.sqrt(4 / 3) / (1 - s), 9);
      expect(d.pdop).toBeCloseTo(Math.hypot(d.hdop, d.vdop), 9);
    }
  });
  it('eksik ya da tekil geometride null', () => {
    const g = (az: number, el: number, sys: System = 'G') => ({ az, el, sys });
    expect(dop([g(0, 50), g(90, 50), g(180, 50)])).toBeNull();
    // Her yeni sistem bir saat bilinmeyeni ekler: 4 uydu iki sisteme yetmez
    expect(dop([g(0, 50), g(90, 50), g(180, 20), g(270, 70, 'E')])).toBeNull();
    expect(dop([0, 90, 180, 270].map((a) => g(a, 40)))).toBeNull();
  });
  it('uydu eklemek DOP değerini kötüleştirmez', () => {
    const list = [g(10, 20), g(100, 40), g(200, 60), g(300, 15), g(50, 80)];
    function g(az: number, el: number) {
      return { az, el, sys: 'G' as const };
    }
    expect(dop(list)!.pdop).toBeLessThanOrEqual(dop(list.slice(0, 4))!.pdop);
  });
});

describe('engeller', () => {
  it('duvar yalnızca kendi yönünü, cadde iki yanını kapatır', () => {
    const wall = { type: 'wall', dir: 90, angle: 45 } as const;
    expect(horizon(wall, 5, 90)).toBeCloseTo(45);
    expect(horizon(wall, 5, 270)).toBe(5);
    expect(horizon(wall, 5, 150)).toBeCloseTo(Math.atan(0.5) / DEG);
    const street = { type: 'street', dir: 0, angle: 60 } as const;
    expect(horizon(street, 5, 0)).toBe(5);
    expect(horizon(street, 5, 90)).toBeCloseTo(60);
    expect(horizon(street, 5, 270)).toBeCloseTo(60);
    expect(horizon({ type: 'yard', dir: 0, angle: 40 }, 5, 123)).toBe(40);
    expect(horizon({ type: 'open', dir: 0, angle: 40 }, 10, 123)).toBe(10);
  });
  it('tablo, tek tek hesapla aynı', () => {
    const t = real.epochs[0]!.t;
    const tab = skyTable([sats[0]!.rec, sats[50]!.rec], frame, t, 300_000, 3);
    expect(tab.el[1 * 3 + 2]).toBeCloseTo(lookAt(sats[50]!.rec, frame, t + 600_000)!.el, 3);
  });
});
