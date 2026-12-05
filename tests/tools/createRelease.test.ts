import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ghReleaseCreateArgs,
  ghReleaseUploadArgs,
  ghReleaseViewAssetsArgs,
  planReleaseReconcile,
  RELEASE_ASSET_NAMES,
  RELEASE_CHECKSUM_ASSET_NAMES,
  repairedReleaseSummary,
  requireDryRunEnv,
  requireReleaseEnv,
} from '../../tools/createRelease'
import { NPM_SOURCE_ASSET_NAMES } from '../../tools/publishNpm'

// Step two of the release pipeline: build the library at the version the
// `version` job already computed and — when this run owns that version —
// create the tag + GitHub release. It must NEVER derive a version of its
// own (maintainer ruling 2026-09-01, "compute the version ONCE, up front"),
// so everything it needs arrives through the environment and is validated
// loudly here, before the slow build.

describe('requireReleaseEnv', () => {
  const base = { APP_VERSION: '3.4.0', CREATE_RELEASE: 'true', GITHUB_SHA: 'abc123', GH_TOKEN: 'secret' }

  it('accepts a complete release environment', () => {
    expect(requireReleaseEnv(base)).toEqual({ version: '3.4.0', createRelease: true, targetSha: 'abc123' })
  })

  it('throws loudly when APP_VERSION is missing — it must come from the version job, never be derived here', () => {
    expect(() => requireReleaseEnv({ ...base, APP_VERSION: undefined })).toThrow(/APP_VERSION/)
  })

  it('throws loudly when APP_VERSION is not a plain X.Y.Z version', () => {
    expect(() => requireReleaseEnv({ ...base, APP_VERSION: '0.0.0-dev' })).toThrow(/APP_VERSION/)
    expect(() => requireReleaseEnv({ ...base, APP_VERSION: 'v3.4.0' })).toThrow(/APP_VERSION/)
  })

  it('throws loudly when GITHUB_SHA is missing', () => {
    expect(() => requireReleaseEnv({ ...base, GITHUB_SHA: undefined })).toThrow(/GITHUB_SHA/)
  })

  it('throws loudly when GH_TOKEN is missing and a release must be created', () => {
    expect(() => requireReleaseEnv({ ...base, GH_TOKEN: undefined })).toThrow(/GH_TOKEN/)
  })

  it('does not require GH_TOKEN when the release already exists (nothing will be created)', () => {
    expect(requireReleaseEnv({ ...base, CREATE_RELEASE: 'false', GH_TOKEN: undefined })).toEqual({
      version: '3.4.0',
      createRelease: false,
      targetSha: 'abc123',
    })
  })

  // A job output that arrives empty or misspelled must not be read as
  // "false" — that would silently skip creating the release for a version
  // both publish jobs then go on to publish.
  it('throws loudly on a CREATE_RELEASE value that is neither "true" nor "false"', () => {
    for (const value of [undefined, '', 'yes', 'TRUE', '1']) {
      expect(() => requireReleaseEnv({ ...base, CREATE_RELEASE: value })).toThrow(/CREATE_RELEASE/)
    }
  })
})

// The local dry run (`node tools/createRelease.ts --dry-run`) builds every
// release asset exactly as the real run does and stops before `gh`: it needs
// a version and nothing else — no commit, no token.
describe('requireDryRunEnv', () => {
  it('needs only APP_VERSION', () => {
    expect(requireDryRunEnv({ APP_VERSION: '3.4.0' })).toEqual({ version: '3.4.0' })
  })

  it('refuses a missing or non-release version, like the real run', () => {
    for (const value of [undefined, '', '0.0.0-dev', 'v3.4.0']) {
      expect(() => requireDryRunEnv({ APP_VERSION: value })).toThrow(/APP_VERSION/)
    }
  })
})

describe('ghReleaseCreateArgs', () => {
  it('pins the tag to the exact commit that was gated, and attaches every asset', () => {
    const args = ghReleaseCreateArgs('v3.4.0', 'abc123', ['dist-lib/lib.js', 'LICENSE'])
    expect(args.slice(0, 3)).toEqual(['release', 'create', 'v3.4.0'])
    expect(args).toContain('dist-lib/lib.js')
    expect(args).toContain('LICENSE')
    const targetIndex = args.indexOf('--target')
    expect(targetIndex).toBeGreaterThan(-1)
    expect(args[targetIndex + 1]).toBe('abc123')
  })

  it('titles the release with the tag and generates notes', () => {
    const args = ghReleaseCreateArgs('v3.4.0', 'abc123', [])
    expect(args[args.indexOf('--title') + 1]).toBe('v3.4.0')
    expect(args).toContain('--generate-notes')
  })
})

