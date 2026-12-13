import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildIntegrationZip, INTEGRATION_ZIP, zipEntries } from '../../tools/haIntegrationZip'

// The release zip is what Home Assistant's Marketplace (and HACS) downloads
// for `zip_release: true` and extracts INTO `custom_components/odl_designer/`
// — so the integration's files sit at the zip root, exactly as in stock
// OpenDisplay's `opendisplay.zip`. Re-running a release job compares the
// zip's checksum with the one already on the release, so the zip must be
// byte-reproducible: same files, same bytes, on any machine.

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

const FILES: Record<string, string> = {
  '__init__.py': '"""Visual Designer for OpenDisplay."""\n',
  'manifest.json': `${JSON.stringify({ domain: 'odl_designer', name: 'Visual Designer for OpenDisplay', version: '3.4.5' }, null, 2)}\n`,
  'translations/en.json': '{}\n',
  'brand/icon.png': 'PNG-ICON',
  'frontend/build.json': `${JSON.stringify({ token: '0123456789abcdef', version: '3.4.5' }, null, 2)}\n`,
  'frontend/odl-designer-panel.js': 'import "./odl-drawcustom-designer.js?v=0123456789abcdef"\n',
  'frontend/odl-drawcustom-designer.js': 'export const mount = () => {}\n'.repeat(500),
  LICENSE: 'Apache License\n',
  NOTICE: 'NOTICE\n',
  'THIRD_PARTY.md': '| yaml |\n',
}

function integrationDir(files: Record<string, string> = FILES): string {
  const dir = join(tempDir('ha-zip-src-'), 'odl_designer')
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true })
    writeFileSync(join(dir, name), content)
  }
  return dir
}

function build(dir: string, version = '3.4.5') {
  const outDir = tempDir('ha-zip-out-')
  return buildIntegrationZip({ integrationDir: dir, outDir, version })
}

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function tree(root: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path)
      else out[relative(root, path)] = readFileSync(path, 'utf8')
    }
  }
  walk(root)
  return out
}

/** Central directory records, read straight from the bytes (no zip library in the loop). */
function centralDirectory(zip: Buffer) {
  const eocd = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  expect(eocd).toBeGreaterThan(0)
  const count = zip.readUInt16LE(eocd + 10)
  let offset = zip.readUInt32LE(eocd + 16)
  const records = []
  for (let i = 0; i < count; i++) {
    expect(zip.readUInt32LE(offset)).toBe(0x02014b50)
    const nameLength = zip.readUInt16LE(offset + 28)
    const extraLength = zip.readUInt16LE(offset + 30)
    const commentLength = zip.readUInt16LE(offset + 32)
    records.push({
      madeBy: zip.readUInt16LE(offset + 4),
      time: zip.readUInt16LE(offset + 12),
      date: zip.readUInt16LE(offset + 14),
      extraLength,
      unixMode: zip.readUInt32LE(offset + 38) >>> 16,
      name: zip.toString('utf8', offset + 46, offset + 46 + nameLength),
    })
    offset += 46 + nameLength + extraLength + commentLength
  }
  return records
}

