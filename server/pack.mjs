// Yörünge listesini sütunlara ayırır: gzip sonrası boyut yaklaşık yarıya iner.
// Tersi src/core/pack.ts içinde. Hesapta kullanılmayan alanlar atılır.
const DROP = new Set(['OBJECT_ID', 'EPHEMERIS_TYPE', 'CLASSIFICATION_TYPE', 'ELEMENT_SET_NO', 'REV_AT_EPOCH']);

/** Epoch milisaniyeye yuvarlanır: 0,5 ms'de uydu en çok 4 m gider. */
const epochMs = (s) => Math.round(Date.parse(`${s.slice(0, 19)}Z`) + Number(`0${s.slice(19)}` || 0) * 1000);

export function pack(omms) {
  const list = [...omms].sort((a, b) => a.NORAD_CAT_ID - b.NORAD_CAT_ID);
  const t0 = Math.min(...list.map((o) => epochMs(o.EPOCH)));
  const cols = {};
  for (const k of new Set(list.flatMap((o) => Object.keys(o)))) {
    if (DROP.has(k)) continue;
    if (k === 'EPOCH') cols[k] = list.map((o) => epochMs(o.EPOCH) - t0);
    else if (k === 'NORAD_CAT_ID') cols[k] = list.map((o, i) => o[k] - (i ? list[i - 1][k] : 0));
    else cols[k] = list.map((o) => o[k] ?? null);
  }
  return { n: list.length, t0, cols };
}
