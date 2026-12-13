import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ensureStockIntegration, sha256Hex, stockPinDrift, type StockRelease } from '../../tools/haStock'

// The stock integration the Python tests run against is a pinned release:
// verified by sha256 before extraction, idempotent, never silently replaced.

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function zipWithManifest(): Uint8Array {
  const dir = mkdtempSync(join(tmpdir(), 'stock-zip-'))
  dirs.push(dir)
  writeFileSync(join(dir, 'manifest.json'), '{"domain":"opendisplay","version":"9.9.9"}')
  writeFileSync(join(dir, '__init__.py'), '')
  execFileSync('zip', ['-q', 'stock.zip', 'manifest.json', '__init__.py'], { cwd: dir })
  return new Uint8Array(readFileSync(join(dir, 'stock.zip')))
}

function cacheDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'stock-cache-'))
  dirs.push(dir)
  return dir
}

describe('ensureStockIntegration', () => {
  it('extracts a verified zip as custom_components/opendisplay and reuses it on the next run', async () => {
    const zip = zipWithManifest()
    const release: StockRelease = { version: '9.9.9', url: 'https://example/stock.zip', sha256: sha256Hex(zip) }
    const fetchImpl = vi.fn(async () => zip)
    const cache = cacheDir()

    const root = await ensureStockIntegration(cache, release, fetchImpl)
    expect(JSON.parse(readFileSync(join(root, 'custom_components/opendisplay/manifest.json'), 'utf8')).version).toBe('9.9.9')
    await ensureStockIntegration(cache, release, fetchImpl)
    expect(fetchImpl).toHaveBeenCalledOnce()
  })

  it('refuses a zip whose sha256 does not match, leaving nothing behind', async () => {
    const zip = zipWithManifest()
    const release: StockRelease = { version: '9.9.9', url: 'https://example/stock.zip', sha256: '0'.repeat(64) }
    const cache = cacheDir()
    await expect(ensureStockIntegration(cache, release, async () => zip)).rejects.toThrow(
      /has sha256 [0-9a-f]{64}, expected 0{64}/,
    )
    expect(existsSync(join(cache, '9.9.9'))).toBe(false)
    expect(readdirSync(cache)).toEqual([])
  })

  it('re-fetches when the extraction on disk is from a different pin', async () => {
    const zip = zipWithManifest()
    const release: StockRelease = { version: '9.9.9', url: 'https://example/stock.zip', sha256: sha256Hex(zip) }
    const cache = cacheDir()
    mkdirSync(join(cache, '9.9.9'), { recursive: true })
    writeFileSync(join(cache, '9.9.9', '.release-sha256'), 'stale\n')
    const fetchImpl = vi.fn(async () => zip)
    await ensureStockIntegration(cache, release, fetchImpl)
    expect(fetchImpl).toHaveBeenCalledOnce()
  })
})

// The pin has to follow upstream: the Marketplace installs the latest stock
// release, so a pin behind it means CI tests something users do not get.
describe('stockPinDrift', () => {
  const pinned: StockRelease = { version: '4.3.0', url: 'https://example/stock.zip', sha256: '' }
  const latestIs = (version: string) => async () =>
    `https://github.com/OpenDisplay/Home_Assistant_Integration/releases/tag/${version}`

  it('is silent while the pin is the latest upstream release', async () => {
    expect(await stockPinDrift(pinned, latestIs('4.3.0'))).toBeNull()
  })

  it('names both versions and the file to change once upstream released', async () => {
    const drift = await stockPinDrift(pinned, latestIs('4.4.0'))
    expect(drift).toContain('4.4.0')
    expect(drift).toContain('4.3.0')
    expect(drift).toContain('tools/haStock.ts')
  })

  it('fails loudly when upstream has no latest release to compare with', async () => {
    const noRelease = async () => 'https://github.com/OpenDisplay/Home_Assistant_Integration/releases'
    await expect(stockPinDrift(pinned, noRelease)).rejects.toThrow(/names no release/)
  })
})
