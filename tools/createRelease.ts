import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeGithubStepSummary } from './npmPublish.ts'
import { INTEGRATION_SOURCE, OUTPUT_ROOT as HA_OUTPUT_ROOT } from './assembleHaIntegration.ts'
import { buildIntegrationZip, INTEGRATION_ZIP } from './haIntegrationZip.ts'
import { writeChecksumFile } from './releaseChecksum.ts'
import { buildThirdPartyMarkdown } from './thirdPartyNotices.ts'

/**
 * Step two of the release pipeline (`.github/workflows/auto-release.yml`,
 * docs/releasing.md): build the library — and from it the Home Assistant
 * integration zip — at the version `tools/releaseVersion.ts` already
 * computed, generate the release assets,
 * and — when this run is the one that owns that version — create the
 * `vX.Y.Z` tag and GitHub release with `gh release create`.
 *
 * It never computes a version of its own: `APP_VERSION` and `CREATE_RELEASE`
 * arrive from the `version` job's outputs (maintainer ruling 2026-09-01,
 * "compute the version ONCE, up front"). It also never publishes to npm —
 * that is a separate, parallel job (`tools/publishNpm.ts`) so a failed npm
 * publish cannot demote the Pages deploy, or vice versa.
 *
 * `gh release create` is the ONE irreversible step in the whole pipeline
 * (it creates the tag and the release together), which is why it sits here,
 * before the fan-out: both publish jobs then bake a version that is already
 * a published fact, and each can be re-run on its own against it.
 */

export interface ReleaseRunEnv {
  /** The version computed by the `version` job, e.g. "3.4.0". */
  version: string
  /** Whether this run must create the tag + release (the `version` job's `create-release` output). */
  createRelease: boolean
  /** Commit the tag points at — `GITHUB_SHA`, i.e. exactly the commit that was gated. */
  targetSha: string
}

const PLAIN_SEMVER = /^\d+\.\d+\.\d+$/

/**
 * The environment of `--dry-run`: the version only. A dry run builds every
 * release asset exactly as the real run does (`buildReleaseAssets`) and
 * stops before `gh`, so it needs no commit and no token — it is how the
 * release's bytes are checked on a laptop before a merge.
 */
export function requireDryRunEnv(env: NodeJS.ProcessEnv): { version: string } {
  const version = env.APP_VERSION?.trim()
  if (!version || !PLAIN_SEMVER.test(version)) {
    throw new Error(
      `APP_VERSION must be a plain X.Y.Z version computed by tools/releaseVersion.ts — got ${JSON.stringify(env.APP_VERSION ?? null)}`,
    )
  }
  return { version }
}

/**
 * Read and validate the environment the steps below need, as a pure
 * function so the "fail loudly up front" guard is unit-tested rather than
 * only exercised for real by the workflow (AGENTS.md). Checked BEFORE the
 * slow library build, so a misconfigured run fails in seconds.
 *
 * `CREATE_RELEASE` must be exactly `"true"` or `"false"`: it comes from a
 * job output, and a typo or an empty value silently read as "false" would
 * skip the release without anyone noticing.
 */
export function requireReleaseEnv(env: NodeJS.ProcessEnv): ReleaseRunEnv {
  const { version } = requireDryRunEnv(env)
  const createReleaseRaw = env.CREATE_RELEASE?.trim()
  if (createReleaseRaw !== 'true' && createReleaseRaw !== 'false') {
    throw new Error(
      `CREATE_RELEASE must be exactly "true" or "false" (from the version job's create-release output) — got ${JSON.stringify(env.CREATE_RELEASE ?? null)}`,
    )
  }
  const targetSha = env.GITHUB_SHA
  if (!targetSha) {
    throw new Error(
      'GITHUB_SHA is not set — this script tags a release at a specific commit and must run inside ' +
        'GitHub Actions (or with GITHUB_SHA set manually)',
    )
  }
  if (createReleaseRaw === 'true' && !env.GH_TOKEN) {
    throw new Error(
      'GH_TOKEN is not set — this script publishes a GitHub release via `gh release create` and must run ' +
        'inside GitHub Actions (or with GH_TOKEN set manually for a local retry)',
    )
  }
  return { version, createRelease: createReleaseRaw === 'true', targetSha }
}

/** `gh release create` args — pure, so the asset list and `--target` pinning are unit-tested. */
export function ghReleaseCreateArgs(tag: string, targetSha: string, assetPaths: string[]): string[] {
  return ['release', 'create', tag, ...assetPaths, '--title', tag, '--generate-notes', '--target', targetSha]
}