// Reconcile (Copilot review on PR #183): `gh release create` is NOT atomic —
// it creates the tag, then uploads assets one by one. If an upload dies, the
// tag exists and is reachable from HEAD, so the next run's releaseVersion.ts
// reports `already-released` and this script must NOT just exit: it would
// leave the GitHub release permanently incomplete while npm and Pages sail
// past. The already-released path therefore reconciles what the release has
// against what it should have.

describe('RELEASE_ASSET_NAMES', () => {
  it('names every asset a complete release carries', () => {
    expect([...RELEASE_ASSET_NAMES].sort()).toEqual(
      [
        'LICENSE',
        'NOTICE',
        'THIRD_PARTY.md',
        'odl-drawcustom-designer.d.ts',
        'odl-drawcustom-designer.d.ts.sha256',
        'odl-drawcustom-designer.js',
        'odl-drawcustom-designer.js.sha256',
        'odl_designer.zip',
        'odl_designer.zip.sha256',
      ].sort(),
    )
  })

  // hacs.json's `filename`: Home Assistant's Marketplace downloads exactly
  // this asset from the release it installs.
  it('carries the Home Assistant integration zip that hacs.json names', () => {
    const hacs = JSON.parse(readFileSync(join(import.meta.dirname, '../../hacs.json'), 'utf8')) as { filename: string; zip_release: boolean }
    expect(hacs.zip_release).toBe(true)
    expect(RELEASE_ASSET_NAMES).toContain(hacs.filename)
    expect(RELEASE_ASSET_NAMES).toContain(`${hacs.filename}.sha256`)
  })

  it('never hands the integration zip to the npm publish', () => {
    expect(NPM_SOURCE_ASSET_NAMES.filter((name) => name.includes('odl_designer'))).toEqual([])
  })
})

describe('RELEASE_CHECKSUM_ASSET_NAMES', () => {
  it('lists every checksum asset — reconciliation compares each of them with the fresh build', () => {
    expect([...RELEASE_CHECKSUM_ASSET_NAMES].sort()).toEqual(
      ['odl-drawcustom-designer.d.ts.sha256', 'odl-drawcustom-designer.js.sha256', 'odl_designer.zip.sha256'].sort(),
    )
  })
})

