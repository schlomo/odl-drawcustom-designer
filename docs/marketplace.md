# Distributing the Home Assistant companion (HACS / Marketplace)

Status of everything needed to install `custom_components/odl_designer`
([ADR-019](adr/ADR-019-ha-companion-integration.md),
[`ha-companion.md`](ha-companion.md)) through HACS — first as a **custom
repository**, later from the **default catalog**. This is a checklist, not a
roadmap: open work is tracked in GitHub issues.

Marks: **DONE (PR 1)** — in the companion PR · **PLANNED (PR 2)** — designed
below, not built · **MAINTAINER ACTION** — needs a human with repo/org rights
or a policy call · **UNVERIFIED** — the docs do not say and no experiment
settled it.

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
[action](https://www.hacs.xyz/docs/publish/action/).

## (a) Install as a custom repository

| Requirement | Status |
|-------------|--------|
| Public GitHub repo | DONE (already) |
| `custom_components/<domain>/` at repo root | DONE (PR 1) — `custom_components/odl_designer/` |
| Exactly one integration in the repo | DONE (PR 1) — the only `custom_components/` entry |
| `README.md` in root | DONE (already) |
| `manifest.json` with `domain`, `name`, `version`, `documentation`, `issue_tracker`, `codeowners` | DONE (PR 1) |
| Domain does not replace a core domain | DONE (PR 1) — `odl_designer` is not a core domain (stock `opendisplay` is the one that does) |
| `hacs.json` in repo root — "cannot install or update" without it | PLANNED (PR 2) — deliberately absent: with no release zip, HACS would install the **source** tree, which has no assembled frontend and fails setup |
| Installed content is the assembled integration | PLANNED (PR 2) — `zip_release` (below) |
| A loadable `version` in the installed manifest | DONE (PR 1) for assembly (stamped from `APP_VERSION`); PLANNED (PR 2) for the release zip |
| Releases | Optional for custom install; PLANNED (PR 2) anyway because the zip lives on the release |
| Download under 100 MiB / 50,000 files | DONE — assembled dir is ~6 MB, 19 files |

## (b) Default catalog (`hacs/default`)

| Requirement | Status |
|-------------|--------|
| Everything in (a) | PLANNED (PR 2) |
| HACS action passes **with no `ignore`** | DONE (PR 1) for the other 7 checks; PLANNED (PR 2) for `hacsjson`; MAINTAINER ACTION for `brands` and `topics` (below) |
| hassfest passes | DONE (PR 1) — CI job `ha-validate`; locally 0 invalid for source and assembled dirs |
| At least one full GitHub release (tag alone is not enough) | PLANNED (PR 2) |
| Repo description | DONE (already) |
| Issues enabled | DONE (already) |
| Repo topics | MAINTAINER ACTION — repo has none (e.g. `home-assistant`, `hacs`, `integration`, `opendisplay`) |
| OSI licence GitHub detects | DONE (already) — Apache-2.0 |
| Brand icon: `custom_components/odl_designer/brand/icon.png` (HA 2026.3+), else brands repo | MAINTAINER ACTION — see experiment 5 |
| Catalog PR from the owner's **personal** account, `integration` file, alphabetical, template complete with links to release + passing action runs | MAINTAINER ACTION — after PR 2 ships a release |
| Repo holds "one item of one type" | MAINTAINER ACTION / UNVERIFIED — see experiment 4 |
| Review time | Months, per the catalog page |

## Experiments

1. **hassfest and `dependencies: ["opendisplay"]`.** Ran hassfest
   (HA core 2026.12.0, `python -m script.hassfest --action validate
   --integration-path …`) on both manifests. `dependencies: ["opendisplay"]`
   **passes** — only because hassfest resolves `opendisplay` to Home
   Assistant's **built-in** OpenDisplay integration, which has no
   `drawcustom`. At runtime that dependency would set up the built-in one
   when stock is missing, and our translated "stock missing" abort could
   never show. Chosen: `after_dependencies: ["opendisplay", "recorder"]` plus
   an explicit check (ADR-019). Final manifest: 0 invalid. The Marketplace
   docs say nothing about custom-to-custom `dependencies` (UNVERIFIED either
   way). Side finding: hassfest on the stock 4.0.0 zip fails its
   requirements check (`py-opendisplay>=8.8.0` vs core's pinned `8.3.1`) —
   stock's own issue, irrelevant to us.
2. **HACS action in CI.** `hacs/action@22.5.0`, `category: integration`, in
   `pages.yml` job `ha-validate`. First run with `ignore: hacsjson brands`
   (PR #204): **7 of 8 checks passed** — `license`, `information`, `issues`,
   `archived`, `integration_manifest`, `integration_categories`,
   `description` — and only `topics` failed ("The repository has no valid
   topics"). So `topics` joined `ignore` until the maintainer sets repo
   topics. Without `hacsjson` in `ignore` the action cannot pass — the check
   exists to require the file — so turning it back on is PR 2's job. Note:
   the `22.5.0` tag pins the action wrapper only; it pulls the
   `ghcr.io/hacs/action:main` image, so the checks themselves float.
3. **`v`-prefixed tags.** This repo tags `vX.Y.Z`. No Marketplace/HACS page
   says whether a `v` prefix is stripped before comparing with the manifest
   or with `homeassistant`. HACS compares with AwesomeVersion, which parses
   `v1.2.3`; the pages only *recommend* that tag and manifest versions match
   and state no enforcement. UNVERIFIED until PR 2's first release is
   installed through HACS; the manifest carries the bare `X.Y.Z`.
4. **Mixed-purpose repo.** The repo also publishes the npm package and the
   GitHub Pages site. The integrations guide's rule is "one integration per
   repository" (met). The repository-structure page also says a repository
   holds one item of one type — read literally about HACS categories, which
   this repo meets (only `integration`). No page addresses non-HACS content
   (npm, a website). UNVERIFIED; MAINTAINER ACTION to accept the risk of a
   catalog reviewer reading it otherwise (fallback: a thin release-only repo).
5. **Brand icon.** The only candidate in the repo is `public/favicon.webp`
   (256×236, WebP, opaque, provenance and licence not recorded). The brands
   spec asks for a square, trimmed PNG, 256×256 (`icon@2x.png` 512×512),
   preferably transparent, no Home Assistant branding. Not added: MAINTAINER
   ACTION to supply an icon with known provenance. Until then `brands` stays
   in `ignore`.

## PR 2 design: release packaging

Constraint: the release pipeline's contract in
[`releasing.md`](releasing.md) holds — one version computed once, `npm` and
`pages` jobs untouched and independent, every publish step idempotent.

1. **Build in the `version` job.** `tools/createRelease.ts` runs
   `npm run build:ha` (it already runs `build:lib` with `APP_VERSION`) after
   the library build, so the integration and the library come from the same
   bytes and the same version.
2. **Zip it.** New tested tool function zips
   `dist-ha/custom_components/odl_designer/` **contents** (manifest at zip
   root — the integration folder layout the Marketplace extracts into) into
   `dist-ha/odl_designer.zip`, with fixed timestamps, sorted entries and
   fixed permissions so the zip is **byte-reproducible** at a given
   `APP_VERSION`. Reproducibility matters because of point 5.
3. **Asset name:** `odl_designer.zip` (constant, not versioned — HACS's
   `filename` is a fixed string). Plus `odl_designer.zip.sha256`, following
   the existing `.sha256` convention.
4. **`hacs.json`** (repo root):
   ```json
   {
     "name": "ODL Designer",
     "zip_release": true,
     "filename": "odl_designer.zip",
     "homeassistant": "2026.11.0",
     "hide_default_branch": true
   }
   ```
   `homeassistant` = the `min-ha` test leg's version; a test asserts the two
   agree so the floor cannot drift from what CI proves. `hide_default_branch`
   because the default branch is the unassembled source.
5. **Release assets + reconciliation.** Add both names to
   `RELEASE_ASSET_NAMES`. `gh release create` uploads them with the rest;
   the `already-released` reconcile path then covers them for free, and its
   "an existing checksum must match the fresh build" rule applies to the zip
   too — hence point 2. Re-running a failed `version` job stays the recovery
   path.
6. **Stamping.** Already in PR 1: `manifest.json` `version` = `APP_VERSION`
   without the `v`; panel and library URLs carry the content token.
7. **npm and Pages untouched.** `tools/publishNpm.ts` downloads only the
   release assets it names, so the zip never reaches npm, and Pages never
   reads release assets; neither job changes.
8. **CI.** Drop `hacsjson` from `ha-validate`'s `ignore` in the same PR;
   drop `brands` and `topics` when the icon and topics land. A tool test asserts the zip extracts to
   exactly the assembled directory.

**Risk — every push to `main` is an integration update.** Auto-release cuts
a release on every merge, so every merge (docs, demo, designer UI) offers HA
users an "update" of ODL Designer, mostly with no integration change. Options
for the maintainer (MAINTAINER ACTION, not settled here): accept it (the
designer *is* the panel's content, so most releases do change what users
see); or skip zip attachment when nothing under the integration or library
changed — rejected by default because a release without the asset breaks
HACS installs of that version.