/** Reads back just the asset list of a release, as JSON. */
export function ghReleaseViewAssetsArgs(tag: string): string[] {
  return ['release', 'view', tag, '--json', 'assets']
}

/**
 * `gh release upload` args. `--clobber` is deliberate even though the caller
 * only ever passes assets the release is missing: between the read-back and
 * this call a concurrent run could have added one, and converging is better
 * than failing. Safe because the rebuild is byte-reproducible at a fixed
 * `APP_VERSION` (verified: two `build:lib` runs produce identical sha256s)
 * and because `planReleaseReconcile` has already refused to proceed if a
 * checksum on the release disagrees with the fresh build.
 */
export function ghReleaseUploadArgs(tag: string, assetPaths: string[]): string[] {
  return ['release', 'upload', tag, ...assetPaths, '--clobber']
}

/**
 * Every asset a complete GitHub release carries (see
 * docs/releasing.md#artifact-contents). Reconciliation compares the release
 * against exactly this list.
 */
export const RELEASE_ASSET_NAMES = [
  'odl-drawcustom-designer.js',
  'odl-drawcustom-designer.d.ts',
  'LICENSE',
  'NOTICE',
  'THIRD_PARTY.md',
  'odl-drawcustom-designer.js.sha256',
  'odl-drawcustom-designer.d.ts.sha256',
  // The Home Assistant integration (hacs.json `filename`, docs/marketplace.md).
  INTEGRATION_ZIP,
  `${INTEGRATION_ZIP}.sha256`,
] as const

export type ReleaseAssetName = (typeof RELEASE_ASSET_NAMES)[number]

/**
 * The checksum assets. Their contents ARE the digests of the big assets, so
 * reconciliation verifies those by fetching only these few bytes.
 */
export const RELEASE_CHECKSUM_ASSET_NAMES = RELEASE_ASSET_NAMES.filter((name) => name.endsWith('.sha256'))

export type ReconcileDecision =
  | { action: 'complete'; reason: string }
  | { action: 'upload'; assetNames: string[]; reason: string }

export interface PlanReleaseReconcileInput {
  tag: string
  /** What the GitHub release currently is: whether it exists at all, and which assets it carries. */
  release: { exists: boolean; assetNames: string[] }
  /** `<name>.sha256` → its content, freshly built this run. */
  freshChecksums: Record<string, string>
  /** `<name>.sha256` → its content as already published on the release (only for ones present there). */
  recordedChecksums: Record<string, string>
}

/**
 * Decide how to repair an `already-released` tag (Copilot review, PR #183).
 *
 * `gh release create` uploads into a draft and publishes (creating the tag)
 * only after every asset uploaded, deleting the draft on failure — so a
 * failed creation normally leaves no tag. A published release can still be
 * missing an asset (deleted by hand, created by older tooling, a run killed
 * after publish); its tag is reachable from HEAD, so the next run's
 * `tools/releaseVersion.ts` reports `already-released` — and if this
 * script simply exited there, the
 * GitHub release would stay permanently incomplete while npm and Pages
 * proceeded. npm reconciles itself against the registry; the release needs
 * this.
 *
 * Three deliberate rulings, in order:
 *
 * 1. **"Complete" means every name in `RELEASE_ASSET_NAMES` is present.**
 *    An asset that exists is whole — GitHub's asset upload either completes
 *    or leaves nothing — so presence is a sound completeness test.
 * 2. **A present checksum must MATCH the fresh build, or this throws.**
 *    `build:lib` is byte-reproducible at a fixed `APP_VERSION`, so a
 *    disagreement is a real anomaly (a different toolchain, a tag moved off
 *    its commit, a hand-edited asset) and must be seen, not clobbered over
 *    bytes a consumer may already have downloaded and checksummed. Checking
 *    the tiny `.sha256` files covers the big assets (library, zip) without
 *    downloading them.
 * 3. **A tag with no release fails loudly.** This pipeline cannot produce
 *    that state (`gh release create` makes both together), so it means the
 *    release was deleted outside it. Recreating it would regenerate notes
 *    over a range someone deliberately changed and would quietly undo a
 *    destructive action; AGENTS.md is explicit that releases exist because
 *    the maintainer decided so. The fix is a human one, named in the error.
 *
 * Idempotent: run it twice and the second run finds everything present and
 * matching, and does nothing.
 */
