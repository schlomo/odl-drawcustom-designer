import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, posix, relative, sep } from 'node:path'
import { crc32 } from 'node:zlib'
import { deflateRaw } from 'pako'
import { INTEGRATION_SOURCE, manifestVersion, OUTPUT_ROOT } from './assembleHaIntegration.ts'
import { writeChecksumFile } from './releaseChecksum.ts'
import { resolveAppVersion } from './version.ts'

/**
 * Zip the assembled Home Assistant integration (`dist-ha/custom_components/
 * odl_designer/`, tools/assembleHaIntegration.ts) into `odl_designer.zip`,
 * the release asset `hacs.json` names (`zip_release: true`). Home
 * Assistant's Marketplace and HACS extract that asset INTO
 * `custom_components/odl_designer/`, so the integration's files sit at the
 * zip root — the layout of stock OpenDisplay's own `opendisplay.zip`.
 *
 * Byte-reproducible, because a re-run of the release job compares this
 * zip's checksum with the one already on the release (docs/releasing.md):
 * entries sorted by name, every timestamp 1980-01-01 00:00 (the DOS
 * epoch), every file Unix 0644, no extra fields, no directory entries, and
 * deflate by pako — pure JavaScript, so the compressed bytes do not depend
 * on the platform's native zlib (Node's bundled zlib picks SIMD code paths
 * per CPU). No `zip` binary: Info-ZIP writes host-specific extra fields and
 * the macOS and Linux builds differ.
 */

export const INTEGRATION_ZIP = 'odl_designer.zip'

/** What an install cannot work without: the loader, the panel, the attribution, the brand. */
export const REQUIRED_FILES = [
  'manifest.json',
  'brand/icon.png',
  'frontend/build.json',
  'frontend/odl-designer-panel.js',
  'frontend/odl-drawcustom-designer.js',
  'LICENSE',
  'NOTICE',
  'THIRD_PARTY.md',
] as const

const LEFTOVER = /(^|\/)(__pycache__|\.[^/]*)(\/|$)|\.(pyc|map)$/

export interface ZipEntry {
  /** Forward-slash path relative to the zip root. */
  name: string
  data: Uint8Array
}

const DOS_DATE_1980_01_01 = (0 << 9) | (1 << 5) | 1
const VERSION_NEEDED = 20
const MADE_BY_UNIX = (3 << 8) | VERSION_NEEDED
const UTF8_NAMES = 0x0800
const DEFLATE = 8
const FILE_MODE = 0o100644

/** A zip of `entries`, sorted by name; pure, so its bytes depend on nothing else. */
export function zipEntries(entries: ZipEntry[]): Uint8Array {
  const sorted = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  const local: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const { name, data } of sorted) {
    const nameBytes = Buffer.from(name, 'utf8')
    const compressed = deflateRaw(data, { level: 9 })
    const crc = crc32(data)

    const header = Buffer.alloc(30)
    header.writeUInt32LE(0x04034b50, 0)
    header.writeUInt16LE(VERSION_NEEDED, 4)
    header.writeUInt16LE(UTF8_NAMES, 6)
    header.writeUInt16LE(DEFLATE, 8)
    header.writeUInt16LE(0, 10)
    header.writeUInt16LE(DOS_DATE_1980_01_01, 12)
    header.writeUInt32LE(crc, 14)
    header.writeUInt32LE(compressed.length, 18)
    header.writeUInt32LE(data.length, 22)
    header.writeUInt16LE(nameBytes.length, 26)
    header.writeUInt16LE(0, 28)

    const record = Buffer.alloc(46)
    record.writeUInt32LE(0x02014b50, 0)
    record.writeUInt16LE(MADE_BY_UNIX, 4)
    record.writeUInt16LE(VERSION_NEEDED, 6)
    record.writeUInt16LE(UTF8_NAMES, 8)
    record.writeUInt16LE(DEFLATE, 10)
    record.writeUInt16LE(0, 12)
    record.writeUInt16LE(DOS_DATE_1980_01_01, 14)
    record.writeUInt32LE(crc, 16)
    record.writeUInt32LE(compressed.length, 20)
    record.writeUInt32LE(data.length, 24)
    record.writeUInt16LE(nameBytes.length, 28)
    // extra field, comment, disk number, internal attributes: all zero
    record.writeUInt32LE((FILE_MODE << 16) >>> 0, 38)
    record.writeUInt32LE(offset, 42)

    local.push(header, nameBytes, Buffer.from(compressed))
    central.push(record, nameBytes)
    offset += header.length + nameBytes.length + compressed.length
  }
  const centralBytes = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(sorted.length, 8)
  end.writeUInt16LE(sorted.length, 10)
  end.writeUInt32LE(centralBytes.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...local, centralBytes, end])
}

/** Every regular file under `dir`, as zip entries; anything else, or a development leftover, fails. */
export function collectEntries(dir: string): ZipEntry[] {
  const entries: ZipEntry[] = []
  const walk = (current: string) => {
    for (const name of readdirSync(current)) {
      const path = join(current, name)
      const entryName = relative(dir, path).split(sep).join(posix.sep)
      if (LEFTOVER.test(entryName)) {
        throw new Error(`${path} is a development leftover — refusing to ship it in ${INTEGRATION_ZIP}`)
      }
      const stat = lstatSync(path)
      if (stat.isDirectory()) walk(path)
      else if (stat.isFile()) entries.push({ name: entryName, data: readFileSync(path) })
      else throw new Error(`${path} is not a regular file — ${INTEGRATION_ZIP} carries regular files only`)
    }
  }
  walk(dir)
  return entries
}

function requireStamped(entries: Map<string, Uint8Array>, file: string, version: string): void {
  const stamped = (JSON.parse(Buffer.from(entries.get(file)!).toString('utf8')) as { version?: unknown }).version
  if (stamped !== version) {
    throw new Error(`${file} says version ${JSON.stringify(stamped)}, the release is ${version} — reassemble at that version`)
  }
}

export interface BuildIntegrationZipOptions {
  /** The assembled integration directory (its contents become the zip root). */
  integrationDir: string
  outDir: string
  /** The manifest version the zip must carry: the release version without `v`. */
  version: string
}

/** Writes `<outDir>/odl_designer.zip` and its `.sha256`; returns both paths. */
export function buildIntegrationZip(options: BuildIntegrationZipOptions): { zipPath: string; checksumPath: string } {
  const { integrationDir, outDir, version } = options
  const entries = collectEntries(integrationDir)
  const byName = new Map(entries.map((entry) => [entry.name, entry.data]))
  for (const file of REQUIRED_FILES) {
    if (!byName.has(file)) throw new Error(`${join(integrationDir, file)} is missing — run \`npm run build:ha\``)
  }
  requireStamped(byName, 'manifest.json', version)
  requireStamped(byName, 'frontend/build.json', version)

  mkdirSync(outDir, { recursive: true })
  const zipPath = join(outDir, INTEGRATION_ZIP)
  writeFileSync(zipPath, zipEntries(entries))
  return { zipPath, checksumPath: writeChecksumFile(zipPath) }
}

if (import.meta.main) {
  const { zipPath, checksumPath } = buildIntegrationZip({
    integrationDir: join(OUTPUT_ROOT, INTEGRATION_SOURCE),
    outDir: OUTPUT_ROOT,
    version: manifestVersion(resolveAppVersion({ envVersion: process.env.APP_VERSION })),
  })
  console.log(`Zipped the Home Assistant integration into ${zipPath}: ${readFileSync(checksumPath, 'utf8').trim()}`)
}
