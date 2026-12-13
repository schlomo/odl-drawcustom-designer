import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { buildThirdPartyMarkdown } from './thirdPartyNotices.ts'
import { resolveGitPrNumber } from './gitRevision.ts'
import { DEV_APP_VERSION, resolveAppVersion } from './version.ts'

/**
 * Assemble the installable Home Assistant integration directory (ADR-019):
 * the Python sources of `custom_components/odl_designer/`, the panel module
 * (`dist-ha-panel/`, `vite.ha.config.ts`) and the UNMODIFIED designer library
 * build (`dist-lib/`) side by side under `frontend/`, plus LICENSE, NOTICE
 * and THIRD_PARTY.md. Nothing is vendored in git; this script is the only
 * way the directory comes to exist — the Python tests run against its output
 * and the release zip (docs/marketplace.md, PR 2) will be made from it.
 *
 * Deterministic: same inputs, same bytes. The cache token is a content hash
 * of the two JS modules, stamped into the panel's library import and into
 * `frontend/build.json` (read by the integration for the panel's `?v=`), so
 * a browser never mixes a cached old library with a new panel. The manifest
 * `version` is stamped to the release version (APP_VERSION); a pull request
 * build names its pull request (`0.0.0+pr.<n>`), so a hand-installed one can
 * be told from a release in Home Assistant. The committed manifest keeps a
 * loader-valid `0.0.0`.
 */

export const INTEGRATION_SOURCE = 'custom_components/odl_designer'
export const OUTPUT_ROOT = 'dist-ha'
export const LIBRARY_FILE = 'odl-drawcustom-designer.js'
export const PANEL_FILE = 'odl-designer-panel.js'
const LIBRARY_IMPORT = `"./${LIBRARY_FILE}"`
const RELEASE_VERSION = /^\d+\.\d+\.\d+$/

export interface AssembleHaOptions {
  repoRoot: string
  distLibDir: string
  panelDir: string
  outRoot: string
  /** The manifest version to stamp ({@link manifestVersion}). */
  version: string
}

/**
 * The manifest version for an APP_VERSION: a release (`X.Y.Z`) stamps
 * itself, whatever else is set. A non-release build (`0.0.0-dev`) gets the
 * loader-valid `0.0.0`, with the pull request it was built for as SemVer
 * build metadata (`0.0.0+pr.213`) when there is one. Anything else is a
 * broken pipeline input and fails.
 */
export function manifestVersion(appVersion: string, pullRequest?: number): string {
  if (appVersion === DEV_APP_VERSION) {
    return pullRequest === undefined ? '0.0.0' : `0.0.0+pr.${pullRequest}`
  }
  if (RELEASE_VERSION.test(appVersion)) return appVersion
  throw new Error(`APP_VERSION ${JSON.stringify(appVersion)} is not a release version (X.Y.Z)`)
}

/**
 * The manifest version of the build this environment describes:
 * `APP_VERSION` from the release pipeline, and on a pull request run GitHub's
 * own `GITHUB_REF_NAME` (`<n>/merge`). Assembling and zipping both read it
 * here, so they cannot disagree.
 */
export function manifestVersionFromEnv(env: Record<string, string | undefined>): string {
  return manifestVersion(
    resolveAppVersion({ envVersion: env.APP_VERSION }),
    resolveGitPrNumber({ githubRefName: env.GITHUB_REF_NAME }),
  )
}

export function cacheToken(library: Uint8Array, panel: Uint8Array): string {
  return createHash('sha256').update(library).update('\0').update(panel).digest('hex').slice(0, 16)
}

/** Point the panel's library import at the token-versioned URL; exactly one import must exist. */
export function versionLibraryImport(panelSource: string, token: string): string {
  const count = panelSource.split(LIBRARY_IMPORT).length - 1
  if (count !== 1) {
    throw new Error(
      `${PANEL_FILE} imports ${LIBRARY_IMPORT} ${count} times, expected exactly once — ` +
        'was the designer library bundled into the panel (vite.ha.config.ts external)?',
    )
  }
  return panelSource.replace(LIBRARY_IMPORT, `"./${LIBRARY_FILE}?v=${token}"`)
}

function requireFile(path: string, hint: string): void {
  if (!existsSync(path)) throw new Error(`${path} not found — ${hint}`)
}

/** Returns the assembled integration directory. */
export function assembleHaIntegration(options: AssembleHaOptions): string {
  const { repoRoot, distLibDir, panelDir, outRoot } = options
  const source = join(repoRoot, INTEGRATION_SOURCE)
  const libraryPath = join(distLibDir, LIBRARY_FILE)
  const panelPath = join(panelDir, PANEL_FILE)
  requireFile(join(source, 'manifest.json'), 'run from the repository root')
  requireFile(libraryPath, 'run `npm run build:lib` first')
  requireFile(panelPath, 'run `vite build --config vite.ha.config.ts` first (`npm run build:ha` does both)')

  const outDir = join(outRoot, INTEGRATION_SOURCE)
  rmSync(outRoot, { recursive: true, force: true })
  cpSync(source, outDir, {
    recursive: true,
    // Build output, Python bytecode, and macOS Finder metadata (.DS_Store) —
    // the last only so a Finder visit cannot fail the zip's dotfile check;
    // any other stray file still reaches the zip tool, which refuses it.
    filter: (path) => !/(^|\/)(__pycache__|frontend|\.DS_Store)(\/|$)|\.pyc$/.test(path.slice(source.length)),
  })

  const library = readFileSync(libraryPath)
  const panel = readFileSync(panelPath)
  const token = cacheToken(library, panel)
  const frontendDir = join(outDir, 'frontend')
  mkdirSync(frontendDir, { recursive: true })
  writeFileSync(join(frontendDir, LIBRARY_FILE), library)
  writeFileSync(join(frontendDir, PANEL_FILE), versionLibraryImport(panel.toString('utf8'), token))
  const { version } = options
  writeFileSync(join(frontendDir, 'build.json'), `${JSON.stringify({ token, version }, null, 2)}\n`)

  const manifestPath = join(outDir, 'manifest.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>
  writeFileSync(manifestPath, `${JSON.stringify({ ...manifest, version }, null, 2)}\n`)

  for (const file of ['LICENSE', 'NOTICE']) cpSync(join(repoRoot, file), join(outDir, file))
  writeFileSync(join(outDir, 'THIRD_PARTY.md'), buildThirdPartyMarkdown(repoRoot))
  return outDir
}

if (import.meta.main) {
  const outDir = assembleHaIntegration({
    repoRoot: '.',
    distLibDir: 'dist-lib',
    panelDir: 'dist-ha-panel',
    outRoot: OUTPUT_ROOT,
    version: manifestVersionFromEnv(process.env),
  })
  console.log(`Assembled the Home Assistant integration at ${outDir}`)
}
