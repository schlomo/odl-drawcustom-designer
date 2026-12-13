import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Fetch the PINNED stock OpenDisplay integration release the companion's
 * tests run against (ADR-019). The zip is verified against the sha256
 * recorded here before anything is extracted; a mismatch fails loudly and
 * leaves no files behind. Idempotent: a matching extraction is reused.
 *
 * Bumping the pin is a deliberate act: change STOCK_RELEASE, run the Python
 * legs, and read what broke in the companion's single coupling module
 * (custom_components/odl_designer/stock.py). The full procedure is in
 * docs/ha-companion.md ("Following stock releases"); `--check-latest`
 * (npm run ha:stock:latest) fails while the pin is not upstream's latest
 * release, which is what the Marketplace installs. `--test-latest`
 * (npm run test:ha:latest) runs the Home Assistant tests against upstream's
 * latest release without moving the pin.
 */

export interface StockRelease {
  version: string
  url: string
  sha256: string
}

export const STOCK_RELEASE: StockRelease = {
  version: '4.3.0',
  url: 'https://github.com/OpenDisplay/Home_Assistant_Integration/releases/download/4.3.0/opendisplay.zip',
  sha256: '3759e157a127c602b1bbc2616319e83a3e4c30bd55b8df68b7a01c523891471f',
}

/** Redirects to `.../releases/tag/<version>` of upstream's latest release. */
export const STOCK_LATEST_URL = 'https://github.com/OpenDisplay/Home_Assistant_Integration/releases/latest'

export const STOCK_CACHE_DIR = '.cache/ha-stock'
const MARKER = '.release-sha256'

/** `<cacheDir>/<version>` — put on sys.path, it provides `custom_components/opendisplay`. */
export function stockRoot(cacheDir: string, release: StockRelease): string {
  return join(cacheDir, release.version)
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export type FetchBytes = (url: string) => Promise<Uint8Array>

async function fetchBytes(url: string): Promise<Uint8Array> {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`GET ${url} answered HTTP ${response.status}`)
  return new Uint8Array(await response.arrayBuffer())
}

function requireCommand(name: string): void {
  try {
    execFileSync('sh', ['-c', `command -v ${name}`], { stdio: 'ignore' })
  } catch {
    throw new Error(`\`${name}\` not found on PATH — needed to extract the stock integration zip`)
  }
}

/** Download, verify and extract the stock release; returns the sys.path root. */
export async function ensureStockIntegration(
  cacheDir: string,
  release: StockRelease = STOCK_RELEASE,
  fetchImpl: FetchBytes = fetchBytes,
): Promise<string> {
  const root = stockRoot(cacheDir, release)
  const marker = join(root, MARKER)
  if (existsSync(marker) && readFileSync(marker, 'utf8').trim() === release.sha256) return root

  const bytes = await fetchImpl(release.url)
  const actual = sha256Hex(bytes)
  if (actual !== release.sha256) {
    throw new Error(
      `stock integration ${release.version} from ${release.url} has sha256 ${actual}, ` +
        `expected ${release.sha256} — refusing to use it`,
    )
  }

  requireCommand('unzip')
  mkdirSync(cacheDir, { recursive: true })
  // Staged next to the target so the final rename never crosses filesystems.
  const staging = mkdtempSync(join(cacheDir, '.staging-'))
  try {
    const zipPath = join(staging, 'opendisplay.zip')
    writeFileSync(zipPath, bytes)
    const integrationDir = join(staging, 'root', 'custom_components', 'opendisplay')
    mkdirSync(integrationDir, { recursive: true })
    execFileSync('unzip', ['-q', zipPath, '-d', integrationDir])
    if (!existsSync(join(integrationDir, 'manifest.json'))) {
      throw new Error(`${release.url} has no manifest.json at its root`)
    }
    writeFileSync(join(staging, 'root', MARKER), `${release.sha256}\n`)
    rmSync(root, { recursive: true, force: true })
    renameSync(join(staging, 'root'), root)
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
  return root
}

export type ResolveUrl = (url: string) => Promise<string>

/** Where `url` ends up after its redirects. */
export async function resolveUrl(url: string): Promise<string> {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`GET ${url} answered HTTP ${response.status}`)
  return response.url
}

/** Upstream tagged `v3.0.1` once and `3.0.2` next: the same version scheme. */
function withoutTagPrefix(tag: string): string {
  return tag.replace(/^v(?=\d)/, '')
}

/** The version of upstream's latest release: the one a new user installs. */
export async function latestStockVersion(resolve: ResolveUrl = resolveUrl): Promise<string> {
  return (await latestStockRelease(resolve)).version
}

