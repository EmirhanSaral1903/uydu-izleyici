import { join } from 'node:path';
import { defineConfig } from 'vite';
import { createCelestrak } from './server/celestrak.mjs';

const api = createCelestrak({ cacheDir: join(import.meta.dirname, '.cache', 'celestrak') });

export default defineConfig({
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 900 },
  plugins: [
    {
      name: 'celestrak-api',
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          api.handle(req, res).then((done: boolean) => done || next(), next);
        });
      },
    },
  ],
});
