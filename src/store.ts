import type { Station } from './core/orbit';
import type { GnssSettings } from './ui/gnss';
import type { NightSettings } from './ui/night';
import type { PlanSettings } from './ui/plan';

export interface Saved {
  stations: Station[];
  station: string;
  minEl: number;
  freq: number;
  utc: boolean;
  groups: string[];
  sat: number;
  tle: string;
  plan: PlanSettings;
  gnss: GnssSettings;
  night: NightSettings;
}

const KEY = 'uydu-izleyici';
const DEFAULTS: Saved = {
  stations: [
    { id: 'ist', name: 'İstanbul', lat: 41.0082, lon: 28.9784, alt: 40 },
    { id: 'ank', name: 'Ankara', lat: 39.9334, lon: 32.8597, alt: 890 },
    { id: 'izm', name: 'İzmir', lat: 38.4237, lon: 27.1428, alt: 10 },
    { id: 'svl', name: 'Svalbard', lat: 78.2298, lon: 15.4078, alt: 450 },
  ],
  station: 'ist',
  minEl: 10,
  freq: 145.8,
  utc: false,
  groups: ['custom', 'stations', 'resource', 'starlink'],
  sat: 25544,
  tle: '',
  // Landsat 8 kapalı başlar; nedeni plan panelinde yazıyor
  plan: { lat: 41.0082, lon: 28.9784, sizeKm: 50, days: 7, off: [39084] },
  night: { lat: 41.0082, lon: 28.9784, limit: 3 },
  gnss: { lat: 41.0082, lon: 28.9784, off: [], mask: 10, obstruction: { type: 'open', dir: 0, angle: 45 } },
};

export function loadSaved(): Saved {
  try {
    const s = { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Saved>) };
    if (!Array.isArray(s.stations) || !s.stations.length) s.stations = DEFAULTS.stations;
    if (!s.stations.some((x) => x.id === s.station)) s.station = s.stations[0]!.id;
    return s;
  } catch {
    return structuredClone(DEFAULTS);
  }
}

export function save(s: Saved) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // Gizli pencerede depolama kapalı olabilir; uygulama kayıtsız çalışır.
  }
}
