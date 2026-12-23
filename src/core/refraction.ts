import { DEG } from './orbit';

/**
 * Atmosferik kırılma, derece: ufuktaki cisim yaklaşık 0,5° daha yüksekte görünür.
 * `el` gerçek (geometrik) yükselimdir. Sæmundsson bağıntısı, 1010 mbar ve 10 °C;
 * ufkun 1° altından sonrası görünmediği için −5°'ye doğru sıfıra indirilir.
 */
export function refraction(el: number): number {
  if (el <= -5) return 0;
  const h = Math.max(-1, el);
  const r = Math.max(0, 1.02 / Math.tan((h + 10.3 / (h + 5.11)) * DEG) / 60);
  return el < -1 ? (r * (el + 5)) / 4 : r;
}

export const apparentEl = (el: number) => el + refraction(el);

/** Görünen yükselimi `el` olan cismin gerçek yükselimi. */
export function trueEl(el: number): number {
  let x = el;
  for (let i = 0; i < 30; i++) x = el - refraction(x);
  return x;
}
