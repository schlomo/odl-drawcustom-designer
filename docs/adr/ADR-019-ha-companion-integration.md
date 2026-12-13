# ADR-019: Home Assistant companion integration (`odl_designer`)

## Status

Accepted — maintainer decisions for the companion integration (PR 1 of 2).
Extends [ADR-010](ADR-010-ha-embed-mode.md) (HA embed), [ADR-017](ADR-017-host-adapter-seam.md)
(host-adapter seam) and [ADR-018](ADR-018-host-ui-seam.md) (host UI seam): the
companion is the first real host that is not a demo page. Release packaging
(the integration zip on the GitHub release, `hacs.json`) followed in PR 2
([Release packaging](#release-packaging), [`docs/marketplace.md`](../marketplace.md)).

## Context

The designer ran inside Home Assistant only through a fork of the OpenDisplay
integration (`schlomo/OD_Home_Assistant_Integration`) that vendored the
designer bundle and added a panel. A fork has to be rebased onto every stock
release and replaces the stock integration for its users.

Goal: a separate **companion** integration that installs *beside* the
unmodified stock `opendisplay` custom integration (>= 4.0.0), adds the
designer as a sidebar panel, renders previews itself and sends through stock's
public `opendisplay.drawcustom` action. It must never break stock.

Facts that shaped the design (measured, not assumed):

- **Home Assistant core ships its own `opendisplay` integration** (2026.12:
  `py-opendisplay==8.3.1`, `upload_image` only, no `drawcustom`, no cached
  device config). The stock *custom* integration overrides it (hassfest warns
  "Domain collides with built-in core integration"). "Is `opendisplay`
  installed?" is therefore the wrong question; the right one is "is the
  **custom** `opendisplay` >= 4.0.0 installed?".
- **hassfest accepts `dependencies: ["opendisplay"]`** — but only because it
  resolves the name to the core built-in integration. At runtime that would
  make HA set up the core integration as our dependency when the custom one is
  missing, and the translated "stock missing" abort would be unreachable.
- Stock publishes **no API for its displays**. The only source of a display's
  geometry, colour scheme and measured palette is the private
  device config that stock writes into `entry.data["cached_state"]` for its
  own sleepy-device cache (`config` JSON in 4.0.0, `config_tlv` bytes since
  4.0.1; [amendment](#amendment-2026-12-13-stock-430)).
- Stock's `drawcustom` defaults (4.0.0 through 4.3.0, `services.py`): background `white`,
  dither `burkes` (names only), `refine_dithering: false`,
  `measured_palette: true`, `tone_compression` absent = off. A `dry-run`
  dispatches `SIGNAL_IMAGE_UPDATED` and overwrites the entity picture — it is
  not a side-effect-free preview.
- HA panels are mounted in `ha-panel-custom`, which is **not positioned**: a
  panel host with `position:absolute; inset:0` covers the sidebar (found in the
  live smoke of this PR). The fork used the same host CSS but did not show the
  bug: its `connectedCallback` also set its **parent's** `position:relative`
  and `height:100%` (restored on disconnect) — read in the fork's source, not
  observed live. The first port dropped that parent patch; the companion now
  sizes itself instead and never touches the parent.
- Home Assistant installs the requirements of an integration's
  `dependencies` **and** `after_dependencies`
  (`homeassistant/requirements.py`, `_async_process_integration`). With
  `opendisplay` in `after_dependencies`, a host where only the built-in
  integration resolves would get core's pinned `py-opendisplay==8.3.1`
  processed on our behalf.

## Decision

### Placement and identity

- `custom_components/odl_designer/` (domain `odl_designer`, name
  "Visual Designer for OpenDisplay" (sidebar "Visual Designer"), `integration_type: service`, `single_config_entry`). Not
  presented as an official OpenDisplay product.
- `manifest.json` has **no `requirements`**: everything it imports
  (`opendisplay` = py-opendisplay, `odl_renderer`) is already installed by
  stock's own requirements. `ha/tests/test_stock_release.py` proves the locked
  test environment satisfies the pinned stock release's requirements.
- `after_dependencies: ["recorder"]` only. `opendisplay` is in neither
  `dependencies` nor `after_dependencies` (Context: both install
  requirements); no ordering on stock is needed, because setup only checks
  the integration and its libraries and displays are read per request.
- Stock presence is checked explicitly (`stock.async_stock_problem`), in this
  order: not installed → `stock_missing`; only the built-in core integration
  → `stock_builtin`; the designer fork (manifest name contains "(fork:" or the
  integration has a `designer/` directory) → `stock_fork`; version < 4.0.0 →
  `stock_too_old`; then `async_get_integration_with_requirements`
  (`stock_requirements` on failure) and an import of `opendisplay`,
  `opendisplay.models.config_json` and `odl_renderer` in the import executor
  (`stock_unusable` on failure). Each aborts the config flow with a
  translated reason and, at setup, raises a translated `ConfigEntryError`
  plus a repair issue that is deleted once stock is fine and when the entry
  is removed. **Every one of these messages ends with the concrete next
  steps for its case** (Marketplace install, confirm replacing the built-in
  integration, restart, add Visual Designer for OpenDisplay again), in all three places
  (`config.abort`, `exceptions`, `issues`); `ha/tests/test_setup_guidance.py`
  fails for a reason without them.
- **Nothing stock-dependent is imported before that check.** `__init__.py`,
  `config_flow.py` and `stock.py` import no stock library at module level;
  the views and the WebSocket command live in `endpoints.py`, imported in the
  import executor only after the check passed. Otherwise a host without
  stock's libraries fails with `ModuleNotFoundError` before any translated
  message can show (`test_config_flow.py` evicts the modules and removes each
  library to prove it).

### One coupling module

All knowledge of stock's private state lives in
[`custom_components/odl_designer/stock.py`](../../custom_components/odl_designer/stock.py)
and nowhere else: the domain/version floor, the `cached_state` key paths of the device config
(parsed with py-opendisplay's own parsers), the device ↔ entry
mapping (device registry → bluetooth MAC → stock entry by unique id), which
entries stock can send to (LOADED) and why another one cannot be offered. Any surprise raises `StockLayoutError` naming the entry
title and the missing key — never a guessed display. Tests run it against
entries the **real pinned stock release** set up (see Testing).

### Panel and endpoints

- Panel registered in `async_setup_entry` (`panel_custom`, `require_admin:
  False`, sidebar "Visual Designer", `mdi:draw`), removed in `async_unload_entry`.
- HTTP views (`/api/odl_designer/render`, `/api/odl_designer/asset`) and the
  WebSocket subscription `odl_designer/subscribe_displays` require auth. HA cannot unregister
  views, so they are registered once and answer **404** while no entry is
  loaded. Static files (`/odl_designer_static/…`) are the only unauthenticated
  path.
- Capabilities come from the companion's own `odl_designer/subscribe_displays`
  subscription (stock entities are never queried for them): one `targets`
  entry per LOADED stock display, mapped to ADR-018's `HostDisplaySpec` (base
  rotation applied, palette from py-opendisplay's measured palette). It sends
  the current list on subscribe and again whenever a stock config entry
  changes (`SIGNAL_CONFIG_ENTRY_CHANGED`: load, unload, `cached_state`
  update) or a device of a stock entry changes in the device registry
  (other devices' events are ignored). Rebuilds are coalesced: one runs at a
  time, any number of changes during it cause exactly one more, each reads
  the state current when it starts, and an unchanged list is not resent. A
  display that cannot be described is left out, logged with its entry id and
  named in the event's `error`; even a failure outside any one display
  becomes an error event, never a dead subscription. The panel mounts on
  whatever comes first (first event, confirmed subscription, refusal), says
  it is waiting until a list arrives, calls `setTargets` per event, and drops
  events and unsubscribes from a previous connection, so a slow answer for
  a disconnected panel can never mount it with an empty or stale list. A
  refused subscription (e.g. the companion still starting) is retried on a
  later `hass` whose config or connection changed — no timer. A one-shot
  read was replaced because a display set up while the panel was open
  stayed invisible until a reload.
- A failed install of stock's requirements (e.g. offline at boot) is fatal
  with a repair issue telling the user to restart Home Assistant once it is
  online: HA records the failure (`install_failure_history`) and refuses
  every later attempt without running pip until a restart, so a setup retry
  could never succeed. HA's `async_clear_install_history` exists but clears
  every integration's history; a custom integration has no business doing
  that. A successful setup removes any earlier stock repair issue.

### Preview is the companion's own render

The render view runs `odl_renderer.generate_image` and py-opendisplay's
`prepare_image` **in the executor**, with the **send path's defaults** pinned
in `const.py` and asserted against stock's schema (`test_send_parity.py`).
It never calls stock's `dry-run` (that overwrites the entity picture) and never
dispatches to stock entities. The PNG is the **logical drawing surface** the
embed preview contract asks for (`src/embed/types.ts`, `HostDisplayGeometry`:
"never the raw physical panel size"): py-opendisplay's `preview_image` of the
device-facing frame, as stock's own preview does. Pixel parity with what
stock would send is a test, not a claim: `test_rotation_parity.py` compares
the PNG with `preview_image` of the frame stock's own `_prepare_frame`
produced during a real `drawcustom` dry-run, **and** turns the PNG back onto
the panel grid and compares it with that frame, for every base rotation ×
user rotation.

Accepted limit (maintainer ruling, 2026-12-05): an upright preview cannot tell
a 90° from a 270° mounting. No extra machinery preserves it.

The Virtual display has no device: the panel sends its size and the
py-opendisplay colour scheme of the colour mode the user picked
(`HostRenderOptions.colorMode`; `rgb` is refused — no e-paper palette).

### Sending goes through stock's public action

`opendisplay.drawcustom` with `device_id`, names-only `dither`, empty tone =
tone compression off, `refresh_type: full`, `drive_mode: default`
([amendment](#amendment-2026-12-13-stock-430)). The panel never speaks to devices.
"Copy action YAML" produces the same call data as YAML.

### `/local/` and allowlists

`/local/<x>` resolves to `hass.config.path("www/<x>")` exactly as the HA
frontend serves it (percent-decoded, query/fragment stripped; `..`, NUL and
empty references are left unchanged so the allowlist rejects them). Twin
implementations (Python `local_paths.py`, TS `src/ha-panel/localPaths.ts`)
share one table, `tests/fixtures/ha/local-references.json`. Every file read
goes through `hass.config.is_allowed_path`, every URL through
`allowlist_external_urls` — mirroring upstream OpenDisplay PR #149, which
stock 4.0.0 does not yet enforce on send (so preview can be stricter than
send until that lands). Fonts are looked up in `<config>/www/fonts`,
`<config>/media/fonts`, `/media/fonts`. The panel sets `hostOwnsAssets`:
uploads are off because the browser's IndexedDB is not where HA renders from
(AGENTS.md "write affordance" rule).

### Who may read what (`access.py`) — pending maintainer confirmation

The allowlists are the outer limit for everyone, checked on the
**symlink-resolved** path. Inside them, **non-administrators** may read only
what Home Assistant already shows every user: `<config>/www` (public as
`/local/`), the media directories and the font directories; any other
allowlisted directory and every URL fetch are **administrator-only**, for the
asset view (raw bytes) and the render (dithered pixels) alike. A refusal reads
"… is not available to non-administrator users …" whether the file exists
or not. This is a deliberate policy call baked in for the maintainer to
confirm.

- **Fonts: stock parity for everyone.** Stock 4.0.0's `drawcustom` loads
  fonts by name from `<config>/www/fonts`, `<config>/media/fonts` and
  `/media/fonts` for any caller, with no allowlist. A preview that refused
  what the send uses is a false error, so the **resolved** font directories
  are readable in their own right, for administrators and non-administrators
  (`access.may_read_font`): a file whose symlink-resolved path lies inside a
  resolved font directory is a readable font, which also follows a font
  directory that is itself a symlink. Outside them, the normal file rule
  applies (a symlinked font FILE pointing elsewhere is still refused). The
  exemption is for fonts only: an image under a font directory goes through
  `may_read_file`. odl-renderer loads a name found in its `font_dirs`
  without calling `allow_source`, so the render still passes **no**
  `font_dirs`: `render.vet_fonts` resolves every `font`/`font_name` itself,
  checks it with `may_read_font`, and admits exactly those vetted paths in
  `source_guard`. A name found nowhere is left to the renderer only when it
  is one of the renderer's built-in fonts; any other is a `RenderError`
  naming the font (stock's send fails on it too, and the renderer's own
  message would show server paths). The asset view uses the same `find_font` / `may_read_font`.
- **Images are bounded:** a `dlimg` decoding to more than
  `MAX_SOURCE_PIXELS` (25,000,000) is refused before decoding, its size read
  from the header (data: URIs and readable files). It fails closed: a data
  URI is parsed exactly as odl-renderer parses it (base64 only, split at the
  first `;base64,`), and a source whose size cannot be read is refused,
  never handed to the decoder. URL images (administrators only) are bounded
  by odl-renderer's 32 MB download cap and Pillow's decompression-bomb
  limit only.
- **Deliberate divergences from stock's send** are listed in
  docs/ha-companion.md "Limits": allowlists for administrators too, the
  non-administrator share, plot permissions and the 31-day cap, the image
  bound.
- **Plot history** goes through the requesting user's `POLICY_READ` per
  entity, the filter Home Assistant's history API applies; a refused entity
  is an explicit render error, never an empty plot. `duration` is bounded to
  31 days (`MAX_PLOT_DURATION_SECONDS`; the recorder keeps 10 by default).

### Work survives navigation (persistence)

Sidebar navigation destroys the panel element. The panel mounts with the
embed `persistence: { key: "home-assistant-panel" }` option (a domain-neutral
addition to the public `MountOptions`, docs/embedding.md): the design and the
shared variables live in their own IndexedDB database,
`odl-drawcustom-designer-mount-home-assistant-panel`, never the standalone
designer's. Simulator values are not kept while a host pushes states (they
are the host's). The user's display choice is kept with the work and
restored as the user's own when the panel's first non-empty `setTargets()`
push (its subscription's first list) offers it; a later list never applies it
(ADR-018 amendment 2026-12-06). No new embed surface: no initial
selected-target option and no `selectTarget()` method, which would have been
a second display channel. Pending writes flush on
`destroy()`, and the panel destroys its mount on `pagehide` so a reload
loses nothing; a back/forward-cache restore mounts again.

The keyed store (`src/embed/mountStore.ts`) fails visibly, never silently:

- no IndexedDB: persistence is off and the mount shows a notice;
- a failed open or read: persistence is off for that mount and **nothing is
  written**, so stored work that a newer designer wrote, or that failed to
  load for a transient reason, is never overwritten; a keyed store is also
  never deleted on an open failure (`wipeOnOpenFailure: false`) — only the
  standalone store keeps its wipe-and-recover path;
- a failed write: one console error and a notice; editing goes on, a later
  successful write clears it.

`DesignerStatus.persisted` tells the host whether every edit has been
committed to the store (nothing debounced, nothing in flight, no failed
write, no property field holding a draft); the panel warns on `beforeunload`
for edits while it is false. The shell writes a debounced (already
committed) edit at once when the page becomes hidden, and leaves focus and
property-field drafts alone then; the mount commits a focused property
field or variable rename, and flushes the YAML editor's pending parse, before
it unmounts on `destroy()` (sidebar navigation fires no `beforeunload`). The
storage layer's per-table write chains no longer stay rejected after one
failed write, so a later write — on any database — still runs. The
store's database connection is closed through the mount's one teardown list
after pending writes settle, on `destroy()` and on a failed mount alike.

### Panel frontend: no vendored bundle

The panel is TypeScript in [`src/ha-panel/`](../../src/ha-panel/) — the
**only** place in `src/` that may speak Home Assistant vocabulary (entity,
service, `hass`). `src/embed/` stays domain-neutral (ADR-018). It imports the
public `mount()` from `src/embed/index.ts`, marked **external** by
`vite.ha.config.ts`, so the panel module stays small and loads the unmodified
library bundle at runtime. Nothing in git is a built artifact:
`tools/assembleHaIntegration.ts` (tested, run by `npm run build:ha`) produces
`dist-ha/custom_components/odl_designer/` from

- the Python source (minus caches),
- `frontend/odl-drawcustom-designer.js` = `dist-lib` **byte-identical**,
- `frontend/odl-designer-panel.js` with its one library import rewritten to
  `?v=<token>`,
- `frontend/build.json` `{token, version}`; `token` = first 16 hex of
  sha256(lib ‖ panel), so every changed byte changes every URL,
- `manifest.json` `version` stamped from `APP_VERSION` (`0.0.0-dev` →
  `0.0.0`, or `0.0.0+pr.<n>` on a pull request run; anything not `X.Y.Z`
  fails loudly),
- `LICENSE`, `NOTICE`, generated `THIRD_PARTY.md` (same generator as the
  release, `buildThirdPartyMarkdown`).

The companion reads `build.json` at setup and registers the static path with
long-lived cache headers; the panel `module_url` carries `?v=<token>`. A
source checkout without assembly fails setup loudly (`FrontendNotAssembled`).
The panel's custom element is `display:block; position:relative;
height:100dvh` — never absolutely positioned, and it never styles its parent
(Context). When Home Assistant sets `narrow`, a top bar shows a menu button
that dispatches `hass-toggle-menu` (bubbling, composed), as HA's own panels
do. The displays list is re-read when the device registry object changes;
a failed read is retried on the next update, and only the newest read may
land.

**The tested procedure is the shipped procedure:** pytest runs against the
**assembled** directory, not the source tree, and refuses to run when the
assembly is older than any source file.

### Python toolchain

`ha/` holds the Python test project (`pyproject.toml`, `uv.lock`, `tests/`),
outside `custom_components/` so nothing test-only ships. Dependencies are
exact pins: `pytest-homeassistant[bluetooth]` per leg, `py-opendisplay`,
`odl-renderer`, `ruff`. Two `uv` dependency groups, declared conflicting:

| Leg | Command | HA |
|-----|---------|----|
| dev | `npm run test:ha` | 2026.12.0 (current) |
| min | `npm run test:ha:min` | 2026.11.0 (oldest supported) |

Both legs fetch the **pinned stock release** first (`tools/haStock.ts`:
version, URL, sha256; mismatch fails before extraction; cached under
`.cache/ha-stock/`), and load it as a real custom integration beside the
companion. `npm run lint:ha` runs ruff on `ha/` and the integration.

### CI

Two jobs in `.github/workflows/pages.yml`, no logic in YAML:

- `ha-companion`: `npm ci`, `build:ha`, `lint:ha`, `test:ha`, `test:ha:min`,
  then uploads `dist-ha/odl_designer.zip` as the workflow artifact
  `odl_designer-pr-<n>` (amendment 2026-12-13 below).
- `ha-validate`: `home-assistant/actions/hassfest` and `hacs/action`
  (`category: integration`, nothing ignored since PR 2).

Brand images (`custom_components/odl_designer/brand/`, HA 2026.3+ and HACS's
`brands` check) are derived from the maintainer's own logo
`src/assets/logo.webp` by `ha/tools/brand_images.py` (`npm run brand:ha`);
`test_brand_images.py` fails when a committed image is stale.

### Release packaging

PR 1 left the release pipeline unchanged; PR 2 added the install channel:

- `tools/createRelease.ts` (the `version` job) builds the integration from
  the same library build (`assemble:ha`, manifest `version` = release
  version without `v`) and attaches `odl_designer.zip` + `.sha256` to every
  release (`RELEASE_ASSET_NAMES`, so the reconcile path covers them). npm
  and pages jobs unchanged.
- `tools/haIntegrationZip.ts` writes the zip: integration files at the zip
  root (Marketplace/HACS extract it into `custom_components/odl_designer/`),
  byte-reproducible (fixed metadata, sorted entries, pure-JS deflate), and
  refuses unstamped versions, missing files and development leftovers.
- Root `hacs.json`: `zip_release`, `filename`, `homeassistant` = the
  `min-ha` leg (tied by `ha/tests/test_release_package.py`),
  `hide_default_branch`.
- **The release job stays Node-only** — no `uv`, no Python legs. A release
  job that also had to fetch Home Assistant wheels and the stock release
  would make every npm/Pages release hostage to PyPI and GitHub downloads
  for a check the PR's `ha-companion` job already ran on the same tree.
  Making `ha-companion`/`ha-validate` required checks is the maintainer's
  lever (repository settings).
- Every merge is therefore an integration update for Home Assistant users;
  the cadence options are in [`docs/marketplace.md`](../marketplace.md#release-cadence-every-merge-is-an-update).

## Consequences

- Users keep the stock integration and its update path; removing the
  companion leaves stock untouched. Migration from the fork: remove the fork,
  install stock, install the companion; stock config entries and devices are
  keyed by domain + MAC and survive (`docs/ha-companion.md`).
- A stock release that changes the private cache layout breaks **display
  discovery** loudly (errors naming the entry) but not sending. Bumping
  `STOCK_RELEASE` in `tools/haStock.ts` reruns every coupling and parity test
  against the new release — that bump is the upgrade procedure.
- The before-finishing gate grows: `npm run build:ha && npm run lint:ha &&
  npm run test:ha && npm run test:ha:min` (AGENTS.md). Contributors need `uv`
  and `unzip` on `PATH`.
- `src/ha-panel/` is not part of the npm package and adds nothing to the
  embed public surface.
- Known limits: the upright preview cannot tell a 90° from a 270° mounting;
  work is kept per browser; templates are
  pre-rendered through HA's `render_template` (live states, not mocks).

## Alternatives considered

- **Keep the fork** — rejected: permanent rebase cost, replaces stock.
- **`dependencies: ["opendisplay"]`** — rejected (Context): resolves to the
  core integration.
- **Upstream the panel into stock** — not ruled out; the companion is the
  route that needs nobody's permission. ADR-018's seam keeps either open.
- **Vendor the built bundle into git** (as the fork did) — rejected: derived
  files in git drift; assembly is a tested tool instead.
- **Use stock `dry-run` for preview** — rejected: side effects on the stock
  entity, couples preview to a device being reachable.
- **Python `requirements` in the manifest** — rejected: would let the
  companion pull a different py-opendisplay than stock and break it.

## Amendment 2026-12-13: stock 4.3.0

The companion was built against stock 4.0.0. Five stock releases followed in
five days (4.0.1 to 4.3.0) and the pin did not move, so CI tested a release
no new user installs. Measured by moving the pin to each release and running
the whole suite:

- **4.0.1 moved the cached device config** from `cached_state["config"]`
  (config JSON) to `cached_state["config_tlv"]` (the config bytes, hex) and
  migrates entries at setup (config entry minor version 2). Beside 4.0.1 and
  later the companion listed no display: the designed loud failure
  (`StockLayoutError` naming the entry), and a broken product. `stock.py`
  now reads both layouts, newest first; an entry holds exactly one.
- **4.2.0 added drive modes.** A firmware 3 display that declares modes gets
  a "Display mode" select; `drawcustom` without `drive_mode` is prepared by
  `prepare_drive_mode` for the selected mode, with that mode's colour scheme.
  Measured with a BWR panel declaring a mono mode: the frame stock prepares
  differs from the preview. Decision: the panel's call carries
  `drive_mode: default`, which forces the ordinary upload the preview
  renders (`ha/tests/test_drive_mode_parity.py`). 4.0.0 to 4.1.1 drop the
  unknown key (`extra=vol.REMOVE_EXTRA`; `test_send_e2e.py` passed against
  each). Rejected for now: mirroring the selected mode in the preview. It
  needs the mode's palette on the designer canvas too, which is a feature,
  and it would read `entry.runtime_data`, a second piece of private state.
- Nothing else the companion touches changed: the `drawcustom` defaults, the
  dither vocabulary, `_prepare_frame`, the device/entry mapping and the font
  directories are the same in 4.0.0 and 4.3.0 (the parity tests pass
  unchanged against all six releases).

**Supported range stays 4.0.0 and later.** All six releases pass the suite
with the libraries a new install resolves today (py-opendisplay 8.16.0,
odl-renderer 0.5.17), and 4.0.0 also with its original ones (8.9.1,
0.5.15). Only the pinned release is re-tested on every pull request; the
older ones are a recorded one-time result
([docs/ha-companion.md](../ha-companion.md#following-stock-releases)).

**The pin follows upstream's latest release.** `npm run ha:stock:latest`
(`tools/haStock.ts --check-latest`, tested) fails while the two differ, and
`.github/workflows/stock-drift.yml` runs it daily. It only reports; bumping
the pin in a pull request is what runs the tests. The test libraries
(`ha/pyproject.toml`) are pinned to what the pinned release's requirements
resolve to for a new install.

Not built, proposed: telling the user in Home Assistant when the installed
stock is newer than the release this companion was tested with (the tested
version would be stamped into `frontend/build.json` at assembly and compared
at setup, as a log warning or a repair issue). The two failure modes above
are loud (empty display list with an error) or bounded (`drive_mode:
default`), so it was left for a maintainer decision.

## Amendment 2026-12-13: display name

The user-visible name was "ODL Designer", which is internal jargon. It is now
**Visual Designer for OpenDisplay** for the integration (manifest `name`,
config flow and config entry title, Marketplace `hacs.json`, abort and repair
texts) and **Visual Designer** for the sidebar panel. The name states what the
companion does and which integration it supports; a later release may add
OpenEPaperLink to it. "Visual Designer for OpenDisplay" was chosen over
"OpenDisplay Designer" so it does not read as an official OpenDisplay product.

The domain, folder, zip name, Python identifiers, storage keys and WebSocket
command names stay `odl_designer`: the domain names the shared YAML language
(ODL) and is backend-neutral, and renaming it would orphan existing config
entries. The standalone designer's product name ([ADR-014](ADR-014-product-naming.md))
is unchanged. The full name is defined once in `const.py` (`NAME`), the
panel title once in `const.py` (`PANEL_TITLE`) and once in
`src/ha-panel/panel.ts`; manifest, translations and `hacs.json` repeat it
because Home Assistant reads them as data.

## Amendment 2026-12-13: no display leaves the list silently

**Defect.** A display updated from firmware 2 to firmware 3 through stock's
update entity, then repaired through stock's repair flow, was missing from
the picker with no message, and came back after a browser reload some time
later. A second display on firmware 2 was listed throughout.

**What was measured** (`ha/tests/test_stock_contract.py`, real stock 4.3.0
set up against a simulated display, `ha/tests/simulated_display.py`):

- The config stock caches after the firmware 3 repair is readable: the
  companion lists the display in all three states (firmware 2, firmware 3
  before the repair, firmware 3 after it) and its preview equals the frame
  stock prepares. The hypothesis "the repair writes something `stock.py`
  cannot read" is refuted. The blocks stock wrote match what a real repaired
  display of the same panel reported in stock's diagnostics.
- Stock reloads the config entry when a firmware install ends (`update.py`,
  `async_schedule_reload`) and again when the repair has written the config
  (`repairs.py`). Both are exercised: the tests install through stock's
  update entity (`_async_update_with`; only py-opendisplay's image transfer
  is stood in for) and confirm stock's repair flow. Each reload sets the display up by connecting to it
  (`__init__.py`, `async_setup_entry`). A display stock does not treat as
  deep-sleeping is never set up from the cache: if it does not answer, or
  Home Assistant has no connectable advertisement of it, setup raises
  `ConfigEntryNotReady` and the entry is in `SETUP_RETRY`. Stock registers
  nothing that ends that state; Home Assistant retries on a timer (5 s
  doubling up to 10 min) or at once when its Bluetooth discovery hears the
  display again (`config_entries.py`, `_abort_if_unique_id_configured`).
  Home Assistant logs this at INFO only.
- The companion offered LOADED entries only and said nothing about the
  others. That was the silent path: for the whole retry window the display
  was absent from the list with no banner and no repair issue.

Whether the reported display was in that state during the reported window
is not verified: the available log was WARNING-level and no config entry
state was captured. Why the open page did not show the display again by
itself is not explained by the server side: an open subscription receives
the display leaving and returning in the tests, on the old code as well.

**Decisions.**

1. `async_list_displays` walks **every** stock entry
   (`stock.entries`). An entry stock has not set up is not offered (stock's
   `drawcustom` refuses it) but is returned in `notes` with the reason
   (`stock.not_set_up_reason`: waiting for the display, being set up,
   disabled, failed). An offered display is named too while one of the two
   repair issues exists for which stock's send refuses (`needs_migration_…`,
   `settings_lost_…`; `services.py` asks for exactly these by id, also when
   the user ignored the issue). Stock's other repair issues do not stop a
   send and are not named. An ignored discovery (`SOURCE_IGNORE`) is not a
   display and is skipped. Everything read about one entry happens inside
   that entry's own failure boundary, so one entry cannot empty the list.
   The panel shows the notes in its notice banner. Notes are part of the
   subscription event, so they appear and clear without a reload; the
   subscription also listens to the repair issue registry for stock's
   issues. *(Superseded the same day by "one place for a display's reason"
   below: the reasons are still produced for exactly these displays, but
   travel on the target as `unavailable`; there is no `notes` field and no
   notice banner for them.)*
2. **Still the cache, not `entry.runtime_data.device_config`** (proposed in
   PR 210). For a LOADED entry the two agree: stock writes the cache after
   every live setup, and the contract test compares the companion's preview
   with the frame stock prepares from its runtime config. An entry that is
   not LOADED has no runtime data at all, so reading it would not have
   offered the display either, and offering from the cache alone would offer
   a display the send refuses. One piece of private state stays one.
   *(Partly superseded by "one place for a display's reason" below: a display
   that is not set up is now listed from the cache, marked unavailable, and
   the panel refuses to send to it. The cache stays the one source.)*
3. **The panel owns its resubscription.** It subscribes with
   `resubscribe: false` and subscribes again itself on the connection's
   `ready` event. The library's own resubscription drops a refused one
   without telling the caller (after a Home Assistant restart the command
   is unknown until the companion is set up), which would leave an open
   page with a dead list. Not shown to be what happened in the report.
4. **The simulated display** speaks py-opendisplay's wire protocol below its
   `Transport` (read/write config, firmware version, ident) so stock's real
   setup, cache write, repair flow and `drawcustom` run unmodified. It is
   not firmware: what real hardware does during a firmware install, a
   redraw or a reconnect is assumed, not measured
   ([docs/ha-companion.md](../ha-companion.md#what-the-tests-cannot-see)).

## Amendment 2026-12-13: the header says "Visual Designer"

Inside the panel the designer's header showed the standalone product name.
The embed API gained an optional `title` mount option (ADR-017 host policy
`DesignerHost.title`, required on every adapter; the standalone adapter
passes the product name of ADR-014, which is unchanged). The panel passes
"Visual Designer". The mount never sets `document.title`.

## Amendment 2026-12-13: the daily job tests upstream's latest release

`npm run test:ha:latest` (`tools/haStock.ts --test-latest`) fetches
upstream's latest stock release next to the pinned one and runs the Home
Assistant tests against it, pin unchanged; it runs nothing while the pin is
the latest release. `stock-drift.yml` runs it before the pin comparison, so
"a new release exists" and "the companion is broken beside it" are two
different reds. The unpinned download has no recorded sha256 (nothing to
compare it with); its computed sha256 is printed. So the daily job executes
upstream code nobody here has read. Accepted, because learning of a break on
the day of the release is the purpose; contained, because that job writes no
cache (one saved after untrusted code ran could be restored by the release
workflow, which can publish), checks out without persisted credentials and
holds a read-only token. On a laptop the same command runs that code with
the developer's privileges. The test libraries stay
the pinned release's, so a failure can also mean the new release needs newer
libraries.

## Amendment 2026-12-13: open the display's device

While a display is picked, the designer's display-config header has a button
that opens that display's device page in Home Assistant (maintainer ruling on
placement: left of the lock, not a toolbar action). A display stock cannot
send to now is a target too (next amendment), so it has the same button.

- **No new data.** A target's `id` already is the id of the stock entry's
  device in the device registry (the panel sends to it), so the panel builds
  `/config/devices/device/<id>` from it.
- **Embed side:** `HostTarget.details` + `onTargetDetails` (ADR-018,
  amendment 2026-12-13). The label "Open device" is the panel's; the designer
  has no such word.
- **A new browser tab, not in-app navigation.** The open design would survive
  in-app navigation: leaving the panel unmounts it, which stores a waiting
  edit, and the design, variables and display choice come back from the
  browser store ("Work survives navigation" above). The new tab is chosen
  anyway: the design stays on screen next to the device page, which is what
  the button is for (look something up, come back), and it does not depend on
  that store being available — where the browser keeps no work (the notices
  in docs/ha-companion.md), navigating away would lose it. The URL is
  absolute on the page's own origin (`document.baseURI`), so the address that
  reaches the panel — a LAN host over plain HTTP, a reverse proxy — reaches
  the device page; nothing here needs a secure context. Cost, accepted: a
  user who did not choose "Keep me logged in" logs in again in the new tab,
  and what Home Assistant's mobile apps do with a new window is not verified.

## Amendment 2026-12-13: a pull request's integration zip

Maintainer ruling: every pull request offers the built integration as a
workflow artifact; no prereleases, no tags, no token changes. The
`ha-companion` job uploads the `dist-ha/odl_designer.zip` it already built
and tested (`odl_designer-pr-<n>`, 14 days). `tools/assembleHaIntegration.ts`
stamps a pull request build `0.0.0+pr.<n>` — valid SemVer for Home
Assistant's loader, and not a version any release has — read from GitHub's
`GITHUB_REF_NAME` (`<n>/merge`) by `manifestVersionFromEnv`, which both the
assembling and the zipping use. A release (`APP_VERSION` = `X.Y.Z`) ignores
it. On a pull request run the Python legs therefore load the integration at
that version. User steps: docs/ha-companion.md, "Testing a pull request".

## Amendment 2026-12-13: one place for a display's reason

**Observation** (real hardware, the release with the notes banner): a
display's firmware was updated with the designer open. The display left the
picker and came back without a page reload, as designed. While it was away
the designer's own box under the Display select read "Display no longer
available … pick another display to switch", and no notes banner was seen.

**The missing banner could not be reproduced.** The server side produces the
note in this very sequence (`test_stock_contract.py`, real stock against the
simulated display), and the released panel, loaded in a browser and fed that
event, shows the banner above the designer. What fits the observation, and
is not proven: a browser tab that was open across the companion's update
keeps the old panel class (a custom element cannot be redefined without a
page reload, and Home Assistant's frontend reconnects after a restart
without one), and the old panel ignores `notes`. The banner was also plain
grey text above the designer's header. Either way the design was wrong: two
places said two different things about one display.

**Maintainer ruling:** "We shouldn't have multiple error places for the same
things." The reason a display is not usable belongs in the box beside the
Display select.

**Decisions.**

1. **Every stock display the companion can describe is a target**, set up or
   not. One stock cannot send to now carries the reason as `unavailable`
   (`stock.not_set_up_reason`, or the blocking-repair reason for a set-up
   display); the panel passes it on as `HostTarget.unavailable` (ADR-018,
   same-day amendment). The designer marks it in the picker and shows the
   reason in its one box when it is the selected display. The `notes` field
   and the panel's notice banner for it are gone; the panel's notice only
   says that the first list has not arrived yet. **An entry the user
   disabled is not listed** (maintainer decision 2026-12-14): it was taken
   out of use on purpose, and listing it would turn a lone working display
   into a choice and stop its auto-adoption (ADR-018). An ignored discovery
   stays skipped. Entries that are merely not set up (setup retry, in
   progress, failed) stay listed as unavailable.
2. **A display that is not set up is described from stock's cache**, like any
   other (`stock.display_config` reads the config entry's data, which
   outlives an unload), so it keeps its size and palette in the designer
   while it is away, and the user's selection never goes stale over a
   firmware update. Its device is the one with the entry's Bluetooth
   address, set up or not (`stock.device_for_entry`, the one place that maps
   entry to device), so its `id` is the same device id before, during and
   after. No other device of the entry stands in for it (decision
   2026-12-14: an "only device counts" fallback would change the id exactly
   where it applies). **Size and colours of an unavailable display are as
   OpenDisplay last read them** and may change once it is set up again, for
   example after a firmware update that changes the display's configuration.
3. **What cannot be a target is named in `error`**: no readable config, or no
   device with the entry's Bluetooth address, set up or not. This is the
   panel's error banner, as it already was for a set-up display that cannot
   be described; for an entry that is also not set up, the text carries that
   reason as well. It is the one per-display text left outside the designer,
   because such a display has no entry in the picker to attach it to.
4. **Sending stays refused by the panel**: Send is disabled ("This display is
   not available now") for an unavailable display and the handler refuses it
   too; stock would refuse anyway. Copy action YAML stays enabled — the
   action is valid for when the display is back.
5. **The display preview follows the same rule** (decision 2026-12-14): for a
   display stock has not set up (`set_up: false` on its entry in the event),
   the panel asks the server for nothing and the preview area says "No
   display preview while this display is unavailable". It does not restate
   the reason, which is beside the picker. A display that is unavailable only
   for an open repair keeps its real preview. The render endpoint still
   accepts loaded entries only (`stock.entry_for_device`, as `drawcustom`
   does) for a request that races a change; what it answers then names the
   display, never a raw device id.
6. **The contract in its new form** (`test_stock_contract.py`): every stock
   display is listed; every display stock's dry run fails for says why; a
   target without `unavailable` is one stock draws on, and for it the preview
   is stock's frame; a display stock draws on is unavailable for the open
   repair only, never for another reason.