export function planReleaseReconcile(input: PlanReleaseReconcileInput): ReconcileDecision {
  const { tag, release, freshChecksums, recordedChecksums } = input

  if (!release.exists) {
    throw new Error(
      `Tag ${tag} exists but there is no GitHub release for it. This pipeline always creates both together, ` +
        `so the release was deleted outside it — refusing to recreate it (that would regenerate release notes ` +
        `over a deliberately changed range). Recreate it by hand, or delete the tag to let the next push ` +
        `release that version again.`,
    )
  }

  for (const [name, fresh] of Object.entries(freshChecksums)) {
    const recorded = recordedChecksums[name]
    if (recorded !== undefined && recorded.trim() !== fresh.trim()) {
      throw new Error(
        `Release ${tag}'s ${name.replace(/\.sha256$/, '')} differs from this run's rebuild — its checksum asset ` +
          `${name} says "${recorded.trim()}" but the rebuild produced "${fresh.trim()}". The release assets are ` +
          `byte-reproducible at a fixed APP_VERSION, so this is a real anomaly (a moved tag, a different toolchain, a hand-edited ` +
          `asset). Refusing to overwrite published bytes — investigate before retrying.`,
      )
    }
  }

  const present = new Set(release.assetNames)
  const missing = RELEASE_ASSET_NAMES.filter((name) => !present.has(name))

  if (missing.length === 0) {
    return { action: 'complete', reason: `${tag} already carries all ${RELEASE_ASSET_NAMES.length} release assets` }
  }

  return {
    action: 'upload',
    assetNames: missing,
    reason: `${tag} is missing ${missing.length} of ${RELEASE_ASSET_NAMES.length} release assets: ${missing.join(', ')}`,
  }
}

/**
 * Build every release asset at `version` — pure file assembly, no network,
 * shared by the real run and `--dry-run` (the tested procedure is the
 * shipped procedure). Returns each asset's path keyed by the name the
 * release carries it under, so creating and reconciling read one list.
 */
export function repairedReleaseSummary(tag: string, reason: string): string {
  return (
    `## 🩹 Repaired an incomplete GitHub release\n\n${reason}\n\n` +
    `${tag} was already published but lacked assets this run builds. \`gh release create\` publishes only ` +
    `after every upload succeeded, so the assets went missing afterwards (deleted by hand, or a release ` +
    `made by older tooling). The missing assets have now been uploaded — see ` +
    `docs/releasing.md#failure-and-recovery.\n`
  )
}

export function buildReleaseAssets(repoRoot: string, version: string): Record<ReleaseAssetName, string> {
  const env = { ...process.env, APP_VERSION: version }
  const distLibDir = join(repoRoot, 'dist-lib')
  // Bundled declaration file (issue #122) — a sibling of the ESM, produced by
  // the same build:lib run (vite.lib.config.ts's dts() plugin). Declaration
  // generation failing loudly (tools/dtsDiagnostics.ts) means this file is
  // guaranteed present whenever the build step below succeeds.
  const distLibJsPath = join(distLibDir, 'odl-drawcustom-designer.js')
  const distLibDtsPath = join(distLibDir, 'odl-drawcustom-designer.d.ts')

  // Built unconditionally, including when the release already exists: a
  // re-run reconciles against these same, byte-reproducible bytes.
  console.log(`Building the library for v${version}...`)
  execFileSync('npm', ['run', 'build:lib'], { cwd: repoRoot, stdio: 'inherit', env })

  // The Home Assistant integration from that same library build (ADR-019):
  // panel build + assembly (manifest stamped with `version`), then the zip.
  // Node only — no Python toolchain in the release job.
  console.log(`Assembling the Home Assistant integration for v${version}...`)
  execFileSync('npm', ['run', 'assemble:ha'], { cwd: repoRoot, stdio: 'inherit', env })
  const haOutRoot = join(repoRoot, HA_OUTPUT_ROOT)
  const integration = buildIntegrationZip({
    integrationDir: join(haOutRoot, INTEGRATION_SOURCE),
    outDir: haOutRoot,
    version,
  })

  const thirdPartyPath = join(distLibDir, 'THIRD_PARTY.md')
  writeFileSync(thirdPartyPath, buildThirdPartyMarkdown(repoRoot))

  // sha256 checksums of the built artifacts — release assets, verifiable with
  // `shasum -a 256 -c` (bare `-c` defaults to SHA-1 and mis-verifies).
  return {
    'odl-drawcustom-designer.js': distLibJsPath,
    'odl-drawcustom-designer.d.ts': distLibDtsPath,
    LICENSE: join(repoRoot, 'LICENSE'),
    NOTICE: join(repoRoot, 'NOTICE'),
    'THIRD_PARTY.md': thirdPartyPath,
    'odl-drawcustom-designer.js.sha256': writeChecksumFile(distLibJsPath),
    'odl-drawcustom-designer.d.ts.sha256': writeChecksumFile(distLibDtsPath),
    [INTEGRATION_ZIP]: integration.zipPath,
    [`${INTEGRATION_ZIP}.sha256`]: integration.checksumPath,
  }
}