describe('buildIntegrationZip', () => {
  it('puts the integration files at the zip root and extracts to exactly the assembled directory', () => {
    const dir = integrationDir()
    const { zipPath } = build(dir)
    expect(zipPath.endsWith(`/${INTEGRATION_ZIP}`)).toBe(true)
    const target = tempDir('ha-zip-extract-')
    execFileSync('unzip', ['-q', zipPath, '-d', target])
    expect(tree(target)).toEqual(tree(dir))
  })

  it('lists sorted, relative entries that cannot escape the extraction directory', () => {
    const names = centralDirectory(readFileSync(build(integrationDir()).zipPath)).map((r) => r.name)
    expect(names).toEqual(Object.keys(FILES).sort())
    for (const name of names) {
      expect(name.startsWith('/') || name.split('/').includes('..') || name.includes('\\'), name).toBe(false)
    }
  })

  it('is byte-reproducible: the same files give the same bytes whatever their mtimes and modes', () => {
    const first = integrationDir()
    const second = integrationDir()
    utimesSync(join(second, 'manifest.json'), new Date('2001-02-03T04:05:06Z'), new Date('2001-02-03T04:05:06Z'))
    chmodSync(join(second, '__init__.py'), 0o755)
    expect(sha256(build(second).zipPath)).toBe(sha256(build(first).zipPath))
  })

  it('records fixed metadata only: 1980-01-01 timestamps, Unix 0644 files, no extra fields', () => {
    for (const record of centralDirectory(readFileSync(build(integrationDir()).zipPath))) {
      expect(record).toMatchObject({ madeBy: (3 << 8) | 20, time: 0, date: (0 << 9) | (1 << 5) | 1, extraLength: 0, unixMode: 0o100644 })
    }
  })

  // The digest is the cross-platform proof: this exact value must come out on
  // the maintainer's macOS laptop and on CI's Linux runner alike.
  it('produces the same bytes on every machine (golden digest)', () => {
    const zip = zipEntries([
      { name: 'b.txt', data: new TextEncoder().encode('bravo\n'.repeat(100)) },
      { name: 'a/c.json', data: new TextEncoder().encode('{"charlie": true}\n') },
    ])
    expect(createHash('sha256').update(zip).digest('hex')).toBe(GOLDEN_SHA256)
  })

  it('writes a `shasum -a 256 -c` checksum file next to the zip', () => {
    const { zipPath, checksumPath } = build(integrationDir())
    expect(checksumPath).toBe(`${zipPath}.sha256`)
    expect(readFileSync(checksumPath, 'utf8')).toBe(`${sha256(zipPath)}  ${INTEGRATION_ZIP}\n`)
    execFileSync('shasum', ['-a', '256', '-c', `${INTEGRATION_ZIP}.sha256`], { cwd: dirname(zipPath), stdio: 'ignore' })
  })

  it('refuses a manifest or build record that is not stamped with the release version', () => {
    expect(() => build(integrationDir(), '3.4.6')).toThrow(/manifest\.json.*3\.4\.5.*3\.4\.6/)
    const stale = integrationDir({ ...FILES, 'frontend/build.json': JSON.stringify({ token: 'x', version: '1.0.0' }) })
    expect(() => build(stale)).toThrow(/build\.json.*1\.0\.0/)
  })

  it('refuses an integration that misses a file the install needs', () => {
    for (const missing of ['manifest.json', 'brand/icon.png', 'LICENSE', 'NOTICE', 'THIRD_PARTY.md', 'frontend/odl-designer-panel.js', 'frontend/odl-drawcustom-designer.js']) {
      const files = { ...FILES }
      delete files[missing]
      expect(() => build(integrationDir(files)), missing).toThrow(new RegExp(missing.replace('.', '\\.')))
    }
  })

  it('refuses development leftovers instead of shipping them', () => {
    for (const leftover of ['__pycache__/const.cpython-314.pyc', 'stock.pyc', 'frontend/odl-designer-panel.js.map', '.DS_Store', 'brand/.hidden']) {
      expect(() => build(integrationDir({ ...FILES, [leftover]: 'x' })), leftover).toThrow(/development leftover/)
    }
  })

  it('refuses symlinks — the zip carries regular files only', () => {
    const dir = integrationDir()
    symlinkSync(join(dir, 'LICENSE'), join(dir, 'LICENSE.link'))
    expect(() => build(dir)).toThrow(/LICENSE\.link.*not a regular file/)
  })

  it('leaves the source directory untouched', () => {
    const dir = integrationDir()
    const before = statSync(join(dir, 'manifest.json')).mtimeMs
    build(dir)
    expect(tree(dir)).toEqual(FILES)
    expect(statSync(join(dir, 'manifest.json')).mtimeMs).toBe(before)
  })
})

// Changes only when the writer's bytes change: a deliberate format change or
// a `pako` upgrade that compresses differently. Then re-measure it (the
// failure prints the new digest), commit it, and let CI's Linux run confirm.
const GOLDEN_SHA256 = '34276cf9b4b5702bbd0132640d7148420812b95ce7116ad91746a3aca5c6143d'