/** Upstream's latest release: its version, and the tag its download URL carries. */
export async function latestStockRelease(
  resolve: ResolveUrl = resolveUrl,
): Promise<{ version: string; url: string }> {
  const resolved = await resolve(STOCK_LATEST_URL)
  const tag = /\/releases\/tag\/([^/?#]+)$/.exec(resolved)?.[1]
  if (!tag) throw new Error(`${STOCK_LATEST_URL} led to ${resolved}, which names no release`)
  return {
    version: withoutTagPrefix(tag),
    url: `https://github.com/OpenDisplay/Home_Assistant_Integration/releases/download/${tag}/opendisplay.zip`,
  }
}

/**
 * Fetch and extract upstream's latest release next to the pinned one.
 * Nothing vouches for an unpinned release but the download itself: the sha256
 * recorded beside the extraction is the one just computed, and is printed so
 * a later pin can be compared with it.
 */
export async function ensureLatestStockIntegration(
  cacheDir: string,
  resolve: ResolveUrl = resolveUrl,
  fetchImpl: FetchBytes = fetchBytes,
): Promise<StockRelease & { root: string }> {
  const latest = await latestStockRelease(resolve)
  const bytes = await fetchImpl(latest.url)
  const release = { ...latest, sha256: sha256Hex(bytes) }
  const root = await ensureStockIntegration(cacheDir, release, async () => bytes)
  return { ...release, root }
}

/** Runs the Home Assistant tests against the stock release `version`; returns their exit code. */
export type RunHaTests = (version: string) => number

/** The environment variable ha/tests/conftest.py reads the stock version from, instead of the pin. */
export const STOCK_VERSION_ENV = 'HA_STOCK_VERSION'

function runHaTests(version: string): number {
  const result = spawnSync('uv', ['run', '--directory', 'ha', '--locked', '--group', 'dev', 'pytest'], {
    stdio: 'inherit',
    env: { ...process.env, [STOCK_VERSION_ENV]: version },
  })
  if (result.error) throw result.error
  return result.status ?? 1
}

/**
 * `--test-latest`: does the companion pass its Home Assistant tests beside
 * upstream's latest release? While the pin is the latest release there is
 * nothing to run: every pull request already tests it.
 */
export async function testLatest(
  cacheDir: string = STOCK_CACHE_DIR,
  pinned: StockRelease = STOCK_RELEASE,
  resolve: ResolveUrl = resolveUrl,
  fetchImpl: FetchBytes = fetchBytes,
  run: RunHaTests = runHaTests,
  report: Pick<Console, 'log' | 'error'> = console,
): Promise<number> {
  const { version } = await latestStockRelease(resolve)
  if (version === withoutTagPrefix(pinned.version)) {
    report.log(`Stock OpenDisplay ${version} is the pinned release: the pull request tests already cover it`)
    return 0
  }
  const latest = await ensureLatestStockIntegration(cacheDir, resolve, fetchImpl)
  report.log(`Testing beside stock OpenDisplay ${latest.version} (unpinned, sha256 ${latest.sha256}) at ${latest.root}`)
  const status = run(latest.version)
  if (status === 0) {
    report.log(`The companion passes its Home Assistant tests beside stock OpenDisplay ${latest.version}`)
  } else {
    report.error(
      `The companion FAILS its Home Assistant tests beside stock OpenDisplay ${latest.version}, ` +
        `which new users install; the pin is ${pinned.version} (docs/ha-companion.md, "Following stock releases")`,
    )
  }
  return status
}

/** What to do about a pin that is not upstream's latest release, or null when it is. */
export async function stockPinDrift(
  release: StockRelease = STOCK_RELEASE,
  resolve: ResolveUrl = resolveUrl,
): Promise<string | null> {
  const latest = await latestStockVersion(resolve)
  if (latest === withoutTagPrefix(release.version)) return null
  return (
    `stock OpenDisplay ${latest} is the latest release, but the companion is tested against ` +
    `${release.version}: bump STOCK_RELEASE in tools/haStock.ts (docs/ha-companion.md, "Following stock releases")`
  )
}

/** `--check-latest`: report on the pin and return the process exit code. */
export async function checkLatest(
  release: StockRelease = STOCK_RELEASE,
  resolve: ResolveUrl = resolveUrl,
  report: Pick<Console, 'log' | 'error'> = console,
): Promise<number> {
  const drift = await stockPinDrift(release, resolve)
  if (drift) {
    report.error(drift)
    return 1
  }
  report.log(`Stock OpenDisplay ${release.version} is the latest release`)
  return 0
}

if (import.meta.main && process.argv.includes('--check-latest')) {
  process.exitCode = await checkLatest()
} else if (import.meta.main && process.argv.includes('--test-latest')) {
  process.exitCode = await testLatest()
} else if (import.meta.main) {
  const root = await ensureStockIntegration(STOCK_CACHE_DIR)
  console.log(`Stock OpenDisplay ${STOCK_RELEASE.version} ready at ${root}`)
}
