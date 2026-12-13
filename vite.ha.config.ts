import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import { buildDefines } from './tools/buildDefines.ts'

/**
 * Home Assistant panel build (ADR-019): `src/ha-panel/panel.ts` into ONE ESM
 * module, `dist-ha-panel/odl-designer-panel.js`. The designer library is NOT
 * bundled in: the panel's `../embed/index.ts` import is left external and
 * rewritten to `./odl-drawcustom-designer.js` — the unmodified `npm run
 * build:lib` output that tools/assembleHaIntegration.ts places next to it.
 * One library build, shipped to npm, Pages and Home Assistant alike.
 */
const EMBED_ENTRY = resolve(import.meta.dirname, 'src/embed/index.ts')
export const LIBRARY_IMPORT = './odl-drawcustom-designer.js'

export default defineConfig({
  define: {
    ...buildDefines(),
    'process.env.NODE_ENV': JSON.stringify('production'),
  },
  publicDir: false,
  build: {
    outDir: 'dist-ha-panel',
    emptyOutDir: true,
    minify: false,
    lib: {
      entry: 'src/ha-panel/panel.ts',
      formats: ['es'],
      fileName: () => 'odl-designer-panel.js',
    },
    rollupOptions: {
      external: (id) => resolve(id) === EMBED_ENTRY,
      output: {
        codeSplitting: false,
        paths: () => LIBRARY_IMPORT,
      },
    },
  },
})
