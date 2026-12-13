import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  assembleHaIntegration,
  cacheToken,
  INTEGRATION_SOURCE,
  manifestVersion,
  manifestVersionFromEnv,
  versionLibraryImport,
} from '../../tools/assembleHaIntegration'
import { buildIntegrationZip } from '../../tools/haIntegrationZip'

// The assembled directory is what the Python tests import and what the
// release zip (PR 2) will contain: source + panel + unmodified library,
// deterministic, version-stamped, with a cache token both JS modules agree on.

const REPO_ROOT = join(import.meta.dirname, '../..')
const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function builds(panelSource = 'import { mount } from "./odl-drawcustom-designer.js";\nmount()\n') {
  const root = mkdtempSync(join(tmpdir(), 'assemble-ha-'))
  dirs.push(root)
  const distLibDir = join(root, 'dist-lib')
  const panelDir = join(root, 'dist-ha-panel')
  mkdirSync(distLibDir)
  mkdirSync(panelDir)
  writeFileSync(join(distLibDir, 'odl-drawcustom-designer.js'), 'export const mount = () => {}\n')
  writeFileSync(join(panelDir, 'odl-designer-panel.js'), panelSource)
  return { root, distLibDir, panelDir, outRoot: join(root, 'dist-ha') }
}

function assemble(version: string, input = builds()) {
  const outDir = assembleHaIntegration({ repoRoot: REPO_ROOT, version, ...input })
  return { outDir, input }
}

describe('assembleHaIntegration', () => {
  it('ships the Python sources, both JS modules, the build record and the licence files', () => {
    const { outDir } = assemble('1.2.3')
    expect(outDir.endsWith(INTEGRATION_SOURCE)).toBe(true)
    for (const file of ['__init__.py', 'stock.py', 'manifest.json', 'translations/en.json', 'LICENSE', 'NOTICE', 'THIRD_PARTY.md']) {
      expect(existsSync(join(outDir, file)), file).toBe(true)
    }
    expect(readdirSync(join(outDir, 'frontend')).sort()).toEqual(['build.json', 'odl-designer-panel.js', 'odl-drawcustom-designer.js'])
    expect(readFileSync(join(outDir, 'frontend/odl-drawcustom-designer.js'), 'utf8')).toBe('export const mount = () => {}\n')
    expect(readFileSync(join(outDir, 'THIRD_PARTY.md'), 'utf8')).toContain('| yaml |')
  })

  it('stamps the release version into the manifest and a token both modules agree on', () => {
    const { outDir } = assemble('1.2.3')
    expect(JSON.parse(readFileSync(join(outDir, 'manifest.json'), 'utf8')).version).toBe('1.2.3')
    const build = JSON.parse(readFileSync(join(outDir, 'frontend/build.json'), 'utf8'))
    expect(build).toEqual({ token: expect.stringMatching(/^[0-9a-f]{16}$/), version: '1.2.3' })
    expect(readFileSync(join(outDir, 'frontend/odl-designer-panel.js'), 'utf8')).toContain(
      `from "./odl-drawcustom-designer.js?v=${build.token}"`,
    )
  })

  it('stamps a pull request build so it can be told from a release once installed', () => {
    const { outDir, input } = assemble('0.0.0+pr.213')
    expect(JSON.parse(readFileSync(join(outDir, 'manifest.json'), 'utf8')).version).toBe('0.0.0+pr.213')
    expect(JSON.parse(readFileSync(join(outDir, 'frontend/build.json'), 'utf8')).version).toBe('0.0.0+pr.213')
    expect(() =>
      buildIntegrationZip({ integrationDir: outDir, outDir: input.outRoot, version: '0.0.0+pr.213' }),
    ).not.toThrow()
  })

  it('is deterministic: the same inputs give the same bytes', () => {
    const input = builds()
    const read = (dir: string) => ['manifest.json', 'frontend/build.json', 'frontend/odl-designer-panel.js'].map((f) => readFileSync(join(dir, f), 'utf8'))
    const first = read(assemble('1.2.3', input).outDir)
    expect(read(assemble('1.2.3', input).outDir)).toEqual(first)
  })

  // A Finder visit drops .DS_Store files into the source tree on macOS; they
  // must not reach the assembled directory, whose zip refuses dotfiles.
  it('leaves macOS Finder metadata behind, so the release zip still builds', () => {
    const source = join(REPO_ROOT, INTEGRATION_SOURCE)
    const junk = [join(source, '.DS_Store'), join(source, 'brand', '.DS_Store')]
    const planted = junk.filter((path) => !existsSync(path))
    try {
      for (const path of planted) writeFileSync(path, 'Bud1')
      const { outDir, input } = assemble('1.2.3')
      expect(existsSync(join(outDir, '.DS_Store'))).toBe(false)
      expect(existsSync(join(outDir, 'brand', '.DS_Store'))).toBe(false)
      expect(() => buildIntegrationZip({ integrationDir: outDir, outDir: input.outRoot, version: '1.2.3' })).not.toThrow()
    } finally {
      for (const path of planted) rmSync(path, { force: true })
    }
  })

  it('fails loudly without the builds it assembles', () => {
    const input = builds()
    rmSync(join(input.distLibDir, 'odl-drawcustom-designer.js'))
    expect(() => assemble('1.2.3', input)).toThrow(/build:lib/)
  })
})

describe('manifestVersion', () => {
  it('stamps releases, gives dev builds a loader-valid 0.0.0 and refuses anything else', () => {
    expect(manifestVersion('3.4.5')).toBe('3.4.5')
    expect(manifestVersion('0.0.0-dev')).toBe('0.0.0')
    expect(() => manifestVersion('v3.4.5')).toThrow(/not a release version/)
  })

  it('names the pull request in a non-release build, and never touches a release', () => {
    expect(manifestVersion('0.0.0-dev', '213')).toBe('0.0.0+pr.213')
    expect(manifestVersion('3.4.5', '213')).toBe('3.4.5')
  })
})

describe('manifestVersionFromEnv', () => {
  it('reads the release version and the pull request from the environment it is given', () => {
    expect(manifestVersionFromEnv({})).toBe('0.0.0')
    expect(manifestVersionFromEnv({ GITHUB_REF_NAME: '213/merge' })).toBe('0.0.0+pr.213')
    expect(manifestVersionFromEnv({ GITHUB_REF_NAME: 'main' })).toBe('0.0.0')
    // Stamped as written: a number past 2^53 would come back rounded or in e-notation.
    expect(manifestVersionFromEnv({ GITHUB_REF_NAME: '123456789012345678901234567890/merge' })).toBe(
      '0.0.0+pr.123456789012345678901234567890',
    )
    expect(manifestVersionFromEnv({ APP_VERSION: '3.4.5', GITHUB_REF_NAME: '213/merge' })).toBe('3.4.5')
  })
})

describe('versionLibraryImport', () => {
  it('refuses a panel that bundled the designer instead of importing it', () => {
    expect(() => versionLibraryImport('const designer = {}', 'abc')).toThrow(/0 times/)
  })

  it('the token changes when either module changes', () => {
    const a = new TextEncoder().encode('a')
    const b = new TextEncoder().encode('b')
    expect(cacheToken(a, b)).not.toBe(cacheToken(b, a))
    expect(cacheToken(a, a)).toBe(cacheToken(a, a))
  })
})