describe('planReleaseReconcile', () => {
  const fresh = {
    'odl-drawcustom-designer.js.sha256': 'aaa  odl-drawcustom-designer.js\n',
    'odl-drawcustom-designer.d.ts.sha256': 'bbb  odl-drawcustom-designer.d.ts\n',
    'odl_designer.zip.sha256': 'ccc  odl_designer.zip\n',
  }
  const completeAssets = (): string[] => [...RELEASE_ASSET_NAMES]

  it('is a no-op when the release already carries every asset', () => {
    const decision = planReleaseReconcile({
      tag: 'v3.4.2',
      release: { exists: true, assetNames: completeAssets() },
      freshChecksums: fresh,
      recordedChecksums: fresh,
    })
    expect(decision).toMatchObject({ action: 'complete' })
  })

  it('uploads exactly the assets a partial release is missing', () => {
    const decision = planReleaseReconcile({
      tag: 'v3.4.2',
      release: {
        exists: true,
        assetNames: ['odl-drawcustom-designer.js', 'odl-drawcustom-designer.js.sha256', 'LICENSE'],
      },
      freshChecksums: fresh,
      recordedChecksums: { 'odl-drawcustom-designer.js.sha256': fresh['odl-drawcustom-designer.js.sha256'] },
    })
    expect(decision).toMatchObject({ action: 'upload' })
    expect(decision.action === 'upload' && [...decision.assetNames].sort()).toEqual(
      [
        'NOTICE',
        'THIRD_PARTY.md',
        'odl-drawcustom-designer.d.ts',
        'odl-drawcustom-designer.d.ts.sha256',
        'odl_designer.zip',
        'odl_designer.zip.sha256',
      ].sort(),
    )
  })

  // `gh release create` never publishes a release with missing assets (it
  // uploads into a draft), so this is a published release whose zip was
  // deleted or replaced by hand: re-running the job adds it back.
  it('uploads the integration zip when it is the only thing missing', () => {
    const decision = planReleaseReconcile({
      tag: 'v3.4.2',
      release: { exists: true, assetNames: completeAssets().filter((name) => !name.startsWith('odl_designer.zip')) },
      freshChecksums: fresh,
      recordedChecksums: {
        'odl-drawcustom-designer.js.sha256': fresh['odl-drawcustom-designer.js.sha256'],
        'odl-drawcustom-designer.d.ts.sha256': fresh['odl-drawcustom-designer.d.ts.sha256'],
      },
    })
    expect(decision.action === 'upload' && [...decision.assetNames].sort()).toEqual(['odl_designer.zip', 'odl_designer.zip.sha256'])
  })

  it('fails loudly when the integration zip on the release differs from the fresh build', () => {
    expect(() =>
      planReleaseReconcile({
        tag: 'v3.4.2',
        release: { exists: true, assetNames: completeAssets() },
        freshChecksums: fresh,
        recordedChecksums: { ...fresh, 'odl_designer.zip.sha256': 'DIFFERENT  odl_designer.zip\n' },
      }),
    ).toThrow(/v3\.4\.2's odl_designer\.zip differs from this run's rebuild.*odl_designer\.zip\.sha256/)
  })

  it('uploads everything when the tag exists but the release carries no assets at all', () => {
    const decision = planReleaseReconcile({
      tag: 'v3.4.2',
      release: { exists: true, assetNames: [] },
      freshChecksums: fresh,
      recordedChecksums: {},
    })
    expect(decision).toMatchObject({ action: 'upload' })
    expect(decision.action === 'upload' && decision.assetNames.length).toBe(completeAssets().length)
  })

  // The rebuild is byte-reproducible at a fixed APP_VERSION (verified: two
  // `build:lib` runs produce identical sha256), so a recorded checksum that
  // disagrees with the fresh one is a real anomaly — never something to
  // silently clobber over bytes a consumer may already have downloaded.
  it('fails loudly when a checksum already on the release disagrees with the fresh build', () => {
    expect(() =>
      planReleaseReconcile({
        tag: 'v3.4.2',
        release: { exists: true, assetNames: completeAssets() },
        freshChecksums: fresh,
        recordedChecksums: {
          ...fresh,
          'odl-drawcustom-designer.js.sha256': 'DIFFERENT  odl-drawcustom-designer.js\n',
        },
      }),
    ).toThrow(/checksum/i)
  })

  it('tolerates whitespace differences when comparing checksum files', () => {
    const decision = planReleaseReconcile({
      tag: 'v3.4.2',
      release: { exists: true, assetNames: completeAssets() },
      freshChecksums: fresh,
      recordedChecksums: {
        'odl-drawcustom-designer.js.sha256': '  aaa  odl-drawcustom-designer.js  ',
        'odl-drawcustom-designer.d.ts.sha256': 'bbb  odl-drawcustom-designer.d.ts',
        'odl_designer.zip.sha256': 'ccc  odl_designer.zip',
      },
    })
    expect(decision).toMatchObject({ action: 'complete' })
  })

  // A tag with no release is not a state this pipeline can produce (`gh
  // release create` makes both together), so it means someone deleted the
  // release. Recreating it would regenerate notes over a range that was
  // deliberately changed and would mask a destructive action.
  it('fails loudly when the tag exists but the release does not', () => {
    expect(() =>
      planReleaseReconcile({
        tag: 'v3.4.2',
        release: { exists: false, assetNames: [] },
        freshChecksums: fresh,
        recordedChecksums: {},
      }),
    ).toThrow(/no GitHub release/i)
  })
})

describe('ghReleaseUploadArgs', () => {
  it('uploads the named files against the tag, clobbering so a re-run converges', () => {
    const args = ghReleaseUploadArgs('v3.4.2', ['dist-lib/a.js', 'NOTICE'])
    expect(args.slice(0, 3)).toEqual(['release', 'upload', 'v3.4.2'])
    expect(args).toContain('dist-lib/a.js')
    expect(args).toContain('NOTICE')
    expect(args).toContain('--clobber')
  })
})

describe('ghReleaseViewAssetsArgs', () => {
  it('asks only for the asset list, as JSON', () => {
    expect(ghReleaseViewAssetsArgs('v3.4.2')).toEqual(['release', 'view', 'v3.4.2', '--json', 'assets'])
  })
})

describe('repairedReleaseSummary', () => {
  // gh publishes a release only after every asset uploaded and deletes the
  // draft on failure, so a release the reconcile path repairs was already
  // published and lost assets afterwards (deleted by hand, older tooling).
  // The run summary must say that, not blame an interrupted upload.
  const summary = repairedReleaseSummary('v3.4.2', 'odl_designer.zip is missing.')

  it('names the tag and the reason, and points at the recovery docs', () => {
    expect(summary).toContain('v3.4.2')
    expect(summary).toContain('odl_designer.zip is missing.')
    expect(summary).toContain('docs/releasing.md#failure-and-recovery')
  })

  it('describes a published release that lost assets, not an interrupted upload', () => {
    expect(summary).toMatch(/published/)
    expect(summary).not.toMatch(/not atomic|did not finish uploading/)
  })
})
