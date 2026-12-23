import type { Station } from '../core/orbit';
import { h } from './dom';

export interface Place {
  lat: number;
  lon: number;
}

interface Hooks {
  /** Doğrudan güncellenen ayar nesnesi */
  value: Place;
  stations(): Station[];
  pickGround(done: (p: Place) => void): void;
  changed(): void;
  message(text: string, warn?: boolean): void;
}

/** Konum seçici: kayıtlı istasyonlar, enlem/boylam ya da haritadan tıklama. */
export function createPlace(k: Hooks) {
  const lat = h('input', { type: 'number', step: 'any', min: '-85', max: '85', 'aria-label': 'Enlem' });
  const lon = h('input', { type: 'number', step: 'any', min: '-180', max: '180', 'aria-label': 'Boylam' });
  const list = h('select', { 'aria-label': 'Konum' });

  function sync() {
    lat.value = k.value.lat.toFixed(4);
    lon.value = k.value.lon.toFixed(4);
    const at = k.stations().find((s) => Math.abs(s.lat - k.value.lat) < 1e-4 && Math.abs(s.lon - k.value.lon) < 1e-4);
    list.replaceChildren(...k.stations().map((s) => h('option', { value: s.id }, s.name)), h('option', { value: '' }, 'Başka bir nokta'));
    list.value = at?.id ?? '';
  }
  function move(p: Place) {
    k.value.lat = p.lat;
    k.value.lon = p.lon;
    sync();
    k.changed();
  }
  list.addEventListener('change', () => {
    const s = k.stations().find((x) => x.id === list.value);
    if (s) move(s);
  });
  for (const f of [lat, lon]) {
    f.addEventListener('change', () => {
      const p = { lat: lat.valueAsNumber, lon: lon.valueAsNumber };
      if (Math.abs(p.lat) <= 85 && Math.abs(p.lon) <= 180) move(p);
      else k.message('Enlem −85 ile 85, boylam −180 ile 180 arasında olmalı.', true);
    });
  }
  const root = h('div', {},
    h('div', { class: 'row' }, list, h('button', {
      style: 'white-space:nowrap',
      onclick: () => {
        k.message('Dünya üzerinde bir noktaya tıklayın.');
        k.pickGround(move);
      },
    }, 'Haritadan seç')),
    h('div', { class: 'row', style: 'margin-top:6px' }, lat, lon),
  );
  return { root, sync };
}
