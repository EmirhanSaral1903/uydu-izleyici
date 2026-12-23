type Child = Node | string | null | undefined | false;
type Props = Record<string, unknown>;

/** Küçük DOM kurucusu. Metinler her zaman textContent olarak eklenir. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...kids: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  apply(el, props, kids);
  return el;
}

export function s<K extends keyof SVGElementTagNameMap>(tag: K, props: Props = {}, ...kids: Child[]): SVGElementTagNameMap[K] {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  apply(el, props, kids);
  return el;
}

function apply(el: Element, props: Props, kids: Child[]) {
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'value') (el as HTMLInputElement).value = String(v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  el.append(...kids.filter((c): c is Node | string => !!c));
}

export const $ = (id: string) => document.getElementById(id)!;

let utc = false;
export const setUtc = (v: boolean) => void (utc = v);
const cache = new Map<string, Intl.DateTimeFormat>();
function fmt(o: Intl.DateTimeFormatOptions) {
  const key = JSON.stringify(o) + utc;
  let f = cache.get(key);
  if (!f) cache.set(key, (f = new Intl.DateTimeFormat('tr-TR', { ...o, hourCycle: 'h23', timeZone: utc ? 'UTC' : undefined })));
  return f;
}
export const clock = (t: number) => fmt({ hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(t);
export const hhmm = (t: number) => fmt({ hour: '2-digit', minute: '2-digit' }).format(t);
export const day = (t: number) => fmt({ day: 'numeric', month: 'short', weekday: 'short' }).format(t);
export const num = (v: number, d = 0) => v.toLocaleString('tr-TR', { minimumFractionDigits: d, maximumFractionDigits: d }).replace('-', '−');

export function duration(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  const [H, M, S] = [Math.floor(sec / 3600), Math.floor((sec % 3600) / 60), sec % 60];
  if (H >= 24) return `${Math.floor(H / 24)} gün ${H % 24} sa`;
  if (H) return `${H} sa ${M} dk`;
  return M ? `${M} dk ${String(S).padStart(2, '0')} sn` : `${S} sn`;
}
