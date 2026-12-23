// Görüntüleme planı uzun sürebilir (uydu × gün × ızgara); arayüzü dondurmasın.
import { findOpportunities, SENSORS, type Opportunity, type Target } from '../core/imaging';
import { makeSatrec, type Omm } from '../core/orbit';

export interface PlanRequest {
  id: number;
  omms: Omm[];
  area: Target;
  start: number;
  end: number;
}
export interface PlanReply {
  id: number;
  list: Opportunity[];
}

self.onmessage = (e: MessageEvent<PlanRequest>) => {
  const { id, omms, area, start, end } = e.data;
  const list = omms.flatMap((o) => {
    const s = SENSORS.find((x) => x.norad === Number(o.NORAD_CAT_ID));
    return s ? findOpportunities(s, makeSatrec(o), area, start, end) : [];
  });
  list.sort((a, b) => a.t - b.t);
  self.postMessage({ id, list } satisfies PlanReply);
};
