# Testing guide

Canonical ADR: [ADR-011](adr/ADR-011-behavior-test-policy.md). CI gates: [ADR-008](adr/ADR-008-tdd-and-ci.md).

## Layer rules

| Directory | Runs in | Assert |
|-----------|---------|--------|
| `tests/core/` | Node (Vitest) | Spec-visible outcomes: YAML parse/serialize equality, validation, render primitives, template strings, HA-clean export |
| `tests/ui/` | Node or jsdom | User-visible wiring: canvas geometry, YAML↔canvas coupling, editor lint/completion, focus guards |
| `tests/storage/` | Node + fake IndexedDB | Asset/mock persist round-trip via public storage adapters |
| `tests/embed/` | Node or jsdom (Vitest) | Embed contract outcomes: pushed displays (`targets`) → canvas/palette/lock, host states → template preview, host actions, mount/destroy/theme behavior (`docs/embedding.md`) |
| `tests/e2e/` | Real Chromium (Playwright) | Real three-panel wiring jsdom cannot exercise: canvas click ↔ property panel/element list selection, YAML click ↔ selection, property edit → canvas, YAML edit → canvas (ADR-011, revised 2026-07-15) |
| `tests/ha-panel/` | Node or jsdom (Vitest) | HA panel outcomes: the `drawcustom` call data and action YAML, `/local/` expansion (shared table `tests/fixtures/ha/local-references.json`), rotation deltas, template pre-render, key containment, mount wiring (ADR-019) |
| `ha/tests/` | pytest + `pytest-homeassistant` (two legs: HA 2026.12.0 and 2026.11.0) | Companion outcomes inside a real HA test instance **beside the real pinned stock release**: config flow/repair, panel registration, displays from real stock entries, render PNG pixels vs stock's own prepared frame, the send call accepted by stock's `drawcustom` dry-run, allowlists, no blocking I/O. Runs against the **assembled** `dist-ha/` directory |
| `tests/fixtures/` | (data) | Golden YAML from `docs/spec/supported_types.md` (HA drawcustom); reconcile with [ODL](https://opendisplay.org/protocol/open-display-language.html) per `docs/spec/odl-gap-report.md` |

**Core changes:** Red → Green → Refactor (`.cursor/rules/tdd-required.mdc`). Write or update `tests/core/` first.

**UI changes:** Test behavior the user sees (coords after drag, selection after layer move). Do not duplicate core golden tests in UI.

**E2E changes (`tests/e2e/`, Playwright):** only for wiring that requires a real browser — real pointer coordinates, real debounce timing, real `EditorView` layout (e.g. the #14/#15 selection-sync races, which jsdom structurally cannot reproduce). Keep the suite small (target 1–3 minutes); assert observable outcomes (selection state, a rendered row's text, canvas hit-test position), never markup internals. Do not add an e2e test for anything a `tests/core/` or `tests/ui/` test can already cover — see the anti-pattern below.

## Fixture layout

```
tests/fixtures/
  spec/           # One *-minimal.yaml per draw type (+ rich variants)
  elements/       # Focused element snippets
  templates/      # Template evaluation inputs
  assets/         # Binary/font samples for resolver tests
```

- Minimal fixtures must validate and round-trip (`tests/core/yaml-roundtrip.test.ts`).
- Render smoke for all spec fixtures: `tests/core/renderer/render-element.test.ts`.
- Per-type renderer tests add **only** behavior the sweep does not cover (percentage coords, visibility, dither, text metrics).

## What to test

**Core — always worth a test**

- New or changed Zod field → fixture + validate + round-trip
- Color alias / coordinate resolution edge case
- Template evaluation fixture from spec
- HA-clean: `serializeYamlPayload` never emits `DESIGNER_ONLY_FIELDS` or `_`-prefixed keys

**UI — worth a test**

- Canvas: `translateElement` / `applyBoundsResize` change stored coords (see `canvas-interaction.test.ts`)
- YAML linked mode: selection survives layer reorder (`yaml-elements-sync.test.ts`)
- Editor: first-list-item lint/completion (`yaml-editor-integration.test.ts`)
- Keyboard: canvas shortcuts suppressed when CodeMirror focused (`canvas-keyboard.test.ts`)

**Storage — worth a test**

- Put/get asset blob by YAML key
- Global mock map read/write (Dexie v3)

## Anti-patterns — do not add

| Anti-pattern | Why |
|--------------|-----|
| `expect(shouldShowX(...)).toBe(true)` on a one-liner | Mirrors implementation; delete or fold into integration test |
| `expect(markup).toContain('…')` as **only** proof of HA/visual parity | Proves attribute presence, not pixels or layout (see ADR-007 line/divider lesson) |
| "renders fixture without error" per type | Duplicates `render-element.test.ts` sweep |
| Assert export / function exists | TypeScript + imports already enforce |
| Snapshot of stub label strings | Brittle; assert structured primitive fields |
| Third copy of HA-clean strip logic | Keep `yaml-roundtrip.test.ts` + one validate case |
| Playwright for logic covered by Vitest | Still wrong after the 2026-07-15 revision — e2e (`tests/e2e/`) is scoped to real browser wiring only (pointer coords, debounce timing, `EditorView` layout), not a place to re-prove mapping/validation logic |

## Renderer HA parity tests (ADR-007)

When fixing **preview or PNG vs Home Assistant `imagegen`**:

1. State the **observable** requirement (e.g. divider row is black on yellow, text bottom at `anchorY`).
2. Write a test that fails on current code — prefer `tests/core/renderer/` for geometry/primitives; `tests/ui/` for export/finalize when DOM/canvas is required.
3. Implement the fix; re-run `npm test`.

**Good examples in repo:** `text-ink-bounds.test.ts`, `text-anchor.test.ts`, `tag-text-hard-edge.test.ts` (filter applied, not markup only).

**Not sufficient alone:** checking SVG/HTML for `shape-rendering`, class names, or internal helper return values.

## When NOT to add a test

- Pure re-export or type-only change
- Tailwind/layout tweak with no behavior change
- Refactor that preserves public API — existing behavior tests must still pass
- Duplicating spec sweep coverage for a new element type — extend fixtures + sweep instead

## Running tests

```bash
npm test              # all Vitest — the merge gate
npm run lint          # includes core React import ban
npm run build         # required before deploy (ADR-008)
npm run build && npm run test:e2e   # Playwright smoke suite (tests/e2e/); build first, it runs against `vite preview`
npm run build:ha      # assemble dist-ha/custom_components/odl_designer (pytest refuses a stale one)
npm run lint:ha       # ruff on ha/ and the integration
npm run test:ha       # pytest, HA 2026.12.0 (fetches the pinned stock release first)
npm run test:ha:min   # pytest, HA 2026.11.0 — the supported floor
npm run test:ha:latest # pytest beside upstream's latest stock release, if it is not the pinned one (daily job)
```

The HA legs need [`uv`](https://docs.astral.sh/uv/) and `unzip` on `PATH`.
`tools/haStock.ts` downloads the stock OpenDisplay release named in
`STOCK_RELEASE`, checks its sha256 before extracting, and caches it under
`.cache/ha-stock/`. Each leg has its own virtualenv (`ha/.venv`,
`ha/.venv-min-ha`).

## CI test reports

The `checks` job (`.github/workflows/pages.yml`) surfaces results three ways:

- **Inline annotations** on the PR diff / Files tab — from vitest's `github-actions` reporter (`npm run test:ci`) and Playwright's `github` reporter. These work on fork PRs too.
- **Check-run reports** "Vitest" and "Playwright" in the PR's Checks tab — per-test tables published by `dorny/test-reporter` from the JUnit XML in `reports/` (same-repo PRs only; fork PRs skip these because their `GITHUB_TOKEN` cannot write check runs).
- **Playwright HTML report** — uploaded as a workflow artifact (`playwright-report-<run>`) on every run, 7-day retention; download and open `index.html` for traces and step-by-step detail.

`npm run test:ci` is `npm test` plus the annotation + JUnit reporters; local runs don't need it.

## Storage tests

Dexie schema upgrades wipe dev data on failure (ADR-003). Keep adapter-level behavior assertions, not internal version numbers.

## Gotchas

- **jsdom secure context:** jsdom leaves `window.isSecureContext` undefined, so components see an **insecure** context by default. Tests asserting secure-context behavior (e.g. Copy PNG availability) must stub it explicitly — pattern: `tests/ui/components/canvas-toolbar-copy-png-availability.test.tsx`.
- **Assembled-site e2e serves real static files:** `tests/e2e/embed-site.spec.ts` serves `dist/` with `python3 -m http.server`, deliberately not `vite preview` — it 404s honestly like GitHub Pages, whereas `vite preview`'s SPA fallback can mask missing-file regressions. Keep it that way.
- **Full-app mounts vs 2-core CI runners:** tests that mount the whole app through a real adapter (`tests/embed/standalone-host.test.tsx`) exceed vitest's 5s default test timeout on GitHub's 2-core runners even when they pass locally in seconds — raise it file-level (`vi.setConfig({ testTimeout: 30_000 })`). Synchronize on conditions, never on wall-clock: `waitFor(...)` polling an observable outcome, not fixed sleeps. To reproduce CI-only flakes locally, run the file under CPU contention (a dozen `yes > /dev/null &` processes made a CI-only failure 100% reproducible, PR #95).
- **`waitFor` has its own 1 s budget:** `vi.setConfig({ testTimeout })` does **not** raise it. A raised test timeout hides nothing if the real wait is a 1 s `waitFor` — that mismatch is what made issue #115 look like a lost push. Do not paper over it with a longer `waitFor`; make the outcome deterministic (see next point).
- **Host pushes land in the tick they are made** (issue #115, ADR-017): the shell registers its push target in a *layout* effect, so once the designer's DOM is observable, `act(() => handle.setTargets(...))` applies and renders synchronously — **assert directly, do not poll**. A `waitFor` there is not "safe extra tolerance"; it converts a hard guarantee into a timing race, and its 1 s budget then loses to CI contention. Only a push made *before* the first commit queues, and that queue drains during the commit — pinned by `tests/embed/mount-lifecycle.test.tsx`.
- **Never measure canvas performance in headless Chromium:** headless software-rasterizes canvas — the same drag that costs ~40 ms/move headed measured ~4000 ms/move headless (~100×, all idle raster stalls), which sent the first rounds of the issue #124 investigation chasing a phantom. Perf measurements run **headed** (`headless: false`), on a production build, and report medians across repeated drags.
