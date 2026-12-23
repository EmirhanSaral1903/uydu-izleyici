// Seçili uyduyu kendi payına düşen uydularla karşılaştırır; uzun sürebildiği için parça parça.
import { closeApproaches, track, type Approach } from '../core/close';
import { makeSatrec, type Omm, type SatRec } from '../core/orbit';

export interface CloseRequest {
  id: number;
  /** Değişmediyse gönderilmez */
  omms?: Omm[];
  omm: Omm;
  start: number;
  end: number;
  maxKm: number;
}
export type CloseReply = { id: number; done: number } | { id: number; list: Approach[] };

let others: { norad: number; rec: SatRec }[] = [];
let latest = 0;
/** Bekleyen iletilere yol verir. setTimeout, sekme arkadayken saniyede bire düşürülüyor. */
const turn = new MessageChannel();
const breathe = () =>
  new Promise<void>((done) => {
    turn.port1.onmessage = () => done();
    turn.port2.postMessage(null);
  });
self.onmessage = async (e: MessageEvent<CloseRequest>) => {
  const { id, omms, omm, start, end, maxKm } = e.data;
  latest = id;
  if (omms) {
    others = omms.flatMap((o) => {
      try {
        return [{ norad: Number(o.NORAD_CAT_ID), rec: makeSatrec(o) }];
      } catch {
        return [];
      }
    });
  }
  const me = makeSatrec(omm);
  const mine = track(me, start, end);
  const own = Number(omm.NORAD_CAT_ID);
  const list: Approach[] = [];
  for (let i = 0; i < others.length; ) {
    const until = performance.now() + 150;
    for (; i < others.length && performance.now() < until; i++) {
      const o = others[i]!;
      if (o.norad !== own) for (const a of closeApproaches(me, o.rec, start, end, maxKm, mine)) list.push({ norad: o.norad, ...a });
    }
    self.postMessage({ id, done: i / others.length } satisfies CloseReply);
    // Yeni istek geldiyse bu tarama bırakılır
    await breathe();
    if (latest !== id) return;
  }
  self.postMessage({ id, list } satisfies CloseReply);
};