if (import.meta.main) {
  const repoRoot = process.cwd()

  if (process.argv.includes('--dry-run')) {
    const { version } = requireDryRunEnv(process.env)
    const assets = buildReleaseAssets(repoRoot, version)
    console.log(`Dry run: v${version} would be released with ${RELEASE_ASSET_NAMES.length} assets (nothing published):`)
    for (const name of RELEASE_ASSET_NAMES) console.log(`  ${name}  ${assets[name]}`)
    for (const name of RELEASE_CHECKSUM_ASSET_NAMES) console.log(`  ${readFileSync(assets[name], 'utf8').trim()}`)
    process.exit(0)
  }

  const { version, createRelease, targetSha } = requireReleaseEnv(process.env)
  const tag = `v${version}`
  const assetPathsByName = buildReleaseAssets(repoRoot, version)

  if (!createRelease) {
    // `already-released` (tools/releaseVersion.ts): HEAD is this tag. NOT a
    // plain exit — a published release can be missing an asset (hand
    // edits, older tooling, a run killed after publish), and every later
    // run would classify its tag as already-released. Reconcile instead: read back what the release
    // carries and upload whatever is missing. See planReleaseReconcile above
    // for the three rulings this implements.
    console.log(`${tag} is already released — reconciling its assets...`)

    let releaseAssetNames: string[] = []
    let releaseExists = true
    try {
      const viewed = JSON.parse(
        execFileSync('gh', ghReleaseViewAssetsArgs(tag), { encoding: 'utf8' }),
      ) as { assets?: { name: string }[] }
      releaseAssetNames = (viewed.assets ?? []).map((asset) => asset.name)
    } catch {
      // `gh release view` exits non-zero when there is no release for the
      // tag. Any other failure (auth, network) also lands here, so the
      // thrown message below names both possibilities rather than asserting
      // a deletion it cannot actually distinguish.
      releaseExists = false
    }

    // Only the checksum files are compared — they are tiny, and their
    // contents ARE the digests of the big assets, so this verifies those
    // without downloading megabytes of release assets.
    const freshChecksums: Record<string, string> = {}
    const recordedChecksums: Record<string, string> = {}
    const recordedDir = mkdtempSync(join(tmpdir(), 'release-reconcile-'))
    for (const name of RELEASE_CHECKSUM_ASSET_NAMES) {
      freshChecksums[name] = readFileSync(assetPathsByName[name], 'utf8')
      if (!releaseAssetNames.includes(name)) {
        continue
      }
      execFileSync('gh', ['release', 'download', tag, '--pattern', name, '--dir', recordedDir, '--clobber'], {
        stdio: 'inherit',
      })
      recordedChecksums[name] = readFileSync(join(recordedDir, name), 'utf8')
    }

    const reconcile = planReleaseReconcile({
      tag,
      release: { exists: releaseExists, assetNames: releaseAssetNames },
      freshChecksums,
      recordedChecksums,
    })

    if (reconcile.action === 'complete') {
      console.log(reconcile.reason)
      process.exit(0)
    }

    console.warn(`Repairing an incomplete release: ${reconcile.reason}`)
    execFileSync(
      'gh',
      ghReleaseUploadArgs(tag, reconcile.assetNames.map((name) => assetPathsByName[name as ReleaseAssetName])),
      { stdio: 'inherit' },
    )
    writeGithubStepSummary(process.env, repairedReleaseSummary(tag, reconcile.reason))
    console.log(`Reconciled ${tag}.`)
    process.exit(0)
  }

  // Creates the tag AND the release in one step (nothing is pushed to main).
  // If the tag/release already exists this fails loudly: the version job
  // reports `create-release: false` for a tag reachable from HEAD, so a
  // collision here means something is genuinely wrong (a tag created off
  // HEAD, a concurrent run) — not something to paper over.
  execFileSync(
    'gh',
    ghReleaseCreateArgs(tag, targetSha, RELEASE_ASSET_NAMES.map((name) => assetPathsByName[name])),
    { stdio: 'inherit' },
  )

  console.log(`Released ${tag}.`)
}
