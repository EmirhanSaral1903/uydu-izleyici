import { alpha5ToNumber, twoline2satrec } from 'satellite.js';
import type { Omm } from './orbit';

const checksum = (line: string) =>
  [...line.slice(0, 68)].reduce((s, c) => s + (c >= '0' && c <= '9' ? +c : c === '-' ? 1 : 0), 0) % 10;

/** " 12345-6" biçimindeki TLE üstel alanı: 0.12345e-6 */
function expField(s: string): number {
  const m = /^([ +-]?)(\d{5})([+-]\d)$/.exec(s.padEnd(8).slice(0, 8).trimEnd().padStart(8));
  if (!m) return Number(s) || 0;
  return (m[1] === '-' ? -1 : 1) * Number(`0.${m[2]}e${m[3]}`);
}

/**
 * Yapıştırılan metindeki TLE'leri OMM nesnelerine çevirir, böylece uygulamanın
 * geri kalanı tek bir veri biçimi görür. Hatalı satırda anlaşılır hata fırlatır.
 */
export function parseTle(text: string): Omm[] {
  const lines = text.split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.trim());
  const out: Omm[] = [];
  let name = '';
  for (let i = 0; i < lines.length; i++) {
    const l1 = lines[i]!.trimStart();
    if (!/^1 [\dA-Z ]{5}/.test(l1) || l1.length < 68) {
      name = l1.replace(/^0 /, '').trim();
      continue;
    }
    const l2 = (lines[++i] ?? '').trimStart();
    if (!l2.startsWith('2 ') || l2.length < 68) throw new Error(`"${name || l1.slice(2, 7)}" için 2. satır eksik ya da kısa.`);
    for (const [k, l] of [l1, l2].entries()) {
      if (l.length >= 69 && checksum(l) !== +l[68]!) {
        throw new Error(`"${name || l1.slice(2, 7)}": ${k + 1}. satırın sağlama toplamı tutmuyor. Eksik kopyalanmış olabilir.`);
      }
    }
    if (l1.slice(2, 7) !== l2.slice(2, 7)) throw new Error('1. ve 2. satırın katalog numaraları farklı.');

    const yy = +l1.slice(18, 20);
    const year = yy < 57 ? 2000 + yy : 1900 + yy;
    const dayUs = Math.round((+l1.slice(20, 32) - 1) * 86400e6);
    const ms = Date.UTC(year, 0, 1) + Math.floor(dayUs / 1000);
    const epoch = new Date(ms).toISOString().slice(0, 23) + String(dayUs % 1000).padStart(3, '0');

    const satnum = alpha5ToNumber(l1.slice(2, 7));
    const launch = l1.slice(9, 17).trim();
    const omm: Omm = {
      OBJECT_NAME: name || `NORAD ${satnum}`,
      OBJECT_ID: launch ? `${+launch.slice(0, 2) < 57 ? 20 : 19}${launch.slice(0, 2)}-${launch.slice(2)}` : '',
      EPOCH: epoch,
      MEAN_MOTION: +l2.slice(52, 63),
      ECCENTRICITY: +`0.${l2.slice(26, 33).trim()}`,
      INCLINATION: +l2.slice(8, 16),
      RA_OF_ASC_NODE: +l2.slice(17, 25),
      ARG_OF_PERICENTER: +l2.slice(34, 42),
      MEAN_ANOMALY: +l2.slice(43, 51),
      NORAD_CAT_ID: satnum,
      ELEMENT_SET_NO: +l1.slice(64, 68) || 0,
      BSTAR: expField(l1.slice(53, 61)),
      MEAN_MOTION_DOT: +l1.slice(33, 43).replace(/\s/g, ''),
      MEAN_MOTION_DDOT: expField(l1.slice(44, 52)),
    };
    if (!Number.isFinite(satnum) || twoline2satrec(l1, l2).error) throw new Error(`"${name || satnum}" geçerli bir yörünge değil.`);
    out.push(omm);
    name = '';
  }
  if (!out.length) throw new Error('Metinde TLE bulunamadı. "1 " ve "2 " ile başlayan iki satır gerekli.');
  return out;
}
