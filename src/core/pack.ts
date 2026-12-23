import type { Omm } from './orbit';

export interface Packed {
  n: number;
  t0: number;
  cols: Record<string, (string | number | null)[]>;
}

/** server/pack.mjs çıktısını yeniden OMM kayıtlarına çevirir. */
export function unpack({ n, t0, cols }: Packed): Omm[] {
  let id = 0;
  return Array.from({ length: n }, (_, i) => {
    const o: Record<string, unknown> = {};
    for (const k in cols) {
      const v = cols[k]![i];
      if (k === 'NORAD_CAT_ID') o[k] = id += v as number;
      else if (k === 'EPOCH') o[k] = new Date(t0 + (v as number)).toISOString().slice(0, -1);
      else if (v !== null) o[k] = v;
    }
    return o as unknown as Omm;
  });
}
