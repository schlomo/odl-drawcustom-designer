import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  checkLatest,
  ensureLatestStockIntegration,
  ensureStockIntegration,
  resolveUrl,
  sha256Hex,
  STOCK_LATEST_URL,
  stockPinDrift,
  testLatest,
  type StockRelease,
} from '../../tools/haStock'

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

  it('reads a v-prefixed upstream tag as the same version, as upstream has tagged both ways', async () => {
    expect(await stockPinDrift(pinned, latestIs('v4.3.0'))).toBeNull()
    expect(await stockPinDrift(pinned, latestIs('v4.4.0'))).toContain('4.4.0 is the latest release')
  })

  it('fails loudly when upstream has no latest release to compare with', async () => {
    const noRelease = async () => 'https://github.com/OpenDisplay/Home_Assistant_Integration/releases'
    await expect(stockPinDrift(pinned, noRelease)).rejects.toThrow(/names no release/)
  })
})

describe('checkLatest (--check-latest)', () => {
  const pinned: StockRelease = { version: '4.3.0', url: 'https://example/stock.zip', sha256: '' }
  const latestIs = (version: string) => async () =>
    `https://github.com/OpenDisplay/Home_Assistant_Integration/releases/tag/${version}`

  it('exits 0 and says so while the pin is the latest release', async () => {
    const report = { log: vi.fn(), error: vi.fn() }
    expect(await checkLatest(pinned, latestIs('4.3.0'), report)).toBe(0)
    expect(report.log).toHaveBeenCalledWith('Stock OpenDisplay 4.3.0 is the latest release')
    expect(report.error).not.toHaveBeenCalled()
  })

  it('exits 1 with the bump instruction on stderr once upstream is newer', async () => {
    const report = { log: vi.fn(), error: vi.fn() }
    expect(await checkLatest(pinned, latestIs('4.4.0'), report)).toBe(1)
    expect(report.error).toHaveBeenCalledWith(expect.stringContaining('4.4.0'))
    expect(report.log).not.toHaveBeenCalled()
  })
})

describe('testLatest (--test-latest)', () => {
  const pinned: StockRelease = { version: '4.3.0', url: 'https://example/stock.zip', sha256: '0'.repeat(64) }
  const latestIs = (tag: string) => async () =>
    `https://github.com/OpenDisplay/Home_Assistant_Integration/releases/tag/${tag}`

  it('runs nothing while the pin is the latest release', async () => {
    const run = vi.fn(() => 0)
    const fetchImpl = vi.fn(async () => zipWithManifest())
    const report = { log: vi.fn(), error: vi.fn() }
    expect(await testLatest(cacheDir(), pinned, latestIs('4.3.0'), fetchImpl, run, report)).toBe(0)
    expect(run).not.toHaveBeenCalled()
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(report.log.mock.calls[0][0]).toMatch(/4\.3\.0 is the pinned release/)
  })

  it('extracts a newer upstream release beside the pin and runs the tests against it', async () => {
    const zip = zipWithManifest()
    const fetched: string[] = []
    const cache = cacheDir()
    const run = vi.fn(() => 0)
    const report = { log: vi.fn(), error: vi.fn() }
    const resolve = vi.fn(latestIs('v4.4.0'))
    const status = await testLatest(
      cache,
      pinned,
      resolve,
      async (url) => {
        fetched.push(url)
        return zip
      },
      run,
      report,
    )
    expect(status).toBe(0)
    expect(fetched).toEqual([
      'https://github.com/OpenDisplay/Home_Assistant_Integration/releases/download/v4.4.0/opendisplay.zip',
    ])
    expect(resolve).toHaveBeenCalledOnce()
    expect(run).toHaveBeenCalledWith('4.4.0')
    expect(existsSync(join(cache, '4.4.0/custom_components/opendisplay/manifest.json'))).toBe(true)
    expect(report.error).not.toHaveBeenCalled()
  })

  it('passes a test failure on, naming the release users install and the pin', async () => {
    const zip = zipWithManifest()
    const report = { log: vi.fn(), error: vi.fn() }
    const status = await testLatest(cacheDir(), pinned, latestIs('4.4.0'), async () => zip, () => 3, report)
    expect(status).toBe(3)
    expect(report.error.mock.calls[0][0]).toMatch(/FAILS.*4\.4\.0.*pin is 4\.3\.0/)
  })

  it('records the sha256 of what it downloaded, since nothing pins it', async () => {
    const zip = zipWithManifest()
    const latest = await ensureLatestStockIntegration(
      cacheDir(),
      { version: '4.4.0', url: 'https://example/opendisplay.zip' },
      async () => zip,
    )
    expect(latest.sha256).toBe(sha256Hex(zip))
    expect(latest.version).toBe('4.4.0')
  })
})

describe('resolveUrl', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('answers where the redirects of the latest-release URL lead', async () => {
    const landed = 'https://github.com/OpenDisplay/Home_Assistant_Integration/releases/tag/4.3.0'
    const fetchStub = vi.fn(async () => ({ ok: true, status: 200, url: landed }))
    vi.stubGlobal('fetch', fetchStub)
    expect(await resolveUrl(STOCK_LATEST_URL)).toBe(landed)
    expect(fetchStub).toHaveBeenCalledWith(STOCK_LATEST_URL)
  })

  it('fails naming the URL and the status when upstream does not answer', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 503, url: STOCK_LATEST_URL })))
    await expect(resolveUrl(STOCK_LATEST_URL)).rejects.toThrow(`GET ${STOCK_LATEST_URL} answered HTTP 503`)
  })
})
