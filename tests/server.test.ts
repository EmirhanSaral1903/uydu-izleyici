import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createCelestrak } from '../server/celestrak.mjs';

let dir: string;
beforeEach(async () => void (dir = await mkdtemp(join(tmpdir(), 'uydu-'))));
afterEach(() => rm(dir, { recursive: true, force: true }));

function setup(reply: () => Response) {
  const s = { calls: 0, time: Date.now(), reply };
  const api = createCelestrak({
    cacheDir: dir,
    now: () => s.time,
    fetchImpl: (async () => (s.calls++, s.reply())) as unknown as typeof fetch,
  });
  return { s, api };
}
const ok = () => new Response('[{"OBJECT_NAME":"X"}]');

it('eşzamanlı ve 2 saat içindeki istekler tek indirme yapar', async () => {
  const { s, api } = setup(ok);
  await Promise.all([api.get('stations'), api.get('stations')]);
  s.time += 3600_000;
  expect((await api.get('stations')).stale).toBe(false);
  expect(s.calls).toBe(1);
  s.time += 2 * 3600_000;
  await api.get('stations');
  expect(s.calls).toBe(2);
});

it('birden çok sorgulu grup tek listede birleşir', async () => {
  const { s, api } = setup(ok);
  expect(JSON.parse((await api.get('imaging')).body).length).toBe(2);
  expect(s.calls).toBe(2);
});

it('CelesTrak hata verirse eski veriyi sunar ve hemen yeniden denemez', async () => {
  const { s, api } = setup(ok);
  await api.get('stations');
  s.time += 3 * 3600_000;
  s.reply = () => new Response('GP data has not updated', { status: 403 });
  expect((await api.get('stations')).stale).toBe(true);
  await api.get('stations');
  expect(s.calls).toBe(2);
});

it('200 koduyla gelen düz metin hatayı önbelleğe yazmaz', async () => {
  const { s, api } = setup(() => new Response('Invalid query'));
  await expect(api.get('stations')).rejects.toThrow();
  s.reply = ok;
  s.time += 16 * 60_000;
  expect((await api.get('stations')).body).toContain('X');
});
