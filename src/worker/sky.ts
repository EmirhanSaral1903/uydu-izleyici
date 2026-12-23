// GNSS uydularının 24 saatlik gökyüzü konumu; uydu başına yüzlerce an.
import { skyTable, type SkyTable } from '../core/gnss';
import { makeSatrec, stationFrame, type Omm } from '../core/orbit';

export interface SkyRequest {
  id: number;
  omms: Omm[];
  lat: number;
  lon: number;
  start: number;
  step: number;
  steps: number;
}
export type SkyReply = SkyTable & { id: number };

self.onmessage = (e: MessageEvent<SkyRequest>) => {
  const { id, omms, lat, lon, start, step, steps } = e.data;
  const t = skyTable(omms.map(makeSatrec), stationFrame({ lat, lon, alt: 0 }), start, step, steps);
  self.postMessage({ id, ...t } satisfies SkyReply, { transfer: [t.az.buffer, t.el.buffer] });
};
