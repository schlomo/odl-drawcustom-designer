# Distributing the Home Assistant companion (Marketplace / HACS)

Status of everything needed to install `custom_components/odl_designer`
([ADR-019](adr/ADR-019-ha-companion-integration.md),
[`ha-companion.md`](ha-companion.md)) through Home Assistant's Marketplace
(built into Home Assistant 2026.11+, formerly HACS) — first as a **custom
repository**, later from the **default catalog**. This is a checklist, not a
roadmap: open work is tracked in GitHub issues.

Marks: **DONE** — in the repository · **MAINTAINER ACTION** — needs a human
with repo/org rights or a policy call · **UNVERIFIED** — neither the docs nor
an experiment settled it · **FIRST RELEASE** — provable only once a release
carries the zip.

Sources (fetched 2026-12-05): Home Assistant contributors "Marketplace" pages
— [overview](https://contributors.home-assistant.io/marketplace/),
[integrations](https://contributors.home-assistant.io/marketplace/guides/integrations),
[releases](https://contributors.home-assistant.io/marketplace/guides/releases),
[catalog](https://contributors.home-assistant.io/marketplace/guides/catalog),
[hacs.json](https://contributors.home-assistant.io/marketplace/reference/hacs-json),
[repository structure](https://contributors.home-assistant.io/marketplace/reference/repository-structure),
[validation](https://contributors.home-assistant.io/marketplace/reference/validation),
[how it works](https://contributors.home-assistant.io/marketplace/how-it-works),
[brands](https://contributors.home-assistant.io/core/integrations/brands/);
HACS [include](https://www.hacs.xyz/docs/publish/include/),
[integration](https://www.hacs.xyz/docs/publish/integration/),
[action](https://www.hacs.xyz/docs/publish/action/). Where the pages are
silent, the **code** settled it: Home Assistant 2026.12's
`homeassistant/components/marketplace/` (installed by `ha/`'s dev leg) and
[hacs/integration](https://github.com/hacs/integration) at `79c9f2a`
(2026-11-30).

## (a) Install as a custom repository

| Requirement | Status |
|-------------|--------|
| Public GitHub repo | DONE (already) |
| `custom_components/<domain>/` at repo root | DONE — `custom_components/odl_designer/` |
| Exactly one integration in the repo | DONE — the only `custom_components/` entry |
| `README.md` in root | DONE (already) |
| `manifest.json` with `domain`, `name`, `version`, `documentation`, `issue_tracker`, `codeowners` | DONE |
| Domain does not replace a core domain | DONE — `odl_designer` is not a core domain (stock `opendisplay` is the one that does) |
| `hacs.json` in repo root — "cannot install or update" without it | DONE — [below](#hacsjson) |
| Installed content is the assembled integration | DONE — `zip_release` with `odl_designer.zip` on every release ([`releasing.md`](releasing.md#home-assistant-integration-zip)) |
| A loadable `version` in the installed manifest | DONE — stamped to the release version (`X.Y.Z`, no `v`); checked by the zip tool and, in `ha/tests/test_release_package.py`, by the Marketplace's own `_check_loadable_manifest` |
| Releases | DONE — every push to `main` releases (FIRST RELEASE for the zip) |
| Download under 100 MiB / 50,000 files | DONE — zip ~1.9 MB, 25 files, 6 MB unpacked; checked with the Marketplace's own `_check_archive_size` |
| Adding a custom repository needs a GitHub connection in the Marketplace | User-side; [`ha-companion.md`](ha-companion.md#install) says so |

## (b) Default catalog (`hacs/default`)

| Requirement | Status |
|-------------|--------|
| Everything in (a) | DONE (FIRST RELEASE for the zip) |
| HACS action passes **with no `ignore`** | DONE — `pages.yml` job `ha-validate` has no `ignore`; see experiment 2 |
| hassfest passes | DONE — CI job `ha-validate`. `hassfest@master` floats on purpose: hassfest validates against the **current** Home Assistant rules, which is what the catalog review applies. Pinning would not freeze it anyway: the action (also at its `2026.11.0` tag) runs the untagged `ghcr.io/home-assistant/hassfest` image |
| At least one full GitHub release (tag alone is not enough), created **after** the actions passed | FIRST RELEASE — the release cut by merging the packaging PR |
| Repo description, issues, topics | DONE |
| OSI licence GitHub detects | DONE — Apache-2.0 |
| Brand images: `custom_components/odl_designer/brand/` (HA 2026.3+, [brands](https://contributors.home-assistant.io/core/integrations/brands/)) | DONE — see experiment 5; shipped in the zip |
| Catalog PR from the owner's **personal** account | MAINTAINER ACTION — [ready-to-use text below](#catalog-submission-maintainer-action) |
| Repo holds "one item of one type" | MAINTAINER ACTION / UNVERIFIED — see experiment 4 |
| Review time | Months, per the catalog page |

## `hacs.json`

```json
{
  "name": "Visual Designer for OpenDisplay",
  "zip_release": true,
  "filename": "odl_designer.zip",
  "homeassistant": "2026.11.0",
  "hide_default_branch": true
}
```

Every key is in the [hacs.json reference](https://contributors.home-assistant.io/marketplace/reference/hacs-json);
`ha/tests/test_release_package.py` checks each against the Marketplace's own
validators (`REPOSITORY_MANIFEST_VALUES`), so a key it would drop fails a test.

| Key | Why |
|-----|-----|
| `name` | Required by HACS and the catalog ("HACS manifest" check); the manifest's `name`. |
| `zip_release: true` | The default branch is the **unassembled** source: no panel, no library (`frontend/` is built, never committed). Installing from the zip is the only way to get the assembled integration. |
| `filename: "odl_designer.zip"` | The release asset the Marketplace downloads (`releases/download/<tag>/odl_designer.zip`). The same constant (`INTEGRATION_ZIP`) names the asset in `tools/createRelease.ts`; `tests/tools/createRelease.test.ts` ties them. |
| `homeassistant: "2026.11.0"` | The oldest Home Assistant the tests prove: the `min-ha` leg's `pytest-homeassistant==2026.11.0` in `ha/pyproject.toml`. A test fails if the two differ, so the floor cannot drift from CI. Also the first release with the Marketplace built in. |
| `hide_default_branch: true` | "HACS does not offer the default branch as a version to install." It is a UI flag only (2026.12 sends it to the frontend in `websocket/repository.py`). The backstop is `zip_release` itself: the Marketplace's `_async_download_version` always downloads `releases/download/<ref>/odl_designer.zip`, so a default-branch install asks for `releases/download/main/odl_designer.zip`, gets a 404 and fails loudly ("file not downloaded"). A manual copy of the source tree fails setup with "… has no assembled panel" (ADR-019). Nothing installs the unassembled tree silently. |

Not set: `content_in_root` (the integration is in `custom_components/`),
`persistent_directory` (the companion keeps no files of its own in its
folder), `country` (works everywhere), `hacs` (read but not compared).

## Experiments

1. **hassfest and `dependencies: ["opendisplay"]`.** Ran hassfest
   (HA core 2026.12.0, `python -m script.hassfest --action validate
   --integration-path …`) on both manifests. `dependencies: ["opendisplay"]`
   **passes** — only because hassfest resolves `opendisplay` to Home
   Assistant's **built-in** OpenDisplay integration, which has no
   `drawcustom`. At runtime that dependency would set up the built-in one
   when stock is missing, and our translated "stock missing" abort could
   never show. Chosen: no `opendisplay` in `dependencies` or `after_dependencies`
   (Home Assistant installs the requirements of both lists, so even
   `after_dependencies` would pull the built-in's pinned `py-opendisplay`)
   plus an explicit check (ADR-019). Final manifest: 0 invalid. The Marketplace
   docs say nothing about custom-to-custom `dependencies` (UNVERIFIED either
   way). Side finding: hassfest on the stock 4.0.0 zip fails its
   requirements check (`py-opendisplay>=8.8.0` vs core's pinned `8.3.1`) —
   stock's own issue, irrelevant to us.
2. **HACS action in CI.** `hacs/action@22.5.0`, `category: integration`, in
   `pages.yml` job `ha-validate`, **nothing ignored**, for **same-repo PRs
   only**: on `pull_request` the action validates `pull_request.head.repo`
   (`action/action.py`), so for a fork it would check the fork's
   description, issues and topics and fail for reasons unrelated to the
   change. A fork PR's `ha-validate` runs hassfest only and stays green, so
   the job can be a required check without blocking outside contributors;
   the maintainer's own PRs (and the run linked in the catalog PR) always
   run the full action. Its checks:
   `archived`, `brands`, `description`, `hacsjson`, `images` (plugins/themes
   only), `information`, `integration_manifest`, `integration_categories`,
   `issues`, `license`, `topics`. `hacsjson` (`validate/hacsjson.py`) reads
   `hacs.json` **at the PR head ref**, validates it against HACS's schema and
   requires `filename` when `zip_release` is set. No check requires a
   release or the zip asset: the action only prints the latest release's
   tag and asset names in its `data` group. So nothing waits for the first
   release to turn green; the catalog's separate **Releases** check
   (at least one release) is met by the existing releases already. PR 1
   history: the first run (`ignore: hacsjson brands`) passed 7 of 8 checks,
   `topics` failed until the maintainer set topics; `brands` passed once
   the brand images landed. `integration_categories` passed with a warning
   ("The integration manifest has no categories") until #204 added
   `"categories": ["diy_makers.boards_hardware"]`, the category Home
   Assistant's own OpenDisplay integration uses; HACS validates it against
   its `INTEGRATION_CATEGORIES` list and hassfest accepts the key for custom
   integrations. Note: the `22.5.0` tag pins the action wrapper
   only; it pulls the `ghcr.io/hacs/action:main` image, so the checks
   themselves float.
3. **`v`-prefixed tags — settled, no change needed.** This repo tags
   `vX.Y.Z`; the manifest carries bare `X.Y.Z`. The code:
   - **Available and installed versions are tag names.** The Marketplace
     (`repositories/base.py`) and HACS take `last_version` from the newest
     non-draft, non-pre-release release's `tag_name`, record the installed
     version as the tag it installed, and build the asset URL from the tag
     (`releases/download/v3.4.5/odl_designer.zip`).
   - **Comparison is AwesomeVersion**, which strips the `v`:
     `is_newer_version("v3.10.0", "v3.9.0")` is `True`, `"v3.1.0"` parses
     as `SEMVER`, and `AwesomeVersion("v3.1.0") == AwesomeVersion("3.1.0")`
     (measured with the 2026.12 code).
   - **The manifest version is never compared with the tag.** The
     Marketplace only requires it to be loadable after extraction
     (`_check_loadable_manifest`: one of CalVer, SemVer, SimpleVer,
     BuildVer, PEP 440). The releases guide's "use the same version in
     manifest.json as in the tag" is advice; `3.4.5` vs `v3.4.5` is the
     same version to AwesomeVersion.
   - **Precedent in the default catalog:** `alandtse/alexa_media_player` —
     latest release `v5.24.1` with asset `alexa_media.zip`, `hacs.json`
     `zip_release: true`, manifest `"version": "5.24.1"`.
4. **Mixed-purpose repo.** The repo also publishes the npm package and the
   GitHub Pages site. The integrations guide's rule is "one integration per
   repository" (met). The repository-structure page also says a repository
   holds one item of one type — read literally about HACS categories, which
   this repo meets (only `integration`). No page addresses non-HACS content
   (npm, a website). UNVERIFIED; MAINTAINER ACTION to accept the risk of a
   catalog reviewer reading it otherwise (fallback: a thin release-only repo).
5. **Brand images.** The maintainer confirmed (2026-12-05) that the
   product logo `src/assets/logo.webp` (792×603, transparent) is his own
   artwork and may be used. HACS's `brands` check
   (`hacs/integration` `validate/brands.py`) passes when
   `custom_components/<domain>/brand/icon.png` is in the repository tree, and
   only otherwise falls back to the brands repository. `ha/tools/brand_images.py`
   pads the logo onto a transparent square for the icons (no distortion) and
   keeps its aspect ratio for the logos, downscaling only;
   `ha/tests/test_brand_images.py` fails when the committed images are stale.
   **Why the Marketplace page shows "icon not available" for a custom
   repository (2026-12-13, read from Home Assistant 2026.12.0).** The
   repository page asks `/api/brands/marketplace/<domain>/icon.png`
   (`components/brands/__init__.py`, `BrandsMarketplaceView`). That view
   serves the `brand/` folder of an integration only once it is *installed*
   (`_serve_from_custom_integration`); for one that is not, it asks the
   brands CDN (`brands.home-assistant.io/<domain>/icon.png`, then
   `.../marketplace/<domain>/icon.png`) and, failing both, serves the
   CDN's "icon not available" placeholder. A custom repository is in
   neither CDN path (both answer 404 for `odl_designer`), and the shipped
   zip does contain `brand/icon.png`, so nothing inside this repository can
   change the page of a not-yet-installed custom repository: the icon
   appears after installing it, or once the repository is in the Marketplace
   catalog (how the CDN is fed from the catalog is not documented: UNVERIFIED).
   Also UNVERIFIED on a live system: that the tile shows the icon after
   install.
6. **Local install exactly as the Marketplace does it (2026-12-05).**
   `APP_VERSION=9.8.7 node tools/createRelease.ts --dry-run`, twice:
   identical checksums for all three `.sha256` assets
   (`odl_designer.zip` `6acf5d48…6d66`). That zip was extracted with the
   Marketplace's own `_check_archive_size`, `resolve_in_directory` and
   `extractall`, then `_check_loadable_manifest`, into a throwaway config
   next to stock 4.0.0 (from the pinned `opendisplay.zip`). A real
   `hass` 2026.12.0 started on it: config flow `user` → `create_entry`,
   entry `loaded`, panel `odl-designer` (`custom`, "Visual Designer")
   registered, panel module and library served (HTTP 200),
   `manifest/get` reports version `9.8.7`, no `odl_designer` or
   `opendisplay` errors in the log.

## Release cadence: every merge is an update

Every push to `main` cuts a release ([`releasing.md`](releasing.md)), and
every release carries `odl_designer.zip`. The Marketplace gives each
installed repository an update entity, so **every merge — docs, CI, demo,
designer UI — shows up under Settings → Updates** as a Visual Designer for OpenDisplay
update, with GitHub's generated notes as its release notes. Users who want
fewer can skip a version on the update entity. "Install another version"
lists at most the last 30 releases (both the Marketplace and HACS request
30), which at this cadence is weeks, not months. The cadence is unchanged
by this work; options for the maintainer:

| Option | Effect | Assessment |
|--------|--------|------------|
| A. Accept (current) | Every release is an update | The designer **is** the panel's content and its version is baked into every build, so most releases do change what users get. Zero extra machinery. |
| B. Attach the zip only when integration-relevant paths changed | Newer releases without the asset | **Breaks installs.** The Marketplace installs the newest release's tag and downloads `releases/download/<tag>/odl_designer.zip`; a release without it fails "file not downloaded" for new installs **and** updates. Rejected. |
| C. Publish releases with no integration-relevant change as GitHub **pre-releases** (still with the zip) | The Marketplace offers them only to users who turned on pre-releases; npm and Pages are unaffected (they key on the tag) | Workable: a tested `tools/` decision on the diff since the last full release (`src/`, `custom_components/`, `package-lock.json`, …). Byte comparison cannot decide it — `APP_VERSION` is baked into the library, so every build differs. Costs: GitHub's "Latest" badge then marks the last full release, and pre-releases drop out of the 30-release window for normal users. |
| D. Do not release `docs:`/`ci:`/`test:`-only pushes at all | Fewer releases on every channel | A change to `tools/releaseVersion.ts` and to "every push releases"; affects npm and Pages too. |
| E. A separate, release-only integration repository | Own cadence | Also settles experiment 4; adds a second pipeline. |

**Recommendation:** ship with A. Revisit with C if users report update
noise — it is the smallest change that reduces noise without touching npm,
Pages or the version rule. MAINTAINER ACTION: decide.

## Provable only at the first release

- `gh release create` uploading nine assets (the zip among them) from the
  blobless `version` job on Linux; `assemble:ha` there is the same Node
  path as locally.
- A Marketplace install and update from the real release URL (the local
  experiment used the same zip bytes and the same extraction code, not the
  download).
- The catalog bot's checks (Releases, Owner, lint) — they run on the
  catalog PR.

**If the first release goes wrong:** creation failed → "Re-run failed jobs"
on the `version` job (gh publishes only after every asset uploaded and
deletes the draft on failure, so nothing was tagged and the re-run creates
the release); a published release missing the zip (only by hand or
outside tooling) → re-run, and reconcile uploads it; broken zip → fix forward, and
meanwhile mark that release pre-release by hand so the Marketplace stops
offering it; wrong `hacs.json` → fix forward (the Marketplace reads
`hacs.json` at the release tag). Full table:
[`releasing.md`](releasing.md#failure-and-recovery).

## Catalog submission (MAINTAINER ACTION)

Prerequisites: the packaging work merged, and a release cut **after** a
green `ha-validate` run (hassfest + HACS action, nothing ignored) that
carries `odl_designer.zip` and installs as a custom repository.
`ha-validate` runs on pull requests only (`pages.yml`), so the run to link
is the one on the PR whose merge cut that release — it ran before the
merge, hence before the release.

1. From the **personal** account `schlomo` (not an organization — the PR
   must stay editable by the HACS team), fork
   [`hacs/default`](https://github.com/hacs/default) and branch from
   `master`.
2. Edit the file **`integration`** (a JSON list). Insert
   `"schlomo/odl-drawcustom-designer"` in case-insensitive alphabetical
   order — the `lint sorted` check runs
   `sorted(content, key=str.casefold)`. On 2026-12-05 that is between
   `"schadom/ha-weider"` and `"schlusenbaum/hauswacht"`.
3. Open the PR, title e.g. `Adds new integration [schlomo/odl-drawcustom-designer]`,
   and fill in the template completely:
   - [x] I've read the publishing documentation.
   - [x] I've added the HACS action to my repository.
   - [x] (For integrations only) I've added the hassfest action to my repository.
   - [x] The actions are passing without any disabled checks in my repository.
   - [x] I've added a link to the action run on my repository below in the links section.
   - [x] I've created a new release of the repository after the validation actions were run successfully.

   Links:
   - Link to current release: `https://github.com/schlomo/odl-drawcustom-designer/releases/tag/vX.Y.Z`
   - Link to successful HACS action (without the `ignore` key): that PR's
     `ha-validate` job run
     (`https://github.com/schlomo/odl-drawcustom-designer/actions/runs/<run-id>/job/<job-id>`)
   - Link to successful hassfest action (if integration): the same job
     (both actions are steps of `ha-validate`)
4. Mark it **ready for review** (drafts are not reviewed). Do not request
   reviews. Expect months.

The catalog's automated checks, as `hacs/default`'s workflows define them
(read 2026-12-05 via `gh api`):

- `checks.yml` ("Check"): **Owner** (submitter is the owner or a major
  contributor), **Editable PR** (`maintainer_can_modify`), **Releases**
  (≥ 1 release), **Removed repository**, **Existing repository**, **Core
  domain conflict** (`odl_designer` is not a core domain), **Hassfest**
  (runs `ghcr.io/home-assistant/hassfest:latest` on a clone of the
  **default branch** and **fails on any `[WARNING] [BRAND_IMAGES]` line** —
  this repository's `ha-validate` hassfest log has none: "Invalid
  integrations: 0", no brand warning), **HACS action** (`hacs/action@main`
  on the repository), and **Action checks completed**, which fails if any
  of these failed.
- `lint.yml` ("Lint"): **JQ** (every category file parses), **JSON
  schema**, **Sorted** (`scripts/is_sorted.py`, `str.casefold` order).

The HACS action's one earlier warning ("The integration manifest has no
categories") is fixed: the manifest declares a category (experiment 2).
Check the linked run is warning-free before submitting.

## Remaining maintainer actions

- Decide the [release cadence](#release-cadence-every-merge-is-an-update) option.
- Make `ha-companion` and `ha-validate` **required** status checks on
  `main` (repository settings). Fork-safe: on fork PRs `ha-validate` runs
  hassfest only (experiment 2). The release job deliberately does not rerun
  the Python legs (it stays Node-only, see ADR-019), so these PR checks are
  what keeps an integration that fails its tests out of a release.
- Accept or mitigate the mixed-purpose risk (experiment 4).
- Submit the catalog PR ([above](#catalog-submission-maintainer-action)).
