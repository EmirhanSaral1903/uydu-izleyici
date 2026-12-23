import { expect, it } from 'vitest';
import { decodeLink, encodeLink, type LinkView } from '../src/core/link';

const t = Date.UTC(2026, 11, 23, 15, 13, 2);
const views: LinkView[] = [
  { mode: 'sat', sat: 25544, group: 'stations', place: { lat: 39.9334, lon: 32.8597, alt: 890 }, t, tab: 'sky', minEl: 0, camera: { lat: 41, lon: 29, dist: 14 } },
  { mode: 'night', sat: 48274, group: 'visual', place: { lat: -33.8688, lon: -151.2093, alt: 0 }, limit: 4 },
  { mode: 'plan', place: { lat: 41, lon: 29, alt: 0 }, sizeKm: 0, days: 14, offSats: [39084, 40697] },
  { mode: 'plan', offSats: [] },
  { mode: 'gnss', mask: 0, offSystems: ['E', 'C'], obstruction: { type: 'street', dir: 90, angle: 55 } },
  { mode: 'gnss', offSystems: [] },
  { mode: 'sat', sat: 25544, group: 'stations', tab: 'close' },
];

it('her ekran bağlantıya yazılıp aynen geri okunur', () => {
  for (const v of views) expect(decodeLink(encodeLink(v))).toEqual(v);
});

it('mesajlaşma uygulamalarında bölünmeyen, düz karakterli adres üretir', () => {
  for (const v of views) expect(encodeLink(v)).toMatch(/^#[A-Za-z0-9=&.,:-]+$/);
  expect(encodeLink(views[1]!)).toBe('#ekran=gece&uydu=48274&grup=visual&yer=-33.8688,-151.2093&kadir=4');
});

it('bozuk ya da sınır dışı alanları yok sayar', () => {
  expect(decodeLink('')).toBeNull();
  expect(decodeLink('#ekran=__proto__')).toBeNull();
  expect(decodeLink('#uydu=25544')).toBeNull();
  expect(
    decodeLink('#ekran=uydu&uydu=abc&grup=../x&yer=95,10&saat=dün&kamera=0,0,5000&sekme=constructor&yukselim=7&kadir=99&aci=&engel=duvar,400,20'),
  ).toEqual({ mode: 'sat' });
  expect(decodeLink('#ekran=gece&saat=9999-01-01T00:00:00Z&yer=41')).toEqual({ mode: 'night' });
  // Virgülü ve iki noktayı kodlayan uygulamalar
  expect(decodeLink('#ekran=gece&yer=41.0082%2C28.9784&saat=2026-12-23T15%3A13%3A02Z')).toEqual({ mode: 'night', place: { lat: 41.0082, lon: 28.9784, alt: 0 }, t });
});
