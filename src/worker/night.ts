// Bir gece boyunca yaklaşık bin uyduyu tarar; arayüzü dondurmasın.
import { findSightings, nightAt, type Night, type Sighting } from '../core/night';
import { makeSatrec, type Omm } from '../core/orbit';

/** Sunucunun yörünge verisine eklediği standart parlaklık */
export type BrightOmm = Omm & { STD_MAG?: number };
export interface NightRequest {
  id: number;
  /** Değişmediyse gönderilmez */
  omms?: BrightOmm[];
  lat: number;
  lon: number;
  t: number;
}
export interface NightReply {
  id: number;
  night: Night | null;
  list: Sighting[];
}

let omms: BrightOmm[] = [];
self.onmessage = (e: MessageEvent<NightRequest>) => {
  const { id, lat, lon, t } = e.data;
  if (e.data.omms) omms = e.data.omms;
  const site = { lat, lon, alt: 0 };
  const night = nightAt(site, t);
  const list = night
    ? omms.flatMap((o) => {
        if (o.STD_MAG === undefined) return [];
        try {
          return findSightings(Number(o.NORAD_CAT_ID), o.STD_MAG, makeSatrec(o), site, night);
        } catch {
          return [];
        }
      })
    : [];
  list.sort((a, b) => a.first.t - b.first.t);
  self.postMessage({ id, night, list } satisfies NightReply);
};
