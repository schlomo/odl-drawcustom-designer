import { execFileSync } from 'node:child_process'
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
 * (custom_components/odl_designer/stock.py).
 */

export interface StockRelease {
  version: string
  url: string
  sha256: string
}

export const STOCK_RELEASE: StockRelease = {
  version: '4.0.0',
  url: 'https://github.com/OpenDisplay/Home_Assistant_Integration/releases/download/4.0.0/opendisplay.zip',
  sha256: '7ceb4792ae2d576fb78ceb5f129e8622643cdc6ea18bd116da9a10b574e7abcc',
}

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

if (import.meta.main) {
  const root = await ensureStockIntegration(STOCK_CACHE_DIR)
  console.log(`Stock OpenDisplay ${STOCK_RELEASE.version} ready at ${root}`)
}
