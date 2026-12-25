import react from '@vitejs/plugin-react';
import { externalizeDepsPlugin, defineConfig } from 'electron-vite';
import { resolve } from 'node:path';

/** Only in the finished app: the development server needs inline scripts. */
const contentPolicy = {
  name: 'content-policy',
  apply: 'build' as const,
  transformIndexHtml: () => [
    {
      tag: 'meta',
      attrs: { 'http-equiv': 'Content-Security-Policy', content: "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'none'; base-uri 'none'; form-action 'none'" },
      injectTo: 'head-prepend' as const,
    },
  ],
};

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    build: { rollupOptions: { input: { index: resolve('src/desktop/main.ts') } } },
  },
  preload: {
    // Also holds tools.cjs, the small program that gives AI tools access to the team. It runs
    // outside the app, so it is one file without packages.
    plugins: [externalizeDepsPlugin()],
    build: { rollupOptions: { input: { index: resolve('src/desktop/preload.ts'), tools: resolve('src/desktop/tools.ts') }, output: { format: 'cjs', entryFileNames: '[name].cjs' } } },
  },
  renderer: {
    root: resolve('src/desktop/renderer'),
    plugins: [react(), contentPolicy],
    // Not even look for PostCSS settings: on Windows the search finds those of the other app in this repository.
    css: { postcss: {} },
    build: { rollupOptions: { input: { index: resolve('src/desktop/renderer/index.html') } } },
  },
});
