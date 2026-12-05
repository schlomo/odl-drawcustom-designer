# ADR-019: Home Assistant companion integration (`odl_designer`)

## Status

Accepted — maintainer decisions for the companion integration (PR 1 of 2).
Extends [ADR-010](ADR-010-ha-embed-mode.md) (HA embed), [ADR-017](ADR-017-host-adapter-seam.md)
(host-adapter seam) and [ADR-018](ADR-018-host-ui-seam.md) (host UI seam): the
companion is the first real host that is not a demo page. Release packaging
(the integration zip on the GitHub release, `hacs.json`) is **PR 2** and is
designed, not built, in [`docs/marketplace.md`](../marketplace.md).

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
  `entry.data["cached_state"]["config"]` that stock writes for its own
  sleepy-device cache.
- Stock's `drawcustom` defaults (4.0.0, `services.py`): background `white`,
  dither `burkes` (names only), `refine_dithering: false`,
  `measured_palette: true`, `tone_compression` absent = off. A `dry-run`
  dispatches `SIGNAL_IMAGE_UPDATED` and overwrites the entity picture — it is
  not a side-effect-free preview.
- HA panels are mounted in `ha-panel-custom`, which is **not positioned**: a
  panel host with `position:absolute; inset:0` covers the sidebar (found in the
  live smoke of this PR; the fork's panel had the same CSS).

## Decision

### Placement and identity

- `custom_components/odl_designer/` (domain `odl_designer`, name
  "ODL Designer", `integration_type: service`, `single_config_entry`). Not
  presented as an official OpenDisplay product.
- `manifest.json` has **no `requirements`**: everything it imports
  (`opendisplay` = py-opendisplay, `odl_renderer`) is already installed by
  stock's own requirements. `ha/tests/test_stock_release.py` proves the locked
  test environment satisfies the pinned stock release's requirements.
- `after_dependencies: ["opendisplay", "recorder"]` (ordering only), **not**
  `dependencies` — see Context. Stock presence is checked explicitly
  (`stock.async_stock_problem`): not installed / only the built-in core
  integration / version < 4.0.0 each abort the config flow with a translated
  reason and, at setup, raise a translated `ConfigEntryError` plus a repair
  issue (`stock_missing`) that is deleted again once stock is fine.

### One coupling module

All knowledge of stock's private state lives in
[`custom_components/odl_designer/stock.py`](../../custom_components/odl_designer/stock.py)
and nowhere else: the domain/version floor, the `cached_state.config` key path
(parsed with py-opendisplay's own `config_from_json`), the device ↔ entry
mapping (device registry → bluetooth MAC → stock entry by unique id), and the
LOADED-entry filter. Any surprise raises `StockLayoutError` naming the entry
title and the missing key — never a guessed display. Tests run it against
entries the **real pinned stock release** set up (see Testing).

### Panel and endpoints

- Panel registered in `async_setup_entry` (`panel_custom`, `require_admin:
  False`, sidebar "ODL Designer", `mdi:draw`), removed in `async_unload_entry`.
- HTTP views (`/api/odl_designer/render`, `/api/odl_designer/asset`) and the
  WebSocket command `odl_designer/displays` require auth. HA cannot unregister
  views, so they are registered once and answer **404** while no entry is
  loaded. Static files (`/odl_designer_static/…`) are the only unauthenticated
  path.
- Capabilities come from the companion's own `odl_designer/displays` command
  (stock entities are never queried for them): one `targets` entry per LOADED
  stock display, mapped to ADR-018's `HostDisplaySpec` (base rotation applied,
  palette from py-opendisplay's measured palette).

### Preview is the companion's own render

The render view runs `odl_renderer.generate_image` and py-opendisplay's
`prepare_image` **in the executor**, with the **send path's defaults** pinned
in `const.py` and asserted against stock's schema (`test_send_parity.py`).
It never calls stock's `dry-run` (that overwrites the entity picture) and never
dispatches to stock entities. Pixel parity with what stock would send is a
test, not a claim: `test_rotation_parity.py` compares the companion PNG with
the frame stock's own `_prepare_frame` produced during a real `drawcustom`
dry-run, for every base rotation × user rotation.

### Sending goes through stock's public action

`opendisplay.drawcustom` with `device_id`, names-only `dither`, empty tone =
tone compression off, `refresh_type: full`. The panel never speaks to devices.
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
  `0.0.0`; anything not `X.Y.Z` fails loudly),
- `LICENSE`, `NOTICE`, generated `THIRD_PARTY.md` (same generator as the
  release, `buildThirdPartyMarkdown`).

The companion reads `build.json` at setup and registers the static path with
long-lived cache headers; the panel `module_url` carries `?v=<token>`. A
source checkout without assembly fails setup loudly (`FrontendNotAssembled`).
The panel's custom element is `display:block; position:relative;
height:100dvh` — never absolutely positioned (Context).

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

- `ha-companion`: `npm ci`, `build:ha`, `lint:ha`, `test:ha`, `test:ha:min`.
- `ha-validate`: `home-assistant/actions/hassfest` and `hacs/action`
  (`category: integration`, ignoring `hacsjson` until PR 2 and `brands topics`
  until the maintainer supplies an icon and repository topics).

The release pipeline (`auto-release.yml`, `tools/createRelease.ts`, npm and
pages jobs) is **unchanged** in this PR.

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
- Known limits: the panel has no narrow-mode menu button (same as the fork);
  "Display preview" on the **Virtual display** renders black/white (MONO)
  whatever the canvas colour mode — the panel sends only width/height for it; templates are pre-rendered through HA's
  `render_template` (live states, not mocks).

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
