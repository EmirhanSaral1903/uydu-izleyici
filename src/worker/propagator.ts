// Tüm uyduların SGP4 hesabı burada yapılır; ana iş parçacığı yalnızca çizer.
import { makeSatrec, temeState, type Omm, type SatRec } from '../core/orbit';

export type ToWorker =
  | { type: 'add'; omms: Omm[] }
  | { type: 'active'; ids: number[]; version: number }
  | { type: 'propagate'; t: number };

export interface Frame {
  t: number;
  version: number;
  /** Sahne ekseninde (x, z, -y) TEME konumu, bin km. Hesaplanamayan uydu 0,0,0. */
  pos: Float32Array<ArrayBuffer>;
  /** Aynı eksende hız, bin km/s */
  vel: Float32Array<ArrayBuffer>;
  ms: number;
}

const recs = new Map<number, SatRec>();
let active: (SatRec | undefined)[] = [];
let version = 0;

self.onmessage = (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  if (m.type === 'add') {
    for (const o of m.omms) {
      try {
        recs.set(Number(o.NORAD_CAT_ID), makeSatrec(o));
      } catch {
        // Bozuk tek kayıt bütün grubu düşürmesin; uydu 0,0,0 olarak gizlenir.
      }
    }
  } else if (m.type === 'active') {
    active = m.ids.map((id) => recs.get(id));
    version = m.version;
  } else {
    const start = performance.now();
    const n = active.length;
    const pos = new Float32Array(n * 3);
    const vel = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const rec = active[i];
      const s = rec && temeState(rec, m.t);
      if (!s) continue;
      const k = i * 3;
      pos[k] = s.r.x / 1000;
      pos[k + 1] = s.r.z / 1000;
      pos[k + 2] = -s.r.y / 1000;
      vel[k] = s.v.x / 1000;
      vel[k + 1] = s.v.z / 1000;
      vel[k + 2] = -s.v.y / 1000;
    }
    const f: Frame = { t: m.t, version, pos, vel, ms: performance.now() - start };
    self.postMessage(f, { transfer: [pos.buffer, vel.buffer] });
  }
};
