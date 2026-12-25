// The phone page (src/web): `npm run dev:web`, and part of every build. `npm run dev:window` shows
// the window of the desktop app alone in a normal browser, with the scripted demo team.
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

/** The licences belong to every copy of the page. */
const licences: Plugin = {
  name: 'licences',
  apply: 'build',
  generateBundle() {
    this.emitFile({ type: 'asset', fileName: 'licences.txt', source: ['LICENSE', 'THIRD-PARTY-NOTICES.txt'].map((f) => readFileSync(f, 'utf8')).join('\n') });
  },
};

export default defineConfig(({ mode }) => ({
  root: resolve(mode === 'window' ? 'src/desktop/renderer' : 'src/web'),
  plugins: [react(), licences],
  // Not even look for PostCSS settings: on Windows the search finds those of the other app in this repository.
  css: { postcss: {} },
  server: { port: 5199, strictPort: true, host: '127.0.0.1' },
  // Nothing inline as data: the page's own rules (PAGE_HEADERS) allow fonts only as files.
  build: { outDir: resolve('out/web'), emptyOutDir: true, assetsInlineLimit: 0 },
}));
