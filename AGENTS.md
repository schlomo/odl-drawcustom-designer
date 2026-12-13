# Agent instructions

This file is the **canonical** guide for AI assistants in this repository — **Cursor**, **Claude Code**, **GitHub Copilot**, and any other coding agent. Tool-specific entry points (`CLAUDE.md`, `.github/copilot-instructions.md`, `.cursor/rules/`) point here or mirror these rules.

**GitHub Copilot** also reads root [`AGENTS.md`](AGENTS.md) natively (nearest file in the tree wins for subdirectories). Do not duplicate policy in `.github/instructions/*.instructions.md` unless you need **path-scoped** rules — see [Tool-specific files](#tool-specific-files-parity).

## Before you change code

1. **Read relevant ADRs** in [`docs/adr/`](docs/adr/). Skipping this causes rework (e.g. renderer parity, export shape).
2. **Read [`docs/testing.md`](docs/testing.md)** — TDD workflow and behavior-test policy (ADR-008, ADR-011).
3. For draw payloads / element fields: [`docs/spec/supported_types.md`](docs/spec/supported_types.md) and [`docs/spec/odl-gap-report.md`](docs/spec/odl-gap-report.md).
4. For rendering or PNG export: **[ADR-007](docs/adr/ADR-007-hybrid-rendering.md)** (HA `imagegen` parity goal, SVG vs canvas trade-offs).

### ADR index (read when touching…)

Full set lives in [`docs/adr/`](docs/adr/). Read the rows that match your task before coding.

| ADR | Topic | Touch when… |
|-----|--------|-------------|
| [001](docs/adr/ADR-001-core-ui-separation.md) | Core / UI boundary | Any `src/core/` work; **no React in core** |
| [002](docs/adr/ADR-002-local-content-map.md) | Local content map | Assets, fonts, images, `/local/` paths, Content Manager, host asset resolver (last tier) |
| [003](docs/adr/ADR-003-indexeddb-schema.md) | IndexedDB (Dexie) | Mocks, variables, session, migrations (`src/storage/`) |
| [004](docs/adr/ADR-004-template-evaluator-scope.md) | Template evaluator | Jinja preview, `namespace()`, Simulator variables, `state_attr` |
| [005](docs/adr/ADR-005-share-hash-format.md) | Share hash `#d=` | Share links, hash import/bootstrap |
| [006](docs/adr/ADR-006-ui-framework-react.md) | React shell | App structure, major UI architecture |
| [007](docs/adr/ADR-007-hybrid-rendering.md) | Hybrid rendering | Renderer, canvas, **PNG export**, HA visual parity |
| [008](docs/adr/ADR-008-tdd-and-ci.md) | TDD + CI | **Always** before finish; CI gates |
| [009](docs/adr/ADR-009-yaml-jinja-editor.md) | YAML / Jinja editor | CodeMirror, inline template preview, completions |
| [010](docs/adr/ADR-010-ha-embed-mode.md) | HA embed (future) | Live HA connection, iframe / panel embed |
| [011](docs/adr/ADR-011-behavior-test-policy.md) | Behavior tests | **Always** when writing tests |
| [012](docs/adr/ADR-012-odl-drawcustom-strategy.md) | ODL / drawcustom | Export shape, HA vs ODL alignment, gap report |
| [013](docs/adr/ADR-013-universal-property-templating.md) | Universal templating | Property panel, templated element fields |
| [014](docs/adr/ADR-014-product-naming.md) | Product naming | `src/core/brand.ts`, slug, storage keys |
| [015](docs/adr/ADR-015-showcase-demo-bundle.md) | Showcase demo bundle | Load Demo, `src/assets/showcase/`, first-run mocks |
| [016](docs/adr/ADR-016-toolbar-chrome-layout.md) | Toolbar chrome | Responsive toolbar rows, label collapse |
| [017](docs/adr/ADR-017-host-adapter-seam.md) | Host-adapter seam | `src/embed/` mount lifecycle, host policy (theme/persistence/chrome), new host runtimes |
| [018](docs/adr/ADR-018-host-ui-seam.md) | Host UI seam | Targets/display picker, state catalog, host actions, preview provider — anything in `src/embed/` carrying host-driven UI |
| [019](docs/adr/ADR-019-ha-companion-integration.md) | HA companion integration | `custom_components/odl_designer/`, `src/ha-panel/`, `ha/`, `tools/assembleHaIntegration.ts`, `tools/haStock.ts`, HACS packaging ([`docs/marketplace.md`](docs/marketplace.md)) |

## Architecture

- **`src/core/`** — pure TypeScript; **never** import React. Business logic lives here.
- **`src/ui/`** — React shell; calls core via `src/core/index.ts`.
- **`src/storage/`** — IndexedDB adapters (assets, mocks, variables, session).
- **`src/embed/`** — the **one** designer mount lifecycle plus its host adapters (issue #72, ADR-017): `mountDesigner()` in `mount.tsx` (DOM/render target, React root, bootstrap, push queue), `host.ts` (`DesignerHost` policy interface — internal, not published), `standaloneHost.ts` (GitHub Pages SPA), `embeddedHost.ts` (what the public `mount()` builds), `types.ts` (host data contract, ADR-010). Library build via `npm run build:lib`, docs in [`docs/embedding.md`](docs/embedding.md).
- **`src/assets/showcase/`** — built-in **Load Demo** bundle: `showcase.yml` (payload), `showcase.json` (canvas + simulator seed), `showcase.png` (the dlimg image, embedded in the YAML as a `data:` URI by `tools/showcaseImage.ts`). Loaded by `src/ui/data/showcase.ts` (ADR-015).
- **`custom_components/odl_designer/`** — the **Visual Designer for OpenDisplay** Home Assistant companion integration (Python, ADR-019): panel, render/asset views, `odl_designer/subscribe_displays` WebSocket subscription. Installs beside the unmodified stock `opendisplay` custom integration; user docs [`docs/ha-companion.md`](docs/ha-companion.md).
- **`src/ha-panel/`** — the HA panel custom element (TypeScript). The **only** place in `src/` allowed to speak Home Assistant vocabulary (`hass`, entity, service); it consumes the public `mount()` from `src/embed/index.ts`, which `vite.ha.config.ts` keeps **external**.
- **`ha/`** — the Python test project for the companion (`pyproject.toml`, `uv.lock`, `tests/`); nothing in it ships.
- **`src/ui/lib/clear-demo-data.ts`** — **Clear all** strips only unmodified showcase simulator entries; user mocks survive.

### Key paths (orientation)

| Task | Start here |
|------|------------|
| Edit demo layout / templates | `src/assets/showcase/showcase.yml` |
| Edit demo simulator seed | `src/assets/showcase/showcase.json` |
| Template evaluation | `src/core/templates/evaluate.ts`, ADR-004 |
| State Simulator UI | `src/ui/components/StateSimulator.tsx`, `useProjectState.ts` |
| Element / YAML schema | `src/core/schema/`, `docs/spec/supported_types.md` |
| Renderer / export | `src/core/renderer/`, ADR-007 |
| HA companion: stock coupling | `custom_components/odl_designer/stock.py`, ADR-019 |
| HA companion: preview render | `custom_components/odl_designer/render.py`, `ha/tests/test_rotation_parity.py` |
| HA panel / send call | `src/ha-panel/panel.ts`, `src/ha-panel/drawcustomRequest.ts` |
| HA assembly / pinned stock | `tools/assembleHaIntegration.ts`, `tools/haStock.ts` |

ESLint enforces the core boundary.

### Editor sync invariants (ADR-009)

Full contract: [ADR-009](docs/adr/ADR-009-yaml-jinja-editor.md).

- User-initiated CodeMirror changes must carry a `userEvent` annotation (e.g. `input.complete`, `input.type`); `shouldReportYamlDocChange` (`src/ui/editor/yamlEditorSelection.ts`) ignores unannotated transactions **by design**.
- External programmatic syncs (elements → editor text) must stay **unannotated** — annotating them makes the sync loop mistake its own echo for a user edit.
- **Echo contract:** an external sync must never rewrite newer editor text; blocked/pending state is read via **refs**, never effect dependencies (a state flip must not re-trigger the sync effect). Violations of either rule shipped real bugs (canvas lockup after autocomplete; typed text corrupted).
- **Drag suspension (issue #124):** a canvas drag suspends the elements → editor sync for the whole gesture and syncs once at pointerup, through that same effect — no new sync entry point, no new bypass of the echo contract. Serialization lives **inside** the effect, so a suspended run serializes nothing; the suspension **consumes** `skipExternalSyncRef` (a canvas pointerdown blurs the editor, so a draft's flush arms that flag in the very batch the drag starts, and it would otherwise swallow the drag-end sync).
- **Blur flush renders synchronously** (`flushSync` in the CodeMirror `blur` handler): inside a shadow root `window.event` is unset, so React gives a native-listener update default priority and renders it in a later task — after a queued click that may unmount the designer (a host navigating away), dropping the parse unrendered. Guarded by `tests/e2e/embed-persistence-destroy.spec.ts`; jsdom cannot show it.
- **Scroll containment:** all editor scroll-into-view goes through the `EditorView.scrollHandler` facet in [`src/ui/editor/yamlScrollContainment.ts`](src/ui/editor/yamlScrollContainment.ts), which contains scrolling to the editor's own scroller — it must never reach `window`/the embedding host page (guarded by `tests/e2e/embed-host-scroll.spec.ts` and `standalone-drag-scroll.spec.ts`). Never add scroll calls that bypass it; CM silently swallows scroll-handler exceptions, so geometry work must stay inside its keyed `requestMeasure` pass.
- **New controls: classify edit vs. replace before gating on document validity** (ADR-009, revised 2026-09-01) — blocking must cover controls that EDIT the design, never ones that REPLACE it (Clear all, Load Demo, Undo-to-last-valid, a host push). Gating everything on "YAML valid" trapped the user with the only way out disabled.

## Embed mode invariants

Full contract: [`docs/embedding.md`](docs/embedding.md) (ADR-010, ADR-017, ADR-018).

- **One channel per concern** (2.0, issue #121 — do not reintroduce a second one):
  - **Displays: `targets` only.** A one-element push is adopted and locked without a pick; a longer list is a choice and moves nothing by itself. There is no `capabilities`/`lock` mount option, no `setCapabilities()`, no anonymous "Host display" picker entry, and no last-write-wins precedence between channels. Auto-adoption stops for good once the user picks a display, picks Virtual, or works the lock. With `persistence`, that choice is kept and restored **as the user's choice** only by the first targets the mount sees (the mount option if non-empty, else the first non-empty push); if they lack it, the mount proceeds as if nothing were kept and no later push applies it. A restored target resolves from its current declaration, turned only by a rotation the user recorded for it (ADR-018 amendment 2026-12-06) — no host option or handle method carries a selection.
  - **Save/send: host `actions` only.** No `onSaveRequest`, no `DesignerHost.onSaveRequest`, no built-in Save button — a host that wants one registers `{ id: 'save', label: 'Save' }`. Keep `HostActionButtons` free of action-specific behavior.
  - **One display mapping:** `displaySpecToCanvas` resolves from the designer's canonical defaults (only `previewDitherMode` carries over from the current canvas). Never re-add a merge-onto-current base — it leaks one panel's rotation or measured palette onto another (ADR-007 parity).
- **Published embed declarations stay domain-neutral** (ADR-018): "state", "display", "target", "action" — never "entity", "hass" or "service" in `src/embed/` public types, options, handle methods or their docs. State *keys* stay opaque host ids.
- The shared mount lifecycle (`src/embed/mount.tsx`) must never touch `document.documentElement`, `document.head` styles, or global theme — everything scoped to the mount wrapper/shadow root (PR #67/#74). Document-level theming is the **standalone adapter's** policy (`src/embed/standalone.tsx`, `theme: { owner: 'designer' }`); never move it into the lifecycle or the shell.
- **No runtime mode in the React shell** (ADR-017): `App`/`useProjectState` read `DesignerHost` policy (theme owner, `fill`, `shareLink`, `persistence`, `actions`/`onAction`, `targets`/`onTargetSelected`) and take a **required** host. Do not reintroduce an `embedded` flag or an optional host defaulting to standalone — an implicit default is how an embedded mount would end up theming the host document.
- Standalone output must stay byte-identical when no host data is pushed — palette/renderer helpers return canonical constants absent overrides (PR #75). Same rule for the **host asset resolver** (issue #138): with none installed, the asset loaders take exactly their pre-tier code path (`hasHostAssetResolver()` is checked before anything is awaited).
- **Host assets are the LAST resolution tier** (issue #138, ADR-002): local content map → bundled → `resolveAsset`, keyed by `(kind, name)` end to end — a font answer must never vouch for an image of the same name. Never let the host tier pre-empt an uploaded or bundled asset, never teach the designer a search path (the host owns those), and never let an unsupplied asset degrade into a substituted font or a silent gap — it must reach the existing explicit render-error state naming the asset (issue #10). A resolver that never settles is that same failure (`HOST_ASSET_TIMEOUT_MS`, no `AbortSignal` in layer 1); a decline is retried only on the next asset-affecting load pass after `HOST_ASSET_RETRY_DELAY_MS`, never by a timer — say so in docs rather than implying a TTL that heals itself.
- **Whatever a mount installs, a failed mount uninstalls** (issue #116, extended by #138): `mountDesigner` builds one `teardown` list, unwound by both `destroy()` and any synchronous failure before the first committed frame (`duringMount`). A focused draft field (property panel, variable rename — `DRAFT_FIELDS_ATTRIBUTE`) is committed (`commitFocusedField`) and the YAML editor's pending parse flushed through the `getPayload()` path before the React root unmounts, so text still being typed is kept; nothing else is blurred (never the YAML editor), and nothing is committed or blurred on `visibilitychange` — a draft there just counts as unsaved. Register new mount-time ownership there — a second cleanup sequence is how the next addition escapes the container's pristine guarantee. Module caches populated **from a host** (parsed opentype fonts, the core font registry, `document.fonts` faces) are evicted via `registerHostAssetEvictor` when that mount goes away; leaving them is a cross-host render window.
- **Host pushes must land in the first observable frame** (issue #115, ADR-017): `useProjectState` registers its push target with `useLayoutEffect` — it is the shell's imperative handle to the host, and passive registration left a macrotask-wide window where an already-made push was neither applied nor visible. Never demote it to `useEffect`; and never "fix" a push assertion by wrapping it in `waitFor` — poll-instead-of-assert is what hid this bug across two PRs.
- Library build = single self-contained ESM, React bundled, no code splitting (deliberate — composition, wire sizes, and rejected alternatives documented in [`docs/bundle-audit.md`](docs/bundle-audit.md), issue #22); `dist-lib` must work from any dumb static file server.
- Clipboard/capability features must capability-detect (`window.isSecureContext`, presence checks) and surface visible explanations — insecure-LAN Home Assistant boxes are the PRIMARY deployment, not an edge case (PRs #77/#81).
- Hidden overlays/tooltips must use `display:none`, not `visibility:hidden`/`invisible` — hidden layout boxes widen scrollers (horizontal-scrollbar bug class, PR #85; see issue #86 for remaining instances). The one legitimate `invisible` is an ADR-016 **measurement probe** (`display:none` has no layout to measure), and only inside a `fixed`, `h-0`, `overflow-hidden` wrapper that is out of flow.
- **Every toolbar row is measured, including the page header** (ADR-016): a `shrink-0` row that never collapses sets the document's horizontal floor and, in an embedded mount, scrolls the HOST page. Inside the header, priority is fixed: the action buttons drop their **labels** first, and only then does the meta row drop **whole segments** (privacy → GitHub → branch → SHA → build identity). Metadata that no longer fits is removed, never ellipsed into a stub, and the build identity (`v{version}` / `PR #n`) is the last thing standing. Guarded by `tests/e2e/header-horizontal-overflow.spec.ts` — jsdom does no layout, so a pure-Vitest assertion cannot see this bug class. When verifying a reported layout/overflow bug via browser automation, check `document.visibilityState` first — a backgrounded tab throttles `requestAnimationFrame`/`ResizeObserver` and can report a collapse that does not exist in a visible tab at the same width.
- **A write affordance must land somewhere the eventual consumer can read.** Content Manager uploads went into browser IndexedDB and rendered fine on canvas (read back from that same store), then failed the moment a host resolved assets itself — found on a maintainer's live Home Assistant panel, not hypothesized. `hostOwnsAssets` (ADR-002) turns that path read-only when a host declares it; apply the same read/write-store split to any future host-visible content type.
- Floating UI (tooltips, dropdowns, popovers) must render within the mount boundary — never assume space exists outside the frame, since an embedded host (HA panel iframe/shadow container) may give the mount zero space on any side. Top-row chrome (`ToolbarTooltip`/`IconButton`'s `placement`/`tooltipPlacement="below"`) must always open downward; controls deeper in the layout may keep an upward placement only where their own container has visible headroom (maintainer ruling 2026-08-16, screenshot evidence: a disabled host-action tooltip opening above the top toolbar row, `HostActionButtons.tsx`).

## HA companion invariants

Full contract: [ADR-019](docs/adr/ADR-019-ha-companion-integration.md).

- **Stock coupling lives in `stock.py` only.** Every read of the stock `opendisplay` integration's private state (`entry.data["cached_state"]["config"]`, the device ↔ entry mapping, the version floor) goes through `custom_components/odl_designer/stock.py`, and a surprise raises `StockLayoutError` naming the entry — never a guessed display. Bumping `STOCK_RELEASE` in `tools/haStock.ts` is the upgrade procedure; it reruns every coupling and parity test against the new release.
- **Home Assistant core has its own `opendisplay`.** It has no `drawcustom`. Stock detection must reject `integration.is_built_in` (and the designer fork, by manifest name or its `designer/` dir). `opendisplay` is in neither `dependencies` nor `after_dependencies`: Home Assistant installs the requirements of **both** lists, so either would pull the built-in's pinned `py-opendisplay` over stock's. No `requirements` in the manifest — stock's own requirements provide `opendisplay`/`odl_renderer`.
- **The stock check runs before any stock library is imported.** The package `__init__`, `config_flow` and `stock.py` stay importable without `opendisplay`/`odl_renderer`; the views and WebSocket command live in `endpoints.py`, imported (in the import executor) only after `async_stock_problem` passed. An eager import makes the translated "stock missing" abort unreachable.
- **Preview never touches stock.** The render view runs `odl_renderer` + `prepare_image` itself, in the executor, with the send defaults pinned in `const.py` (`test_send_parity.py`). Never call stock's `dry-run` (it overwrites the entity picture) or dispatch to stock entities. Parity with what stock sends is a pixel test (`test_rotation_parity.py`), not a claim.
- **Sending goes only through `opendisplay.drawcustom`**, names-only `dither`, `/local/` expanded to `<config>/www/…` (the send path reads files). Python `local_paths.py` and TS `src/ha-panel/localPaths.ts` are twins sharing `tests/fixtures/ha/local-references.json` — change both or neither.
- **Allowlists on every read, then the user's share of them** (`access.py`): files via `hass.config.is_allowed_path` on the **symlink-resolved** path, URLs via `allowlist_external_urls`, including inside the renderer (`allow_source`). Non-admins get only `<config>/www`, the media dirs and the font dirs, and no URL fetch — render and asset view alike. **Fonts are stock parity:** a font whose resolved path lies in a resolved stock font dir is readable by every user (`may_read_font`, symlinked dirs included); that exemption never covers images. odl-renderer loads fonts found by name **without** `allow_source`, so the renderer gets no `font_dirs`: the companion resolves names itself (`vet_fonts`) and hands over vetted paths. Every stricter-than-stock rule is a documented divergence (docs/ha-companion.md Limits). Plot history is checked against the user's `POLICY_READ` per entity, like HA's history API.
- **The render answers the embed preview contract:** a real display's PNG is the logical drawing surface (`preview_image` of the uploaded frame), never the device-facing frame. `test_rotation_parity.py` turns it back and compares with stock's frame — keep both assertions.
- **No built artifact in git.** The panel frontend exists only in `dist-ha/` from `npm run build:ha`; the library file there is `dist-lib` byte-identical. pytest runs against the **assembled** directory and refuses a stale assembly — never point it at the source tree.
- **Panel host CSS:** `display:block; position:relative; height:100dvh`. `ha-panel-custom` is unpositioned; `position:absolute; inset:0` covers HA's sidebar (found live, not testable in jsdom). The fork avoided it by patching its **parent** to `position:relative` — the companion never touches elements it does not own. When HA hides its sidebar (`narrow` or `dockedSidebar === "always_hidden"`, HA's own `ha-menu-button` rule) the panel shows a menu button that fires `hass-toggle-menu`.
- **Displays are a subscription, not a read** (`odl_designer/subscribe_displays`): initial list, then a coalesced rebuild per stock config-entry change or change to a stock entry's device (other devices ignored). One broken display never empties the list — it is named in the event's `error` — and no build failure may kill the subscription. The panel mounts on the first of event / confirmed subscription / refusal (never blank), applies each event with `setTargets`, and ignores everything from a previous connection (session counter) — a stale one-shot read once mounted the panel with empty targets for good.
- **The keyed mount store never writes after a failed read and never wipes** (`src/embed/mountStore.ts`): failures are visible notices, and its DB close is registered in the mount's one `teardown` list. `DesignerStatus.persisted` means "every edit committed" (no debounced or in-flight write) — the panel's unload guard depends on that, so never report it from store state alone.
- **One problem, one place** (maintainer ruling 2026-12-13: "we shouldn't have multiple error places for the same things"): the reason a display is not usable right now is shown in the status box beside the designer's Display select and nowhere else — the host declares it on the target (`HostTarget.unavailable`, ADR-018), the designer words only the case the host said nothing about (a selected target missing from the list). Do not add a host-side banner, toast or second hint for a per-target state; a host banner is for what is not about one listed target (the list cannot be read, the companion is not set up, a display that cannot be listed at all). Apply the same test to any new status surface: if an existing one already owns that fact, extend it.
- **A stock display is listed or named, never silently absent** (ADR-019 amendments 2026-12-13): `async_list_displays` walks every stock entry (`stock.entries`); one stock has not set up is still a target, carrying its reason as `unavailable`, as does a set-up one with a stock repair that blocks sending (`stock.send_is_blocked_by_repair`); only an entry that cannot be a target at all (no readable config, no device with the entry's Bluetooth address — `stock.device_for_entry` is the one entry→device mapping, no fallback device, or the target id stops being stable) is named in the event's `error`; ignored discoveries and entries the user disabled are skipped on purpose (a disabled one would turn a lone display into a choice), and every per-entry read stays inside that entry's `try`. Do not reintroduce another filter that drops entries before they can be listed or named, and do not bring back a per-display `notes` channel. The preview follows "one problem, one place": for a display that is not set up (`set_up: false`) the panel asks for no render and shows a neutral pointer, never the reason again and never a raw device id. `ha/tests/test_stock_contract.py` runs real stock against `simulated_display.py` (wire level, below py-opendisplay's `Transport`) — extend the simulation, never hand-write `cached_state`, for anything about firmware 3, repairs or drive data.
- **Brand images are derived:** `custom_components/odl_designer/brand/*.png` come from `src/assets/logo.webp` via `npm run brand:ha`; `ha/tests/test_brand_images.py` fails on a stale or hand-edited file.

## Build-time defines

Any env-derived value baked via `define` in `vite.config.ts` must short-circuit under Vitest — follow the `vitest:` source-flag pattern in `tools/gitRevision.ts` (keyed off `process.env.VITEST` in `vite.config.ts`). GitHub Actions sets `GITHUB_REF_NAME='<n>/merge'` etc. on `pull_request` runs; an unguarded define once leaked that into the Vitest runtime and broke CI for every open PR at once.

Repo uses Tailwind **v4** — utility names differ from v3 (`bg-linear-to-*`, not `bg-gradient-to-*`); do not "correct" v4 names to v3, and brief code reviewers accordingly (a review false-positive already happened).

## TDD (non-negotiable)

Follow **Red → Green → Refactor** (ADR-008).

| Layer | Tests | Run |
|-------|--------|-----|
| Core | `tests/core/` | `npm test` |
| UI | `tests/ui/` | `npm test` |
| Storage | `tests/storage/` | `npm test` |
| E2E (real browser wiring) | `tests/e2e/` | `npm run test:e2e` |
| HA panel + HA tools | `tests/ha-panel/`, `tests/tools/` | `npm test` |
| HA companion (Python, HA dev + floor) | `ha/tests/` | `npm run build:ha && npm run test:ha && npm run test:ha:min` |

**Do not merge or commit** core/renderer changes without tests that fail before the fix and pass after.

**E2E (Playwright, ADR-011 revised 2026-07-15):** a small smoke suite for real
CodeMirror ↔ React ↔ canvas wiring that Vitest/jsdom cannot exercise (real
pointer events, debounce timing, real `EditorView` layout) — not a place for
logic Vitest already covers. Runs via its own `npm run test:e2e`, separate
from the `npm test` merge gate.

### Behavior tests only (ADR-011)

Assert **observable outcomes** — what the user or HA integration sees — not internal hooks.

| Good | Bad |
|------|-----|
| `bounds.y + bounds.height` ≈ `anchorY` for `lb` text | `expect(html).toContain('crispEdges')` |
| Exported divider row pixels are `#000000`, not `#808080` | `expect(fn()).toBe(true)` on a one-line helper |
| YAML round-trip equality on golden fixtures | Duplicate “renders without error” per type |

**Renderer / visual parity:** If the task is “match Home Assistant preview or PNG”, the test must exercise the **render or export path** (e.g. `renderText` + primitive geometry, or PNG finalize + pixel sample). Markup attribute checks alone are **not** sufficient.

## Home Assistant preview parity (ADR-007)

**Goal:** Preview and PNG export should **closely match** OEPL/OpenDisplay HA `imagegen` (Pillow, integer pixels, tag palette).

**Known gaps** (manage expectations; fix with behavioral tests):

- **SVG shapes/lines** — browser antialiasing + export rasterize can turn `fill: black` into grey (`#808080`) on coloured backgrounds; attribute-only “fixes” have failed without pixel verification.
- **Text** — ink-bound anchors and hard-edge opentype draw are implemented and tested; glyph shapes still differ slightly from Pillow.
- **Templates** — mock states only; live HA may differ.

**Verify parity claims against the vendored `odl_renderer` or measured library behaviour — never our own spec doc or reasoning.** `docs/spec/supported_types.md` had multiline's `offset_y` and `spacing` inverted until reading the vendored renderer settled it (issue #169, fixed in PR #178). Library semantics (e.g. Pillow anchor offsets) get MEASURED, not reasoned about — guessing produces a confident, subtly wrong fix.

Prefer fixes that move tag paint toward a **single raster compositor** when parity is required (see ADR-007 future direction).

## Before finishing / committing

```bash
npm test && npm run lint && npm run build && npm run build:lib
npm run build:ha && npm run lint:ha && npm run test:ha && npm run test:ha:min
```

The second line is the HA companion gate (ADR-019; needs `uv` and `unzip` on
`PATH`). Run it whenever `custom_components/`, `ha/`, `src/ha-panel/`,
`src/embed/` or the HA tools change — CI's `ha-companion` job runs it on
every PR.

Use `npm ci` in CI. Deploy is blocked on failure (ADR-008).

`build:lib` is part of the gate (maintainer ruling 2026-08-18): declaration
emit type-checks the whole reachable program, so declaration-emit-only
diagnostics (TS4094 class) are invisible to the first three commands and
would otherwise surface only in CI or at release time — see
[`docs/releasing.md`](docs/releasing.md).

## CI notes

**Runs on laptop or CI** — every script CI calls must run identically on a developer laptop (loud env checks, no runner-only assumptions). Thin CI (no logic in workflow YAML, behavior in tested `tools/` scripts) exists precisely so CI tooling can be developed and debugged locally.

`.github/workflows/pages.yml` — **pull requests only**:

- The **`checks`** job is the merge gate: lint, `test:ci` (vitest), build, Playwright, JUnit check-run publishing.
- **`ha-companion`** (build:ha, lint:ha, both pytest legs) and **`ha-validate`** (hassfest, HACS action with **nothing in `ignore`** — the catalog accepts no ignores; [`docs/marketplace.md`](docs/marketplace.md)) gate the companion integration (ADR-019). The HACS action step runs only for **same-repo** PRs: on `pull_request` it validates the PR's head repository, so on a fork it would judge the fork's description/issues/topics; hassfest runs for forks too. Do not drop that `if:`. Whether these jobs are *required* checks is branch-protection config, a maintainer setting — and they are the only thing keeping an integration that fails its Python tests out of a release (the release job stays Node-only). Requiring `ha-validate` is fork-safe because the job still succeeds there (hassfest only).
- The **`ha-companion`** job uploads the integration zip it built and tested as the artifact `odl_designer-pr-<n>` (version `0.0.0+pr.<n>`), for trying a pull request on a real Home Assistant — [`docs/ha-companion.md`](docs/ha-companion.md#testing-a-pull-request).
- The **`preview`** job is deliberately build+deploy only — do **not** re-add lint/test there (a red-tests PR still gets a preview; `checks` is what blocks merge).
- Fork PRs run with a read-only token: check-run publishing (`dorny/test-reporter`) is skipped there; inline annotations and artifacts still work.

`.github/workflows/auto-release.yml` — **push to main / `workflow_dispatch`** (full contract: [`docs/releasing.md`](docs/releasing.md)):

- Three jobs, one computation then a fan-out: **`version`** computes the release version once (`tools/releaseVersion.ts`), runs the gate, and creates the tag + GitHub release; **`npm`** and **`pages`** both `needs: version`, run in **parallel**, and are independent — a failed npm publish must never block the Pages deploy or vice versa. Do not serialise them and do not add a shared successor job.
- **One version, one define.** `APP_VERSION` is the only version define; the `version` job's output feeds every downstream build. Never reintroduce a second, *predicted* version (the deleted `tools/siteVersion.ts` / `VITE_SITE_VERSION`) — it existed only to work around a race that no longer exists.
- **Do not rename `auto-release.yml`** — npm Trusted Publishing is configured on npmjs.com against the workflow filename.
- Only the `version` job needs `fetch-depth: 0` (tags + history); the publish jobs must stay shallow. That job also carries `filter: blob:none` — safe there because it reads only refs/commits and the checked-out tree. **Never copy that filter to the `pages` job**: `JamesIves/github-pages-deploy-action` fetches `gh-pages` inside the same checkout and a promisor clone cannot satisfy it — PR #174 shipped exactly that and silently broke production deploys while all PR checks stayed green (reverted in #176).
- Both publish steps must stay **idempotent** — re-running a failed job is the recovery path. `gh release create` is **not one atomic step** (it uploads into a draft and publishes — creating the tag — only after every asset uploaded, deleting the draft on failure; so a failed creation leaves no tag), but a published release can still lose an asset (hand edits, older tooling, a run killed after publish), so `tools/createRelease.ts`'s `already-released` path **reconciles** the release's assets instead of exiting; never turn it back into an early return. The npm job takes its bytes from the release itself (`gh release download`), never from a workflow artifact — artifact visibility across run *attempts* is unspecified and "re-run the failed npm job alone" is the headline recovery path.
- **Every release is a Home Assistant integration update.** The `version` job also builds `odl_designer.zip` (`tools/haIntegrationZip.ts`, byte-reproducible, integration files at the zip root) from the same library build and attaches it with its `.sha256`; root `hacs.json` (`zip_release: true`) makes the Marketplace/HACS install that asset. Every release must carry it — a newer release without the zip breaks installs and updates, so never make the asset conditional. The zip is release-only: the npm job must not download or publish it. `node tools/createRelease.ts --dry-run` (with `APP_VERSION`) builds every asset locally and publishes nothing. `hacs.json`'s `homeassistant` is tied to the `min-ha` test leg by a test.
- All gh-pages pushes (the release pipeline's `pages` job + every PR preview) share one repository-wide `gh-pages-push` concurrency group. If Pages reports "Page build failed" right after rapid consecutive merges, it's almost always the superseded-legacy-build race — **rerun the failed job**, don't debug content.

`.github/workflows/stock-drift.yml` — **daily / `workflow_dispatch`**: first runs the Home Assistant tests beside upstream's latest stock release when that is not the pinned one (`npm run test:ha:latest`, pin unchanged, nothing run while the pin is the latest), then fails while the stock OpenDisplay release pinned in `tools/haStock.ts` is not upstream's latest (`npm run ha:stock:latest`). Both are `tools/haStock.ts` options, no logic in the YAML. **This job runs unpinned, unhashed upstream code, so it must never write a cache** (no `cache:` on setup-node, uv cache off, no `actions/cache`, no artifact), keeps `persist-credentials: false` and `contents: read` — a cache saved there could be restored by `auto-release.yml`'s publish job. The fix for the second is the pin bump described in [`docs/ha-companion.md`](docs/ha-companion.md#following-stock-releases), which also tells what to re-read by hand — a green suite only proves the differences it already knows how to provoke (4.2.0's per-device drive mode changed what a send dithers without failing a single existing test).

## Commits

Only commit when the user asks, unless their task explicitly includes committing. Do not commit parity “fixes” that lack behavioral test coverage.

Releases use GitHub's auto-generated notes ([`docs/releasing.md`](docs/releasing.md)), so commit/PR titles **are** the changelog verbatim. Write conventional, imperative, user-meaningful summary lines for a release reader, not just a code reader.

Commit titles also **drive the semver bump** (auto-release derives it from conventional types). A change that additively grows the embed public surface (`src/embed/` exports, `MountOptions`/`MountHandle`, host data contract) is a `feat:` even when the work feels like refactoring — v1.0.1 shipped as a patch despite `mountStandaloneApp()` gaining a `MountHandle` return because the commit said `refactor:`. Review briefs for embed-surface diffs include a title-vs-semver check.

## Process rules

- Roadmap and planning live in **GitHub milestones + issues only** — never create `ROADMAP.md` or a backlog document.
- Only the maintainer merges PRs. AI agents/assistants never merge and never enable auto-merge.
- **TDD red-first means proving the new test can fail:** run it against pre-fix code (or a deliberate revert) and record the failure before claiming red→green.
- Review-bot comments (e.g. Copilot) may target a stale revision — verify each claim against the current pushed commit before acting; reply-and-resolve with evidence when a finding is already fixed or refuted. Even a wrong mechanism can point near a real hole: a Copilot finding against `withInsertedKey` was unreachable as described, but the adjacent defect was real — a bare `y:` parses to `null`, not "missing", and blocked the canvas (PR #179).
- **Every PR body carries two sections** (maintainer ruling 2026-08-16): **Verified** — what was tested and how (gate results, red-first evidence, review passes, e2e), and **Maintainer validation** — what only the human should check before merging (manual test steps, policy calls baked in, explicitly UNVERIFIED items). Update both when the PR changes. When a change is provable only in production (a CI pipeline shape, a cross-run artifact hand-off), that is a reason to sequence it behind something small, not a footnote.
- **Outward-facing text gets its own check pass.** GitHub PR bodies cap at 65,536 characters — budget before assembling a long one. Verify authorship and "what we added" against the actual diff before crediting a PR or presenting existing upstream tooling as this project's own contribution — both have produced near-misses in an upstream PR body.
- **A "clean" sweep is only as good as its mechanism.** `\b` is not a word boundary in this environment's `grep`/`git grep` — a `\b`-anchored rename or leftover sweep matches nothing and reads as clean; use `-w`. Enumerate types/fields from the authoritative constant, not a convenient grep — `DRAW_ELEMENT_TYPES` (`src/core/schema/elements.ts`) lists 16 element types; grepping insertion templates undercounted at 13 and missed `polygon`/`arc`/`icon_sequence`.

## Parallel agents / git worktrees

When several agents work on this repo at once (e.g. one PR per issue), **isolate each task in its own git worktree**. Do **not** let a subagent switch branches or stage changes in the primary checkout — that strands the user's working tree and makes other agents see a dirty/branch-switched directory (this caused real collisions: one agent had to stash and recover).

Rules:

- The **primary checkout stays on the user's branch** (usually `main`). No subagent branch-switches or edits files there.
- Each task gets a dedicated worktree + branch off `main`:

```bash
git worktree add ../odl-drawcustom-designer-<task> -b <branch> origin/main
cd ../odl-drawcustom-designer-<task>
npm ci   # node_modules is per-worktree (not tracked); each needs its own install
# …TDD, commit, push, open PR from here…
```

- One branch can only be checked out in one worktree (git enforces this — rely on it).
- After the PR merges, clean up: `git worktree remove ../odl-drawcustom-designer-<task>` and `git branch -d <branch>`.
- If two PRs touch the same core file (e.g. `src/core/templates/evaluate.ts`), state a **merge order** and rebase the second branch onto the first after it lands.
- **Rebase only from the origin ref, never a possibly-stale local checkout** (2026-08-16 incident): rebasing a local branch that is behind its own remote silently drops the missing commits, and `--force-push-with-lease` does NOT protect you — after a fetch, the lease matches the tracking ref and the push overwrites the newer remote work (this lost the npm README from PR #113; recovered in PR #123). Before any rebase: `git fetch && git reset --hard origin/<branch>` (or do the rebase in a fresh worktree created from the origin ref).
- Playwright picks a free preview port automatically per run — concurrent worktrees can't collide; set `PW_PORT` for a fixed port.
- Cost-effective orchestration: run a read-only investigation before dispatching fixes; keep one PR per concern with file-disjoint territories and a declared merge order when territories touch; for small follow-ups (comment fixes, doc tweaks) prefer a fresh agent with a self-contained brief over resuming a long-lived agent transcript.
- Tier the verification, not just the work (2026-07-20 M3 retro): the supervising thread reviews **tiny diffs inline** (a 2-line fix needs no review agent); dispatch a review agent only for multi-file diffs or landmine territory (editor sync, renderer/palette, mount lifecycle). Per-PR pattern that worked: implement agent → in parallel, rerun the full gate on the **pushed** SHA + review agent → adjudicate reviewer findings against compiled output before requesting changes (a reviewer flagged Tailwind v4's `bg-linear-to-*` as a bug from v3 knowledge — one grep of the built CSS settled it).
- Review/mechanical briefs state the repo's framework versions (Tailwind v4, React 19, CodeMirror 6) when the diff touches their surface — prevents version-knowledge false positives. Bounded mechanical tasks (nit fixes, doc-only changes) go to a cheaper model / lower effort; reserve default-model agents for feature and fix work.
- **One agent per worktree, even within a single task's rounds.** The per-task worktree isolates branches; nothing stops two agents sharing one worktree at the same time — a brief containing `git reset --hard` nearly destroyed another agent's uncommitted work there. Serialize rounds in a shared worktree, and check `git status` before dispatching the next one.
- **Write dispatch briefs to invite refutation of your hypothesis, not confirmation of it.** Asking an agent to confirm-or-refute with evidence overturned wrong assumptions repeatedly — treat a strong hunch as a question to the agent, not a given.
- **After an agent dies mid-round (provider overload, etc.), verify its worktree before continuing** — `git status`/`git log`, then restate the brief in full to a fresh agent rather than resuming a dead transcript.

## Tool-specific files (parity)

| Tool | What it reads | Role |
|------|----------------|------|
| **All** | [`AGENTS.md`](AGENTS.md) | Canonical policy — edit this first |
| Claude Code | [`CLAUDE.md`](CLAUDE.md) | Pure `@AGENTS.md` import (Claude Code inlines it) |
| GitHub Copilot | [`AGENTS.md`](AGENTS.md) + [`.github/copilot-instructions.md`](.github/copilot-instructions.md) | Root agent file (native) + repo-wide custom instructions |
| **Cursor only** | [`.cursor/rules/*.mdc`](.cursor/rules/) | Auto-injected rules (`alwaysApply` or file globs) |
| **Cursor only** | [`.cursor/agents/*.md`](.cursor/agents/) | Subagent prompts (core-implementer, spec-reviewer, ui-wirer) |

Claude Code and Copilot **do not** load `.cursor/`. Cursor rules should **mirror** `AGENTS.md`, not contradict it.

### GitHub Copilot: two instruction file types

Per [GitHub Docs](https://docs.github.com/en/copilot/customizing-copilot/adding-custom-instructions-for-github-copilot):

| File | Scope | Use for this repo |
|------|--------|-------------------|
| **`.github/copilot-instructions.md`** | Repository-wide (all paths) | **Yes** — short pointer + quick rules (already in repo) |
| **`.github/instructions/NAME.instructions.md`** | Path-specific (`applyTo:` glob in YAML frontmatter) | **Optional** — only if we need rules that apply when editing `src/core/**` etc., mirroring `.cursor/rules/core-boundary.mdc` |
| **`AGENTS.md`** (root) | Agent instructions (Copilot cloud agent / coding agent) | **Yes** — canonical policy |

The GitHub **“Add Copilot instructions”** button in the web UI defaults to creating a **path-specific** `*.instructions.md` under `.github/instructions/`. That is **not** a replacement for `.github/copilot-instructions.md`. For repo-wide TDD/ADR/HA parity rules, keep **`copilot-instructions.md`** (and `AGENTS.md`). Both are merged when Copilot works on matching files.

When updating agent policy: **change `AGENTS.md` first**, then sync `.github/copilot-instructions.md` and `.cursor/rules/tdd-required.mdc` (and subagent files if their scope changed). `CLAUDE.md` is a pure `@AGENTS.md` import and never needs syncing.

Respond terse like smart caveman. All technical substance stay. Only fluff die.

Rules:
- Drop: articles (a/an/the), filler (just/really/basically), pleasantries, hedging
- Fragments OK. Short synonyms. Technical terms exact. Code unchanged.
- Pattern: [thing] [action] [reason]. [next step].
- Not: "Sure! I'd be happy to help you with that."
- Yes: "Bug in auth middleware. Fix:"

Switch level: /caveman lite|full|ultra|wenyan
Stop: "stop caveman" or "normal mode"

Auto-Clarity: drop caveman for security warnings, irreversible actions, user confused. Resume after.

Boundaries: code/commits/PRs written normal.
