# Embedding the designer

The designer ships as an embeddable component ([issue #20](https://github.com/schlomo/odl-drawcustom-designer/issues/20), [ADR-010](adr/ADR-010-ha-embed-mode.md)): a host application mounts it into a container, pushes data in (states, displays, action buttons), and gets intent back out (which action the user clicked, which display they picked). The designer owns all of the UI; the host owns meaning, auth and persistence ([ADR-018](adr/ADR-018-host-ui-seam.md)).

Two rules describe the whole contract:

- **Data is pushed, functions are not.** Every mount option is an atomic initial push — `mount(el, { states })` is exactly `mount(el)` + `setStates(states)` applied before the first painted frame — and everything pushed at mount is re-pushable on the handle. Callbacks are stable closures fixed at mount; there is no update channel for them.
- **No host code inside the designer.** Actions are a typed, closed button list, never a render slot; styles and DOM are isolated in a shadow root at the mount boundary.

## Getting the library

**npm (primary):**

```bash
npm install @schlomo/odl-drawcustom-designer
```

```js
import { mount, version } from '@schlomo/odl-drawcustom-designer'
```

One self-contained ESM file, plus a bundled `odl-drawcustom-designer.d.ts` (issue #122) and `LICENSE`/`NOTICE`/`THIRD_PARTY.md` in the package. `package.json`'s `types`/`exports['.'].types` point at the declaration file, so a plain `import { mount } from '@schlomo/odl-drawcustom-designer'` gets full TypeScript types automatically — no separate `@types` package, no manual wiring. The shapes are also documented here and in [`src/embed/types.ts`](../src/embed/types.ts). Release procedure and semver policy: [`docs/releasing.md`](releasing.md).

**GitHub release asset (fallback):** download the tagged release's `odl-drawcustom-designer.js`, `odl-drawcustom-designer.d.ts`, `LICENSE`, `NOTICE`, `THIRD_PARTY.md`, `odl-drawcustom-designer.js.sha256` and `odl-drawcustom-designer.d.ts.sha256` (verify with `shasum -a 256 -c <file>.sha256` — `-a 256` matters, bare `shasum -c` defaults to SHA-1), and vendor the ESM (plus the `.d.ts`, for TypeScript hosts) as static files.

## Library build

```bash
npm run build:lib
```

Emits **one self-contained ESM file** — React, styles, and bundled fonts included; the host provides nothing (composition and the deliberate no-code-splitting decision: [`docs/bundle-audit.md`](bundle-audit.md)) — plus its bundled TypeScript declaration file (issue #122, one file, no `@types` package: [`vite.lib.config.ts`](../vite.lib.config.ts)):

```
dist-lib/odl-drawcustom-designer.js
dist-lib/odl-drawcustom-designer.d.ts
```

`dist-lib/` also contains the demo host page (copied from `demo/`) — `npm run build:site`'s site assembly ([`tools/assembleSite.ts`](../tools/assembleSite.ts)) publishes the `.d.ts` alongside the ESM at `/embed/` too, though the demo page itself is plain JS and doesn't consume it. Try it:

```bash
npm run build:site && npm run preview
# open the printed URL; the demo is at /embed/ (same path as production)
```

No dedicated server needed beyond that: the demo is plain static files, so any static file server works (e.g. `python3 -m http.server -d dist-lib`).

The demo page implements every seam with mocks: it mounts as a **single-display host** (one pushed display, adopted and locked without a pick), pushes its full display inventory on demand, adds and removes displays, pushes warm/cold states with friendly names plus a per-second ticking state, registers Save / Send / Validate / Display-settings actions and re-pushes them to simulate a display going offline, renders host-side display previews (and fails one on demand), serves a font and an image [by name](#resolveasset-issue-138) out of its own `assets/` while declining a third name on purpose, ships [its own Load Demo](#demo) written against the states it pushes (`?demo=showcase` mounts without it), switches themes, and logs every fired action, display selection, preview request and asset request into a `<pre>`. It is also the Playwright e2e harness ([`tests/e2e/embed-mount.spec.ts`](../tests/e2e/embed-mount.spec.ts), [`embed-actions.spec.ts`](../tests/e2e/embed-actions.spec.ts), [`embed-targets.spec.ts`](../tests/e2e/embed-targets.spec.ts), [`embed-preview.spec.ts`](../tests/e2e/embed-preview.spec.ts), [`embed-host-assets.spec.ts`](../tests/e2e/embed-host-assets.spec.ts)) — if a feature cannot be expressed on that page, the abstraction is wrong (ADR-018's litmus test).

The same demo is published from `main` at **<https://schlomo.github.io/odl-drawcustom-designer/embed/>** — `npm run build:site` assembles the deployed site (app at `/`, `dist-lib/` copied to `/embed/` by [`tools/assembleSite.ts`](../tools/assembleSite.ts)); PR previews get their own `/embed/` the same way.

## Mount API

```js
import { mount } from './odl-drawcustom-designer.js'

const handle = mount(document.getElementById('designer'), {
  payload: yamlString,          // initial drawcustom YAML (list of elements)
  demo: { payload: demoYaml, variables: demoVars }, // optional: your own Load Demo — see below
  title: 'My product',          // optional: the name in the designer's header — see below
  states: { /* see below */ },  // initial states for template preview
  theme: 'dark',                // 'light' | 'dark', scoped to the container
  targets: [ /* see below */ ], // the displays you know about
  actions: [ /* see below */ ], // your buttons in the designer toolbar
  onAction(id, payload, context) {
    // user clicked one of your buttons — do the host-side thing
  },
  onTargetSelected(targetId) {
    // user picked a display (or the virtual display: targetId === null)
  },
  onTargetDetails(targetId) {
    // optional: user asked for your details of the selected display — see below
  },
  async renderPreview(payload, context) {
    // optional: render the payload yourself — see below
    return await yourBackend.dryRun(payload, context)
  },
  resolveAsset(kind, name) {
    // optional: 'font' | 'image' by the name the payload uses — see below
    return yourBackend.assetBytes(kind, name)
  },
  hostOwnsAssets: {               // optional: turns off local uploads — see below
    hint: 'Add files to the media folder in your Home Assistant config.',
  },
  onStatusChange(status) {
    // optional: a YAML validity flip or a payload revision change — see below
  },
  persistence: { key: 'my-app' }, // optional: keep the work in this browser — see below
})

handle.setStates(states)     // replace the state map
handle.setTargets(targets)   // replace the displays the picker offers
handle.setActions(actions)   // replace your action buttons
handle.setPayload(yamlString)// replace the payload (throws on bad YAML)
handle.getPayload()          // read the current payload YAML — see below
handle.getPngBlob()          // read the designer's own PNG export — see below
handle.getStatus()           // read the current status snapshot — see below
handle.setTheme('light')     // switch the container-scoped theme
handle.destroy()             // unmount and empty the container
```

- The container needs an explicit height; the designer fills it (`height: 100%`).
- `mount()` and `setPayload()` throw synchronously on invalid YAML, and `mount()` throws on a malformed `actions`/`targets` list. A throwing `mount()` leaves the container exactly as it was — nothing rendered, nothing to clean up — so retrying into the same container is safe.
- Multiple mounts on one page are possible; each handle is independent — including per-instance light/dark themes.
- Pushes are safe from the moment `mount()` returns: a push made before the designer has rendered anything is queued and applied while it renders, so the first frame you can observe already reflects it. A host that pushes a display immediately after `mount()` never shows a frame of default, unlocked display config first ([issue #115](https://github.com/schlomo/odl-drawcustom-designer/issues/115)).
- Every handle method throws `MountHandle used after destroy()` on a destroyed mount.

### `getPayload()` ([issue #104](https://github.com/schlomo/odl-drawcustom-designer/issues/104))

`handle.getPayload()` returns the designer's current drawcustom YAML — exactly the string an [action](#actions--onaction-issue-108) callback receives at that instant. It exists so a host can *read* the payload directly rather than driving the designer's UI to get at it: a host that scraped the shadow root for a button and called `.click()` on it hung silently whenever a YAML error had disabled that button.

`getPayload()` reuses the same serialization path the action channel uses — there is no second serializer to drift out of sync with it — and resolves four edge cases so the two can never disagree:

- **Before React has committed anything** (a synchronous call right after `mount()`/`mountStandaloneApp()` returns, before the mount's internal push/read registration effect has run): reports the **bootstrap payload** — the same `elements` the shell is about to seed its state from for a synchronous host (`mount({ payload })`), or a safe empty-list default while the standalone SPA's async bootstrap (IndexedDB/share-hash load) is still in flight. An embedded mount with [`persistence`](#persistence) also bootstraps asynchronously (it reads the kept design first); until that read settles, `getPayload()` reports the `payload` mount option — the document the mount starts from if nothing was kept — and switches to the kept design, if there is one, in the first committed frame. Always a string, never `undefined`.
- **Mid-keystroke, while a debounced YAML edit is still pending:** the YAML editor commits typed text to the canvas model on an 80ms debounce (or immediately on blur). `getPayload()` forces that flush before reading, so a call made moments after typing reflects the already-typed text — matching a real action click, which always blurs the editor (flushing the debounce) before the payload is read. `getPayload()` never lags behind what a click would send.
- **While the YAML editor is blocked** by a parse/schema error (payload-carrying actions are disabled): returns the **last valid payload**. The canvas model (`elements`) freezes at its last-valid state while the live document is broken — the same state the last action would have sent, and, with those actions disabled, the only way for a host to read anything at all.
- **Right after a `setPayload()` push, with an edit still pending:** the push wins. A host push is authoritative — it replaces the payload wholesale, so it also **discards** any debounced edit typed before it, and the editor is re-serialized from the pushed payload. Without that, the flush above (which `getPayload()` itself triggers) would have committed the pre-push draft over the payload the host had just pushed.

The payload read channel (`registerPayloadSource`) registers in the same commit as the push channel (`registerPushTarget`) — both are `useLayoutEffect` — so there is no window where a host push has already applied but a read still reports stale, pre-push data.

**A pushed payload is normalized on the way in, so `getPayload()` can differ from the exact string you pushed.** It never differed byte-for-byte anyway — the designer re-serializes, dropping comments and formatting, and already merges `icon.color` into `fill`. On top of that, an incoming payload has its **missing vertical coordinates written out as `0`** (`text`/`multiline` `y`, `line` `y_start`) and any **`multiline` `spacing` key removed**, and the designer shows the user a dismissible info banner naming what changed. This is deliberate: the designer has no document-flow cursor, so it was already *drawing* those elements at `0` — normalizing makes `getPayload()` report what the canvas actually shows instead of a payload that means something different here than on the device. Full rationale in [`docs/spec/odl-gap-report.md`](spec/odl-gap-report.md#import-normalization--what-the-designer-writes-into-an-imported-payload). Re-pushing an already-normalized payload is a no-op, banner included; a payload with explicit coordinates and no `multiline` `spacing` is never altered and never triggers the banner.

### `getPngBlob()`

`handle.getPngBlob()` returns a `Promise` of the designer's own PNG export — exactly the bytes Copy PNG / Download PNG would produce right now outside Display preview, full font/renderer fidelity included. It exists for the same reason `getPayload()` does: read access instead of driving the UI. A host with no rendering backend of its own (a demo, a thin adapter with nothing to "dry-run" against) can implement [`renderPreview`](#renderpreview-issue-109) by reading this instead of writing a second renderer:

```js
const handle = mount(el, {
  async renderPreview(payload, context) {
    const designPng = await handle.getPngBlob()
    return stampWithSomeInfo(designPng, context) // your own overlay, optional
  },
})
```

- **Always the client-side render, independent of Display preview** — even while the toggle is on and a host image is showing on screen, `getPngBlob()` still answers with the designer's own rasterization, never the host's own last-returned bytes. A `renderPreview` built on top of it therefore can never call back into itself.
- **Rejects rather than falling back**, in the brief window right after `mount()`/`mountStandaloneApp()` returns and before the designer has committed its first render — there is no bootstrap fallback the way `getPayload()` has one for text, since fonts and assets have not loaded yet either. In ordinary use (calling it from inside `renderPreview`, itself only reachable once the toggle exists and has been clicked) this window has already passed.
- Throws `MountHandle used after destroy()` like every other method here — that failure is synchronous, only the render itself is a `Promise`.

[`demo/host.js`](../demo/host.js) is the reference use: its fake `renderPreview` has no backend of its own, so it calls `handle.getPngBlob()` and stamps a small info strip on top ([`demo/preview-render.js`](../demo/preview-render.js)) — see the `renderPreview` section below for why this replaced an earlier from-scratch rasterizer.

### `getStatus()` / `onStatusChange` ([issue #133](https://github.com/schlomo/odl-drawcustom-designer/issues/133))

A maintainer question crystallized the gap: "How can I see the state of the designer via API? Is the YAML good or bad? What is the user doing (last action with timestamp)?" ADR-018's seam grammar had data flowing in (pushes) and intent flowing out (`onAction`/`onTargetSelected`), but no plain observability channel — a host had no way to know the YAML was broken without scraping the disabled state of its own Save button, the same DOM-scraping anti-pattern [`getPayload()`](#getpayload-issue-104) exists to replace.

`handle.getStatus()` returns a small, frozen, derived snapshot:

```ts
interface DesignerStatus {
  yamlValid: boolean
  yamlErrorSummary?: string       // present only while yamlValid is false
  lastEditAt: number | null       // epoch ms, host clock domain; null before any edit
  payloadRevision: number         // monotonic, +1 per committed payload change
  selectedElementCount: number
  persisted: boolean              // every change is committed to this mount's browser store
}
```

```js
const handle = mount(el, {
  onStatusChange(status) {
    saveButton.disabled = !status.yamlValid
    lastEditedLabel.textContent = status.lastEditAt
      ? `Edited ${Math.round((Date.now() - status.lastEditAt) / 1000)}s ago`
      : 'No edits yet'
  },
})

// Answers synchronously at any time, including right after mount():
console.log(handle.getStatus())
```

- **Deliberately small.** Six fields, no elements, no YAML text — a host that needs the payload alongside a status change reads [`getPayload()`](#getpayload-issue-104), the same call an action makes. Grows by maintainer ruling, not speculation.
- **`getStatus()` flushes a pending debounced YAML edit first**, exactly like [`getPayload()`](#getpayload-issue-104) — the two must never disagree about whether there is unsaved, uncommitted text. A call made moments after typing already reflects the typed edit in `payloadRevision`/`lastEditAt`, not the state as of 80ms ago, and it does not matter which of the two you call first.
- **`yamlValid`/`yamlErrorSummary`** track the same validity the YAML editor blocks mutation on ([issue #35](https://github.com/schlomo/odl-drawcustom-designer/issues/35)) — a host panel can disable its own Send button on invalid YAML without reimplementing the designer's own parse/schema check. `yamlErrorSummary` is a one-line description of the first problem — truncated to its first line if the underlying parser error is not (a raw YAML syntax error can produce a multi-line message with a caret diagram pointing at the offending column) — and it disappears (not blanks to `undefined`-but-present) the moment the document is valid again.
- **`lastEditAt`** is epoch ms in the **host's** clock domain (`Date.now()`, not a build-time or designer-internal value) of the last **user-originated** change — typing committed to the canvas, a canvas drag, a property-panel edit, undo/redo — and also of user work not committed yet: each keystroke in a property-field draft, and each step of a drag or property-panel gesture while it is still in progress. Those uncommitted moves change neither `payloadRevision` nor `yamlValid`, so `onStatusChange` does not fire for them; read `getStatus()` when you need the current value (for example in an unload guard). Abandoning a draft (switching the field back without committing it), or a gesture the designer cancels, takes its stamp back. A host `setPayload()`/`setStates()` push never bumps it: a push is the host acting on the designer, not the user acting on it. `null` until the user has made an edit this mount.
- **`payloadRevision`** is a monotonic counter that bumps once per committed payload change, from *either* source — the user or a host `setPayload()` push. A host that only needs "has anything changed since I last checked" diffs this number instead of diffing YAML strings. Granularity:
  - **One drag or property-panel drag gesture is one revision**, not one per pointermove — coalesced the same way the gesture's undo-history entry is, applied once when the gesture ends. A gesture that starts and ends without net change bumps nothing.
  - **A `setPayload()` push with a structurally equal payload (element-wise) is a no-op for the revision** — dedupe before commit, the same pattern the `states`/`actions` channels use for an unchanged re-push ([issue #110](https://github.com/schlomo/odl-drawcustom-designer/issues/110)). The comparison is over parsed elements, not YAML text, so a re-push that only reformats whitespace or changes a comment also dedupes. **Except** while a pending, not-yet-committed YAML edit the user was typing exists: `setPayload()` is authoritative over an in-flight draft regardless of whether the pushed payload turns out to match what's already committed, so the draft is **always** discarded, deduped or not — and when there was a real draft to discard, the dedupe is skipped entirely and the push takes the full apply path, which **does** bump the revision even though the committed elements end up structurally the same as before. This is deliberate: the push observably changed something (the draft the editor was showing is gone, replaced by a fresh sync of the pushed payload) — a plain content comparison alone would miss that and leave the editor's on-screen text uncorrected, contradicting `getPayload()`/`getStatus()` in the same breath.
  - Every other committed change (a keystroke's debounced commit, a property edit, undo, redo, a genuinely different `setPayload()` push) bumps exactly once.
- **`selectedElementCount`** is exactly `selectedIndices.length` at read time — how many elements are selected on the canvas right now.
- **`persisted`** (always present) is `true` only when everything the user changed is committed to the [`persistence`](#persistence) store, so unloading the page now loses nothing: `false` without the option, before the kept work has been read, while a property field holds a typed draft, while a change waits for its debounced write or its write is in flight, and while the store cannot be read or written. It is read-only observability — a change of it alone does not fire `onStatusChange`. A host that wants to warn before the page goes away checks `lastEditAt !== null && !persisted` at that moment (the Home Assistant panel does exactly that). The standalone designer reports it the same way for its own store.
- **`onStatusChange` fires on a transition only** — a `yamlValid` flip or a `payloadRevision` change — never for a selection change alone (clicking around the canvas without editing generates no notification), and it is **debounced** (300ms, capped at 1000ms total from the first pending transition — see below) so a burst of keystrokes, host pushes, or a canvas drag's per-frame updates coalesce into one call rather than one per commit. It does not fire for the designer's initial status on mount — `getStatus()` already answers that synchronously, and the callback documents itself as reporting a *change*.
- **A pending transition is delivered within 1 second, however often it gets rescheduled.** Each qualifying re-render resets the 300ms debounce countdown; something that keeps re-triggering it without ever settling (a selection toggling on an unrelated timer while a validity flip is pending, say) could otherwise postpone delivery indefinitely. A 1000ms ceiling, anchored to the *first* pending moment, forces delivery regardless.
- **The delivered status is always live**, read fresh (and flushed) at the moment the debounce settles, never the value captured when the debounce was scheduled. A flip that reverts to the last-notified truth before the debounce settles (break the YAML, then fix it, within 300ms) delivers no call at all — there is nothing new to report — rather than a stale "invalid" snapshot the live document no longer agrees with. A flip that settles on a different truth delivers exactly that live truth. Calling `getStatus()` from inside `onStatusChange` always agrees with what was just delivered.
- **A stable closure fixed at mount**, like `onAction`/`renderPreview` — there is no `setOnStatusChange()`; ADR-018 pushes data, functions are not pushed.
- **Before the shell's status source has registered** (the brief pre-registration window right after `mount()`/`mountStandaloneApp()` returns), `getStatus()` reports a safe default: `yamlValid: true` (a synchronous host's invalid `payload` YAML already throws out of `mount()` itself, so this is always accurate), no edits yet, revision `0`, nothing selected — the same "safe default before the shell exists" shape `getPayload()`'s bootstrap fallback uses for text.
- Throws `MountHandle used after destroy()` like every other method here.

### Version

```js
import { mount, version } from './odl-drawcustom-designer.js'

console.log(version)               // e.g. '2.1.0' in a released build, '0.0.0-dev' otherwise
console.log(mount(el, {}).version) // same value, also on the handle
```

`version` is baked in at build time ([`tools/version.ts`](../tools/version.ts)) from the release pipeline's `APP_VERSION` environment variable — git tags, not `package.json` (which stays pinned at `0.0.0`), are this project's version source. It is the project's **one** version signal: a single pipeline run computes the version once and every build in it — the published library and this repo's own GitHub Pages site alike — bakes the same string, which is also what the designer's header labels itself with. A build that isn't produced by that pipeline (local dev, a PR preview) has no `APP_VERSION` set and reports `'0.0.0-dev'`, and the header falls back to branch + SHA. Same string as `MountHandle.version`, whichever is more convenient for a host to log or show. See [`docs/releasing.md`](releasing.md) for the release pipeline and the semver policy governing this API.

The designer's own header shows this same `APP_VERSION` too, once mounted (when it's a real release, not the `0.0.0-dev` placeholder) — this is a display detail, not part of the mount API, covered in [`docs/releasing.md`](releasing.md#runtime-version--one-value-one-define).

### Shadow DOM at the mount boundary ([issue #21](https://github.com/schlomo/odl-drawcustom-designer/issues/21))

`mount()` renders into an **open shadow root on the container**: it reuses `container.shadowRoot` when the host already attached one, otherwise it calls `container.attachShadow({ mode: 'open' })` itself. This isolates styles in both directions:

- The compiled stylesheet (Tailwind utilities, theme variables, editor styles) is injected as a `<style>` into the shadow root — never into the host document's `<head>`. Host CSS — including `!important` rules and colliding utility class names like `.flex` — cannot restyle the designer, and designer CSS cannot restyle the host page.
- Theme variables live on `:host` (light) and the per-instance `.dark` wrapper inside the shadow root, so `setTheme()` is scoped per mount and never touches `document.documentElement`.
- The stylesheet is injected once per shadow root and intentionally left in place on `destroy()` (a later mount into the same container reuses it).
- Designer-internal overlays (e.g. CodeMirror autocomplete/lint tooltips) render inside the shadow root, and keyboard shortcuts only react to keystrokes originating inside the instance's own shadow tree.
- Fonts still register on `document.fonts` (the FontFace API is document-wide by design); font *names* are designer-scoped enough not to collide in practice.

A host custom element can attach the shadow root itself and hand over its own element:

```js
class DesignerPanel extends HTMLElement {
  connectedCallback() {
    this.attachShadow({ mode: 'open' }) // optional — mount() would create it
    this.style.display = 'block'
    this.style.height = '100%'
    this.handle = mount(this, { /* options */ })
  }
  disconnectedCallback() {
    this.handle?.destroy()
  }
}
```

The container element must support `attachShadow` (a `<div>` or an autonomous custom element does; e.g. `<span>`-like replaced elements do not).

`demo/isolation.html` is the hostile-host fixture proving the boundary: aggressive `!important` host CSS, Tailwind-colliding class names, and two instances with different themes on one page ([`tests/e2e/embed-isolation.spec.ts`](../tests/e2e/embed-isolation.spec.ts)).

### Scroll containment ([issue #79](https://github.com/schlomo/odl-drawcustom-designer/issues/79))

Designer-internal scrolling never scrolls the host page. The YAML editor scrolls itself programmatically — the Linked-editor sync centers the selected element's block on every canvas selection, and typing scrolls the cursor into view — and CodeMirror's default handling would walk ancestor scrollers past the mount boundary and call `window.scrollBy` on the host document whenever the editor's own scroller cannot absorb the full scroll. A designer embedded above other host content would visibly jump the page on every element selection or drag.

A [`scrollHandler`](../src/ui/editor/yamlScrollContainment.ts) contains all editor scroll-into-view requests to the editor's own scroller: hosts can place the designer anywhere on a scrolling page without defensive wrappers. Guarded by [`tests/e2e/embed-host-scroll.spec.ts`](../tests/e2e/embed-host-scroll.spec.ts) against the demo host page.

## Host data contract

Domain-neutral types ([`src/embed/types.ts`](../src/embed/types.ts)): "state", "display", "target", "action". The designer never learns what a host's ids mean, so an HA adapter is a thin pass-through and a non-HA host is a first-class consumer (ADR-018).

### 3.0.0 rename map (breaking)

Maintainer ruling 2026-08-31, [issue #105](https://github.com/schlomo/odl-drawcustom-designer/issues/105): the published surface still said "service" and still said "capabilities". Both words were wrong, and one of them broke a rule this project writes down for itself — ADR-018's seam grammar says the published vocabulary stays domain-neutral ("target", "display", "state" — never "entity", "hass", "service"), while `HostPreviewServiceOptions` and `context.service` sat in the middle of it. `dither` is a rasterization choice, not a service call, so the type is named for what it configures. And "capabilities" was killed as a *channel* at 2.0 ([issue #121](https://github.com/schlomo/odl-drawcustom-designer/issues/121)) but survived as a type and a field name; the thing it describes is a display, so it is named for that.

Mechanical rename, no behavior change beyond the fixes in the same release. Apply it with a search and replace:

| 2.x | 3.0.0 |
|-----|-------|
| type `HostPreviewServiceOptions` | type `HostRenderOptions` |
| type `HostCapabilities` | type `HostDisplaySpec` |
| type `HostPreviewDisplayGeometry` | type `HostDisplayGeometry` |
| `context.service` on `onAction`/`renderPreview` | `context.render` |
| `capabilities` on a pushed `HostTarget` | `display` |

**One word, two shapes — deliberately.** After the rename, `display` names both ends of one pipeline for the same panel: on a pushed `HostTarget` it is the host's *declaration* (`HostDisplaySpec` — `pixelWidth`/`renderWidth`/…, rotation, palette), and on `onAction`/`renderPreview`'s context it is what the designer *resolved* that to (`HostDisplayGeometry` — `width`, `height`, `rotation`). Declared in, resolved out; a host pushes the first and reads the second.

**Follow-up, same 3.0.0 release** (maintainer ruling 2026-08-31): `HostDisplaySpec`'s own fields were snake_case, the one published interface not camelCase, on the stated grounds that they mirrored the JSON shape the OpenDisplay HA integration's PR100 exploration emitted. That exploration was never live and turned out not to work well — inspiration, not authority — so the rationale no longer holds, and with a major bump already in flight there is no reason for one published interface to read differently from the rest. Same mechanical search-and-replace:

| 2.x field (`HostDisplaySpec`) | 3.0.0 field |
|-----|-----|
| `pixel_width` | `pixelWidth` |
| `pixel_height` | `pixelHeight` |
| `rotation_degrees` | `rotationDegrees` |
| `render_width` | `renderWidth` |
| `render_height` | `renderHeight` |
| `color_scheme` | `colorScheme` |
| `accent_color` | `accentColor` |
| `available_colors` | `availableColors` |
| `color_map` | `colorMap` |
| `palette_measured` | `paletteMeasured` |

A host's own attribute names (an HA integration's entity attributes, say) are unaffected — only the keys `HostDisplaySpec` itself declares moved; a host-side adapter maps its own shape onto these keys the same way it always mapped onto the type.

### `states`

State key → state value, or `{ state, attributes, name }`:

```js
{
  'sensor.temperature': '21.5',
  'light.desk': { state: 'on', attributes: { brightness: 128 } },
  'sensor.living_room_temperature': {
    state: '21.5',
    name: 'Living-room temperature',        // friendly name, shown in the States panel
    attributes: { unit_of_measurement: '°C' },
  },
}
```

The keys are the host's own identifiers, opaque to the designer — they are what a payload's templates name (`states()`, `is_state()`, `state_attr()`, dotted access). Each push replaces the whole map.

**Validated at the push boundary**, like `actions` and `targets` (maintainer ruling 2026-08-17): a `states` value must be a string, number or boolean, or a `{ state, attributes?, name? }` object with a primitive `state`, an object `attributes` and a string `name`. Anything else throws a `TypeError` naming the offending key (`Invalid host states: state "sensor.x" needs name as a string (got 42)`) — out of `setStates()`, or out of `mount()` for the option form. A rejected push changes **nothing**: no values, no friendly names, no Simulator-off latch, and it does not become the "last applied" push the diff below compares against, so correcting it and pushing again works, and re-pushing the same bad map fails the same way instead of being silently deduped.

#### `name` — friendly names ([issue #107](https://github.com/schlomo/odl-drawcustom-designer/issues/107))

Optional, per state: the human-readable label the designer shows instead of the raw key ("Living-room temperature", not `sensor.living_room_temperature`). Presentation only and re-pushable like every other field — templates never see it, so a payload behaves identically whether or not the host names its states. Surrounding whitespace is trimmed, a blank name counts as none, and an unnamed key simply shows as its key.

#### The State Simulator is off under host-fed states ([ADR-018](adr/ADR-018-host-ui-seam.md))

Pushing `states` at all — as a mount option or a later `setStates()`, even an empty map — hands the state catalog to the host, so the designer's own State Simulator is **disabled and replaced**, not hidden (this resolves [issue #24](https://github.com/schlomo/odl-drawcustom-designer/issues/24)): mocking values against live host data is a standalone/demo feature, not a layer to reconcile.

What the user gets in its place, in the same sidebar tab (now labelled **States**):

- **A read-only referenced-states panel** listing exactly the states *this design* reads — the friendly name, the raw key, the current value, and the referenced attributes underneath it. It follows every push live (the demo page's per-second ticker is the reference fixture). "Reads" means every form the evaluator resolves: `states()` / `is_state()` / `state_attr()` **and** dotted access (`states.sensor.x.state`, `states.sensor.x.attributes.unit`) — panel and evaluation agree on one referenced set. Clicking a row jumps the YAML editor to where the design reads it, as the Simulator's rows always did.
- **An honest missing marker.** A state (or a referenced attribute) the payload names and the host does not supply reads **"not supplied"** rather than a fabricated value — the same thing template preview does with it (`unknown`), said out loud.
- **The full catalog, in autocomplete.** Nothing is hidden: every pushed state key is offered by the YAML/template autocomplete, referenced or not. That is where you go to find a key; the panel is where you check what the design reads.
- **No state-editing UI anywhere.** No add-entity row, no value inputs, no attribute editors.
- **Variables stay editable** (maintainer ruling 2026-08-17). Shared variables are *not* host state — no push channel supplies them; they are the designer's own preview substitutions, stored beside the design rather than in the payload — so the Simulator-off policy covers states only. The variables editor is rendered as its own compact section beneath the States panel, listing every stored variable plus the ones the payload references. They are reported **out** for rendering — `context.variables` on every [`onAction`](#actions--onaction-issue-108) and [`renderPreview`](#renderpreview-issue-109) call — but nothing pushes them in.

With no `states` push (standalone, or an embed that pushes none) the Simulator is exactly what it always was, and no panel or States tab exists. Either way, designer-side edits inside an embedded mount — variables, and Simulator values where the Simulator is on — stay in memory only: nothing is written to the standalone profile (ADR-010, the host owns persistence).

**Load Demo loads the payload only** under a host-fed adapter (maintainer ruling 2026-08-16): the showcase's simulator states are Simulator data, and seeding them would flash values the very next host push wholesale-overwrites to unknown. So the demo payload loads, the host stays authoritative for states, and the showcase's own states show as "not supplied" in the panel until the host supplies them. Shared *variables* are not a host channel — nothing can push or clobber them — so the demo still seeds those. Standalone Load Demo is unchanged (payload + mocks + variables). A host may supply its own demo through the [`demo`](#demo) mount option — written against the states its installs actually have — and the same payload-plus-variables rule applies to it.

**Ownership contract ([issue #110](https://github.com/schlomo/odl-drawcustom-designer/issues/110)):** a pushed `states` object is treated as an **immutable snapshot** at the moment `setStates()` is called. Unchanged pushes are diffed structurally against the last-applied object and skipped for cost (no re-render, no template re-evaluation) — this compares by value, not by cloning, so **mutate-and-repush is unsupported**: if a host mutates the same object in place and calls `setStates()` again with that same reference, the mutation is invisible to the diff and the push is incorrectly treated as unchanged. Construct a fresh object (or a fresh copy of the changed parts) per push instead. A host pushing its whole registry several times a second is the design case, not an abuse. [`demo/host.js`](../demo/host.js) demonstrates the pattern: a `sensor.demo_clock` state ticks every second via `setStates()`, building a fresh state object per push. The diff covers `name` too, so a rename-only push lands — the panel never shows a label the host has moved on from — and compares it *trimmed*, so re-padding a label costs nothing. A push that moves only names costs only the panel: the template context, the evaluated preview and the canvas are left alone.

### `targets` / `onTargetSelected` ([issue #106](https://github.com/schlomo/odl-drawcustom-designer/issues/106))

The host pushes the **displays it knows about** — the designer's single display channel. The designer renders a picker inside its own display-config area, right above the resolution control ([ADR-018](adr/ADR-018-host-ui-seam.md) targets seam). No host-built display picker outside the mount.

```js
const targets = [
  {
    id: 'display.kitchen',              // opaque, host-defined; echoed back untouched
    label: 'Kitchen tag (296×128 BWR)', // picker entry text
    display: { renderWidth: 296, renderHeight: 128, colorScheme: 0x01 },
  },
  { id: 'display.office', label: 'Office display', display: { /* … */ } },
]

const handle = mount(el, {
  targets,
  onTargetSelected(targetId) {
    // targetId === null: the user switched to the virtual display
    handle.setActions(actions(targetId))   // e.g. disable Send without a display
  },
  onAction(id, payload, context) {
    // The whole context is live at the click: the opaque display id plus the
    // canvas geometry and render options — see `actions` / `onAction` below.
    if (id === 'send') void sendToDisplay(context.targetId, payload, context)
  },
})

// Re-push whenever your display inventory changes — this is the normal way to work:
handle.setTargets([...targets, discoveredDisplay])   // appears in the picker, no reload
```

> **The rule:** *until the user makes a display choice, the designer mirrors the host — one declared display = adopted + locked, several = open picker.*

- **One display is not a choice — it is *the* display.** A **one-element** `targets` push is adopted and locked straight away, with no pick: a single-display host mounts with `targets: [display]` and the first painted frame is already that display. Anything else (two or more, or none) only says what the user *can* pick and never moves the canvas by itself.
- **Mirroring holds for every push, not just the first.** Because a mount option *is* an initial push, both halves of the rule apply to a later `setTargets()` while the user has made no choice: pushing a different single display **re-pins** to it (and reports it), and narrowing a multi-display list down to one adopts and locks that one. Widening back to several leaves the design where it is — it is now a choice, and a choice moves nothing by itself.
- **Auto-adoption stops the moment the user chooses.** Once the user has picked a display, picked "Virtual display", or worked the lock, nothing but another pick moves the canvas — so a host may re-push its inventory on a timer, and a list that happens to narrow to one display never drags the user back onto hardware they deliberately left. Picking a display your last push no longer offers is *not* a choice — there is nothing to adopt, so it changes nothing at all and leaves mirroring live.
- **Selecting a display adopts its declared spec and locks** the display config, reusing the [display config lock](#display-config-lock-issue-70) UX: the lock icon appears, the resolution / color-mode controls follow it, and re-locking restores the **selected display's** values.
- **A display resolves from the designer's canonical defaults, not from the canvas in front of the user.** Adopting a display *is* that display, so the same target always produces the same canvas, whatever was adopted before it. What a display does not declare comes from the defaults (no rotation, canonical palette) — never from the display previously in effect, whose rotation would stand a 296×128 panel on end and whose measured `colorMap` would paint one panel's red on another's tag ([ADR-007](adr/ADR-007-hybrid-rendering.md) parity). The designer-only preview dither mode is the one thing that survives an adoption, exactly as it survives the lock: it belongs to no display.
- **Re-pushing the selected display's spec re-applies it.** If a `setTargets()` push carries a *different* `display` spec for the display the design is currently pinned to, the host has re-defined that display, so the canvas follows it and stays locked. Unlocked, the user owns the canvas: the new values are stored, and re-locking applies them. A push that only *relabels* the display moves nothing. **Rotation is the one field this re-apply does not always follow** (see the lock's scope below): if the user changed rotation since the display was adopted, that rotation survives; only a rotation left untouched since then adopts what the display now declares. Adopting the display again always resets this — the freshly adopted rotation is the new baseline.
- **A kept choice is restored as the user's own** (with [`persistence`](#persistence) only). The designer keeps the user's display choice — the picked display's id or "Virtual display", whether the config is locked, and a rotation the user set for that display since picking it — with the rest of the work. On the next mount the choice is settled by the **first targets the mount sees, and by nothing later**: the `targets` mount option when it lists any displays, otherwise your first `setTargets()` push with a non-empty list. If those offer the kept display, it is selected exactly as if the user had just picked it (one `onTargetSelected` call), and auto-adoption stays off. If they do not, the mount goes on exactly as if nothing were kept (a lone display is adopted as usual), and no later push applies the kept choice in this mount — the canvas never jumps under a user who is already working. A display edit before that first push (picker, lock, rotation, resolution, color mode) drops it for the mount too. The choice stays stored until the user chooses differently, so a later mount whose first targets offer it restores it. "Virtual display" needs no display and is restored at once; a lone pushed display is not adopted over it. A restored display takes its **current** declared spec and rotation — only a rotation the user set for that very display is held. So: push the inventory you have as soon as you have it, in one push rather than display by display. No option, no handle method.
- **"Virtual display" is the picker's name for unlocked.** Picking it is identical to clicking the lock open: the controls become editable and the design is no longer pinned to real hardware. The selection is *remembered* while unlocked — re-locking (or picking the display again) returns to it — so the picker reads "Virtual display" whenever the config is unlocked, and the display again once it is not.
- **Re-pushable, and diffed.** Push the *whole* list again whenever your inventory changes; the designer compares it structurally and does nothing at all when it is unchanged. Pushed targets are copied and frozen on the way in (like [`actions`](#actions--onaction-issue-108), unlike [`states`](#states)), so mutate-and-repush works.
- **Re-pushing from inside `onTargetSelected` is safe — it does not loop.** Reacting to a selection with `setTargets()` (or `setActions()`) is the intended pattern, and a push made from inside the callback arrives while that notification is still in flight: the designer **defers** it, applies it once the notification returns, and if you make several the **last one wins** (a push replaces the whole list, so the ones it superseded are never applied and never move the canvas on their way past). No recursion, no dropped push. What the designer cannot do is out-argue you: a host that answers every notification with a *different* display keeps being followed, one display per settle — that is your own intent, not a loop the designer creates.
- **Removing the selected display keeps it** ("keep and mark stale"; for a display you still know but cannot use now, declare it [`unavailable`](#unavailable-targets--unavailable) instead): the designer holds that display's last-known spec and lock state, marks the selection *unavailable* in the picker and says so in a visible hint. It never silently switches to another display and never unlocks — a design in progress does not silently start describing different hardware. Pushing the display back clears the marker; the remaining displays stay one pick away. The marker applies exactly while the missing display is the one in effect: unlocking to the virtual display puts the design on nothing in particular, so the picker just offers what you still have — until it is re-locked (which returns to the missing display's last-known values).
- **A stale selection reports no target id.** The designer never hands you back an id that is absent from your own current list: the moment a push drops the selected display, `onTargetSelected(null)` fires once and `onAction`'s `context.targetId` is `undefined` — including after unlocking and re-locking onto it. What stays on screen is the *label*, marked unavailable; that is for the user, so they can see what the design is still shaped for. Pushing the display back reports its id again.
- **`onTargetSelected` is optional** and fires only on change: a target id, or `null` for the virtual display (including when the user clicks the lock open, and when the selected display leaves your list). An adopted single display reports its id the same way — that is a change like any other. It is the channel to react to a selection — re-pushing `actions` with a `disabledReason: 'No display selected'`, for instance. A host that only needs the id when something happens can skip it and read `onAction`'s `context.targetId`, which carries the same value (`undefined` where this callback reports `null`).
- **Register an `icon` if the panel can get narrow.** The designer's header collapses its action buttons to icon-only when the row no longer fits (ADR-016) — an action with an icon keeps its meaning as a tooltip, while an action registered with a label alone keeps its text, because a shared placeholder glyph would make two such buttons indistinguishable. A host that registers several label-only actions therefore keeps a wider header floor than one that supplies icons.

- **Malformed lists throw** at the push that carries them (missing or duplicate `id`, missing `label`, missing `display`) and leave the designer untouched; a bad list passed to `mount()` throws before the container is touched. `id` and `label` are trimmed, so incidental padding never reaches the picker or the id echoed back.
- **No targets, no picker.** A designer that is pushed no targets renders exactly the display-config area the standalone app does. Once a display has been adopted the picker stays — an emptied list leaves the "Virtual display" entry standing, because that control is how the user leaves the display they are on.

#### Target details — `details` / `onTargetDetails`

A target may declare that you have **more to show about it**: its own page in your application, a status dialog, anything. While the design is pinned to that target, the display-config header shows one icon button immediately left of the lock; activating it calls `onTargetDetails(targetId)`. What happens then is yours — the designer opens nothing and navigates nowhere.

```js
const handle = mount(el, {
  targets: [
    {
      id: 'display.kitchen',
      label: 'Kitchen tag',
      display: { /* … */ },
      details: { label: 'Open display page' }, // the button's name and tooltip, in your words
    },
    { id: 'display.office', label: 'Office display', display: { /* … */ } }, // no details, no button
  ],
  onTargetDetails(targetId) {
    // Runs inside the user's click, so opening a window here is allowed.
    window.open(yourPageFor(targetId), '_blank', 'noopener')
  },
})
```

- **`details.label` is required and is the only text**: it is the button's accessible name and its tooltip, shown as-is (trimmed). The designer has no word of its own for what a target is on your side. **Keep it short** (two or three words): the tooltip is one unwrapped line inside the sidebar, and a long one is cut off at the sidebar's edge.
- **Shown only for the target the design is pinned to**, and only when that target's entry in your **current** list declares `details`. No button on the virtual display, while the display config is unlocked, for a target without `details`, or for a selection your list no longer offers — `onTargetDetails` therefore only ever receives an id you are offering right now. When there is no button it is not rendered at all; nothing is reserved for it. (The header row itself is the same for every host that has a lock, with or without `details`: the heading may wrap to a second line at the sidebar's narrowest once two buttons share the row. Only a designer without a lock — standalone, or no display adopted — has the bare heading.)
- **`onTargetDetails` is required alongside any target that declares `details`**, at `mount()` and for a later `setTargets()`. It is fixed at mount (functions are not pushed), so a button registered without it could never do anything; both reject, like `actions` without `onAction`.
- **Re-pushable like the rest of the target.** Adding, removing or relabeling `details` in a `setTargets()` push shows, hides or renames the button, and moves nothing else. A malformed one (`details` not an object, a missing or empty `label`) throws at the push that carries it.
- **A callback, not a URL.** The designer does not take a link to open: where a target's details live, whether they open in place or beside the design, and whether leaving is safe for unsaved work are host decisions, and a host that shows a dialog has no URL to give.

#### Unavailable targets — `unavailable`

A display you know about but cannot act on right now — asleep, restarting, waiting for a repair — stays in your list, declared `unavailable` with your reason. Do not drop it from the list and do not explain it in a banner of your own: the designer has one place for this, the status box under its display picker.

```js
handle.setTargets([
  {
    id: 'display.kitchen',
    label: 'Kitchen tag',
    display: { /* … still what the display is */ },
    unavailable: { reason: 'The display is restarting after an update. It comes back by itself.' },
  },
  officeDisplay,
])
```

- **Still a target.** It is listed in the picker marked "(unavailable)", can be selected, and applies its `display` spec like any other — the design keeps the right size and palette while the display is away. A lone unavailable target is adopted like any lone target; listing an unavailable target next to a single available one makes the list a choice, so nothing is adopted — leave out what the user should not be offered at all. Its id is reported as usual (`onTargetSelected`, the `onAction` and `renderPreview` context), and a `details` button works: you declared it, so you are never handed an id you do not offer.
- **The reason is shown while it is the selected display**, in the status box under the picker, as plain text exactly as you wrote it (trimmed). Write a full sentence that says what is wrong and what the user can do or expect; the designer adds nothing to it. Keep it to one or two sentences: the box sits in a narrow sidebar, wraps the text and does not scroll or shorten it. A non-selected unavailable target shows its mark in the picker and its reason once selected.
- **Not acting on it is yours.** The designer does not disable anything: whether an action makes sense for an unavailable target is host knowledge (sending to it does not; copying a snippet for it may). Disable the actions that do not, with `disabledReason`, as for any other live state — a short one, the reason itself is already on screen.
- **Re-pushable, and it moves nothing.** Adding, changing or removing `unavailable` in a `setTargets()` push changes the mark and the box and nothing else: not the canvas, not the lock, not the selection, and no `onTargetSelected` call. A malformed one (not an object, a missing or empty `reason`) throws at the push that carries it.
- **How it relates to a display you drop.** A selected display that is simply *missing* from your list is the state the designer derives itself ("keep and mark stale", above): it cannot know why, so it says so generically — "Display no longer available — showing its last known display config — pick another display to switch" — and reports no target id. Prefer `unavailable` whenever you know the display still exists: the user then reads your reason instead of advice to switch away from a display that is about to come back. The two never show together; there is one box.

#### What a display *is* — `display` (`HostDisplaySpec`)

The host's own declaration of the panel. Every field is optional; anything a display does not declare comes from the designer's canonical defaults.

camelCase, like every other published field — the designer owns this contract, and a host adapts its own data to it, not the other way round (maintainer ruling 2026-08-31: the earlier snake_case spelling mirrored an HA integration exploration that was never live; with a major bump there is no reason for one published interface to read differently from the rest).

```js
{
  pixelWidth: 296, pixelHeight: 128,   // physical panel, before rotation
  rotationDegrees: 0,                   // quarter turns only
  renderWidth: 296, renderHeight: 128,  // drawing surface (preferred)
  colorScheme: 0x01,                    // Basic Standard 0x00 BW … 0x04 six
  accentColor: 'red',
  availableColors: ['black', 'white', 'red'],
  colorMap: { black: '#000000', white: '#ffffff', red: '#c53929' },
  paletteMeasured: true,
}
```

Mapping onto the canvas ([`src/embed/hostContract.ts`](../src/embed/hostContract.ts)):

- **Size** — `renderWidth`/`renderHeight` when both present, else `pixelWidth`/`pixelHeight` swapped for 90°/270° rotations. Either way the result is the **logical drawing surface**: the canvas the payload is authored against, which the designer then presents upright (see [Rotation](#rotation-issue-139)).
- **Rotation** — `rotationDegrees` normalized into {0, 90, 180, 270}; other angles fall back to upright. It states the orientation of that surface; it is never applied as a transform to the design.

> **Contract: `rotationDegrees` describes the orientation `render*` is expressed in.**
> The two are adopted as **one indivisible pair** — a display's two dimensions plus which way round they go — and every later re-orientation (the user turning the canvas, a re-lock, a re-push) turns that pair as a unit. So `rotationDegrees` must be the **effective** orientation the render dimensions are already in, not a base rotation still to be applied to them. A host that pairs a base rotation with effective-swapped dimensions is out of contract: the designer cannot detect the mismatch, and the surface reads the wrong way round as soon as the user re-orients it. When you send `pixel*` instead, send the **physical** panel dimensions — the designer swaps them for a quarter turn itself.

- **Palette structure** — `colorScheme` (Basic Standard value) wins; else inferred from `colorMap` keys / `availableColors` names; else `accentColor`.
- **Palette hexes** — the measured hex values in `colorMap` re-color the active palette: preview canvas, PNG export, halftone dither tiles and the layer-list color swatches all paint the adopted hexes (one palette source of truth). Recognized names: `black`, `white`, `red`, `yellow`, `blue`, `green`; invalid hexes and unknown names are ignored. Half tones (`half_red`, `gray`, …) are re-derived as the same blends of the measured primaries. The `accent` keyword resolves through the same map, so `accentColor` participates automatically. A display with no `colorMap` renders the canonical palette, and standalone rendering is unchanged.

Junk field values are ignored rather than rejected — a non-quarter rotation or a zero size falls back to the defaults instead of refusing a display the host says exists. Known gaps: `paletteMeasured` is informational only (the hexes apply whether or not it is set), and fractional rotations are not representable. YAML export semantics are untouched — the payload always carries color *names*, never display hexes.

#### Rotation ([issue #139](https://github.com/schlomo/odl-drawcustom-designer/issues/139))

**The canvas is the logical drawing surface, and the designer always presents
it upright.** That is what upstream `imagegen` does: for a quarter turn it
creates the Pillow canvas *already swapped*, draws every element upright in
it, and rotates only the finished bitmap, once, at the very end. Percentage
coordinates resolve against that same logical surface. A payload is therefore
orientation-independent — the same 384×184 payload goes to two same-resolution
panels and only the per-device `rotate` differs (0 and 270). One consequence
for the sidebar: because the designer always presents the surface upright,
0°/180° and 90°/270° render identically there — the orientation control
states how the panel is mounted, applied when the design is sent to the
display.

Consequences for hosts:

- `renderWidth`/`renderHeight` (or the swapped `pixel*` fallback) are the
  surface the payload is authored against — the designer's own resolution of
  whatever the host declared.
- The **orientation control** in the designer chooses the orientation of that
  surface: a quarter turn swaps its W/H. It never turns the editing surface,
  the elements, or the exported image. It is also the **only** control that
  does — the resolution quick-picks name a display by its *pair* of dimensions
  and are orientation-insensitive: a 128×296 canvas still reads as the
  `296×128` pick, and choosing a pick lands it in the orientation currently
  held.
- **The canvas rotation is absolute, never cumulative.** It *is* the
  orientation: seeded from the host, changed by the user, replaced outright by
  the next thing that sets it. Nothing anywhere sums it with a base rotation.
- **PNG export / Copy PNG is the upright logical canvas** — the bitmap before
  HA's own `rotate`. Do not re-rotate it before sending; HA (and, for
  OpenDisplay, the firmware) applies the panel's rotation itself.
- `rotate` is **not emitted** in the payload. The send-time value is
  per-target output metadata and travels through the render options seam
  ([issue #105](https://github.com/schlomo/odl-drawcustom-designer/issues/105)),
  never baked into the design: that seam sends the canvas rotation **as-is**
  (or a value the host computes for that target from it), never the canvas
  rotation added to something else.
- **Changing the orientation is not undoable** — like every other display-config
  change (resolution, color mode, dither), it sits outside the payload's undo
  history.
- **Sessions and share links authored before this model reopen upright.**
  Element coordinates always were logical, so nothing needs migrating: a design
  saved at 90° reopens as the same design on a surface of the same two
  dimensions.

#### Display config lock ([issue #70](https://github.com/schlomo/odl-drawcustom-designer/issues/70))

When the design is pinned to a host display, the display config is **host-owned**: a lock icon appears next to the "Display config" heading, and the resolution and color mode controls follow its state.

**Lock scope excludes rotation:** the lock covers **dimensions and color mode/palette only**. Rotation is a user choice — how the same physical display is mounted (portrait vs. landscape) — so the orientation buttons stay **enabled whether or not the display config is locked**, and changing the orientation never unlocks the display or clears the selection. What it *does* change is the orientation of the logical drawing surface, so the W/H the lock shows swap with it: the lock owns the display's two dimensions, the user owns which way round they go.

- **Locked** — the resolution and color-mode controls are disabled; rotation stays enabled. Adopting a display (a one-element `targets` push, or an explicit pick) locks.
- **Unlock** (click the lock, or pick "Virtual display") — the escape hatch: the user may configure any resolution/color mode immediately (rotation was already theirs), and the preview no longer matches a physical display. The selection is remembered, so this is reversible.
- **Re-lock** (click the lock again) — restores the last-adopted display's dimensions/color mode/palette (the designer-only preview dither setting survives too), **oriented to the rotation currently in effect**. **Rotation is left exactly as it currently is** — it was never lock-owned, so re-locking never snaps it back to whatever the host declared.
- **Load Demo while locked** loads the demo payload and simulator seed but **keeps** the host display's resolution/palette (and the rotation currently in effect). Accepted consequence: on small displays the demo layout may look bad. Unlocked, Load Demo applies the showcase display config as in standalone. A host-supplied [`demo`](#demo) carries no display config and never changes the display, locked or not.
- **No display** (standalone, or an embed that never pushes targets): no lock icon, controls behave as they always have.

### `actions` / `onAction` ([issue #108](https://github.com/schlomo/odl-drawcustom-designer/issues/108))

The host registers a **typed, closed list of buttons**; the designer renders them in its own toolbar and reports back which one fired, with the current payload ([ADR-018](adr/ADR-018-host-ui-seam.md) actions seam). Meaning, auth and the actual service call stay entirely host-side — this is deliberately *not* a plugin API, and no host markup ever enters the designer's shadow root.

**This is the only save/send channel.** The designer has no save callback and renders no Save button of its own: a host that wants one registers `{ id: 'save', label: 'Save' }` and does whatever saving means for it.

```js
const actions = (displayOnline) => [
  { id: 'save', label: 'Save' },   // "Save" is an action like any other
  {
    id: 'send',                    // opaque, host-defined; echoed back to onAction
    label: 'Send to display',      // button text and accessible name
    icon: 'send',                  // optional Material Design Icon name
    severity: 'caution',           // 'normal' (default) | 'caution' | 'danger'
    disabledReason: displayOnline ? undefined : 'Display offline — reconnect to send',
  },
  { id: 'validate', label: 'Validate', icon: 'check' },
  // Host-side UI that never reads the design — stays clickable even while
  // the YAML editor is blocked.
  { id: 'settings', label: 'Display settings', icon: 'monitor-dashboard', needsPayload: false },
]

const handle = mount(el, {
  actions: actions(true),
  onAction(id, payload, context) {
    // payload === handle.getPayload() at this instant; context.targetId is the
    // selected display (see `targets` above), undefined when there is none.
    // context.display/context.render are the live canvas geometry and dither
    // mode at this exact click; context.variables is the designer's shared
    // variables, to pre-render templates with — see below.
    if (id === 'save') void persist(payload)
    if (id === 'send') {
      void sendToDisplay(context.targetId, payload, {
        size: [context.display.width, context.display.height],
        rotation: context.display.rotation,
        dither: context.render.dither,
        variables: context.variables,
      })
    }
  },
})

// Re-push whenever host state changes — this is the normal way to work:
handle.setActions(actions(false))   // Send is now disabled, with its reason
handle.setActions([])               // no action buttons at all
```

- **`context.targetId` is reported for an [unavailable target](#unavailable-targets--unavailable) too** — you still offer it. Not acting on an unavailable target is the host's job: disable the action with a `disabledReason`, and refuse in the handler for a click that was already on its way.
- **`context.display`/`context.render` carry the live canvas and dither mode at that exact click** ([issue #105](https://github.com/schlomo/odl-drawcustom-designer/issues/105), WYSIWYG-send slice, maintainer ruling 2026-08-31) — the same [`HostDisplayGeometry`](#renderpreview-issue-109)/[`HostRenderOptions`](#renderpreview-issue-109) shapes `renderPreview`'s context carries, one type shared between both channels rather than two that happen to agree. **Both are always present, unlike `targetId`**: the designer always knows its own canvas size/rotation and dither setting, whereas it may genuinely be pinned to no display at all — so a host guards for a missing `targetId` and never for these two. Before this, a host had no seam field to read the designer's own dither control from at send time, and reaching for WYSIWYG send meant remembering the last `renderPreview` request's `render.dither` — sticky and invisible, wrong the moment the control changed with the preview off or unused (field evidence from the OpenDisplay HA integration's migration draft, issue #105 comment 2026-08-29). This slice carries `dither` only; the rest of the option set (background, ttl, …) is the remainder of issue #105.
- **`context.variables` carries the designer's shared variables at that exact click** (maintainer ruling 2026-10-27), as a frozen `Readonly<Record<string, HostVariableValue>>`. The designer's preview resolved the Load Demo's `{{ 'red' if alert else 'white' }}` with the user's variables while Home Assistant, rendering the same payload without them, drew the circle white: variables never left the browser. A host **pre-renders every templated field with this map** before calling its service (the service itself is untouched). The map is exactly what the designer's own template evaluator registers as globals, built by the same helper:
  - **Values are typed, not the stored text** ([ADR-004](adr/ADR-004-template-evaluator-scope.md) typed variables, the same coercion mock attribute values get): `"false"` arrives as the boolean `false`, `"5"` as the number `5`, `"[1, 2]"` as a list, `"none"` or an empty value as `null`, anything else as the string itself — `HostVariableValue` is JSON-native throughout, so pass the map straight into your template engine. Had the raw text travelled, `alert = "false"` would be white in the designer (falsy boolean) and red on the display (truthy string).
  - **A name the payload references but holds no stored value arrives as `""`** — the empty row the Variables editor shows. (The maintainer is deciding whether such names should instead be *omitted*, so that a strict host render raises "x is undefined" the way Home Assistant's engine does; until then, `""`.)
  - **A stored variable the payload does not reference is reported too** — a host may render templates the designer's scanner does not see.
  - **A reserved name is never reported** (`now`, `states`, `is_state`, `state_attr`, `is_state_attr`, `float`, `iif`, `namespace`): the evaluator refuses to register it as a global, and the host receives exactly the set the preview uses — it cannot be handed a variable that would shadow its own `now()`.

  Always present like `display` and `render` (an empty map when there is nothing to report), and the same map [`renderPreview`](#renderpreview-issue-109) receives in the same state — one builder, two channels. This is a report **out**, not a channel in: nothing lets a host supply variables (see [`states`](#states)), and no save semantics are attached.
- **`onAction` is required** whenever actions are registered. Because it is fixed at mount, a mount without one could never take an action — so a non-empty list at `mount()` *or* at `setActions()` throws instead of painting buttons that look live and do nothing. `setActions([])` stays legal either way.
- **Re-pushable, and diffed.** Push the *whole* list again on every host state change; the designer compares it structurally and does nothing at all when it is unchanged, so a host may re-push on a timer. Unlike [`states`](#states), the pushed actions are copied on the way in, so mutate-and-repush works too.
- **Severity is presentation only:** `normal` regular chrome, `caution` orange, `danger` red — in both themes. `caution` is the reference case for an action that reaches beyond the designer (a Send-to-display drives physical hardware). The designer never infers behavior from it: no confirmation dialog, no interception.
- **`disabledReason` disables the button** and is what the user reads when hovering it — the field hosts flip live ("Display offline", "No display selected"). Clearing it re-enables the button. It is also exposed to assistive tech as the button's description, so it is readable without hovering; the button keeps its own surface under the pointer while disabled, and toggling the reason never remounts it (focus survives).
- **`icon` is any [Material Design Icon](https://pictogrammer.com/library/mdi/) name**, resolved exactly as a payload `icon` element resolves it — the `mdi:` prefix is optional, so `send`, `mdi:send` and `home-assistant` all work. One icon vocabulary, not two: the designer already bundles the full MDI set for the payload's icon element, so every name that element accepts is available here at no added bundle size and with no icon dependency on the host side. An unknown name is rejected at the push, not ignored.
- **`needsPayload` (default `true`)** says whether the action reads the design. While the YAML editor is blocked by a parse/schema error, every action that needs the payload is disabled and says so on hover (a host `disabledReason` takes precedence over that message). A `needsPayload: false` action — host-side settings, a reconnect, a help link — stays clickable and receives the **last valid payload**, exactly what [`getPayload()`](#getpayload-issue-104) reports while blocked.
- **Register an `icon` if the panel can get narrow.** The designer's header collapses its action buttons to icon-only when the row no longer fits (ADR-016) — an action with an icon keeps its meaning as a tooltip, while an action registered with a label alone keeps its text, because a shared placeholder glyph would make two such buttons indistinguishable. A host that registers several label-only actions therefore keeps a wider header floor than one that supplies icons.

- **Malformed lists throw** at the push that carries them (unknown `icon` or `severity`, non-boolean `needsPayload`, missing or duplicate `id`, missing `label`), like invalid `payload` YAML does, and leave the designer untouched. A bad list passed to `mount()` throws before the container is touched. Text fields are trimmed, so incidental padding never reaches the button or the id echoed back to `onAction`.

### `renderPreview` ([issue #109](https://github.com/schlomo/odl-drawcustom-designer/issues/109))

The host renders the payload **itself** and the designer shows that image in its canvas area, in place of its own client-side preview ([ADR-018](adr/ADR-018-host-ui-seam.md) preview seam). The reference implementation is the OpenDisplay HA integration's drawcustom dry-run path: a real Pillow render, which is also what makes this the [ADR-007](adr/ADR-007-hybrid-rendering.md) pixel-parity reference — a true server render to compare the designer against, not another client approximation.

```js
const handle = mount(el, {
  targets,
  async renderPreview(payload, context) {
    // context.targetId — the display this design is pinned to (undefined: none)
    // context.display   — the canvas to render at: { width, height, rotation }
    // context.render.dither  — the designer's dither control: 0 flat, 2 ordered
    // context.render.colorMode — the display config's colour mode ('bw', 'bwr', 'bwy', 'four', 'six', 'rgb')
    // context.variables — the shared variables to pre-render templates with
    const response = await fetch('/api/dry-run', {
      method: 'POST',
      body: JSON.stringify({
        payload,
        target: context.targetId,
        size: [context.display.width, context.display.height],
        dither: context.render.dither,
        variables: context.variables,
      }),
    })
    if (!response.ok) throw new Error('The display did not answer')  // shown to the user
    return await response.blob()                                     // or a URL string
  },
})
```

- **No provider, no chrome.** Supplying `renderPreview` is what makes the designer offer a **Display preview** toggle, immediately right of its Canvas heading; a mount without one renders **no control** here and nothing visible changes anywhere, exactly like [`actions`](#actions--onaction-issue-108) and [`targets`](#targets--ontargetselected-issue-106). (The Canvas heading sits in a flex wrapper either way — visual parity, not DOM parity: standalone gains an inert wrapper element and no behaviour.)
- **A stable closure, not a push.** Like `onAction` and `onTargetSelected`, it is fixed at `mount()` — there is no `setRenderPreview()` (ADR-018: data is pushed, functions are not). A host whose backend changes reads that from inside its own closure. Anything that is not a function **throws out of `mount()`**, like a malformed `actions` or `targets` list.
- **Return a `Blob` or a URL string.** A `Blob` (`image/png`, `image/*`) is the direct path. A URL (`data:`, `blob:`, `http(s):`) also works, but Copy/Download PNG then re-reads it from the host page, so it must be fetchable there.
- **Preview mode pauses editing.** A server render cannot follow an edit, so while it shows, everything that mutates the design is disabled: add-element buttons, canvas selection/drag/nudge/undo, property fields, element reordering, Clear all, Load Demo. The YAML editor becomes **read-only** rather than hidden — still selectable, scrollable and copyable. Leaving the preview restores all of it; nothing about the design changed in the meantime.
- **Entering needs a payload worth rendering.** While the YAML editor is blocked by a parse/schema error the toggle is **disabled and says why** ("Fix the YAML errors to preview") — the same disabled-with-a-reason treatment payload-carrying [actions](#actions--onaction-issue-108) get. Otherwise the render would show the *last valid* payload while the editor shows something else. The converse cannot happen: the editor is read-only in preview mode and `setPayload()` parses or throws, so the document can never go bad while a host render is on screen — no YAML-error overlay ever paints over one.
- **Your action buttons stay enabled** (deliberate): reviewing the display's own render and then pressing **Send** is the flow this seam exists for. A blocked document still disables them, as always.
- **The display config and the State Simulator stay editable** — neither is part of the payload. A **display-config change re-requests the render**: `context.display` is the oriented logical canvas the payload's coordinates are authored against (`{ width, height, rotation }`, already swapped for a quarter turn — issue #139), so a resolution pick or a re-orientation asks the host for a render of the new surface. Until that answer lands the image is fit into the canvas box (`object-contain`), so a disagreement letterboxes visibly rather than being stretched to a shape it was not rendered for. Simulator states are the designer's own mock data and never travel — a host resolves templates from its own state. **Shared variables do travel**, as `context.variables` (maintainer ruling 2026-10-27): the frozen, typed map the designer's own evaluator registers, with exactly the rules [`onAction`](#actions--onaction-issue-108) documents (typed `HostVariableValue`s, not stored text; a referenced-but-unset name is `""`; stored-but-unreferenced names are included; reserved names are not), built by the same helper, so a preview and a Send in the same state substitute the same values. The Variables editor stays live in preview mode and **a variable edit re-requests the render** — a provider that ignores the map answers a changed request with an unchanged image.
- **The context's `display` and `render` objects are frozen** ([issue #105](https://github.com/schlomo/odl-drawcustom-designer/issues/105) review) — on both channels, `renderPreview` and [`onAction`](#actions--onaction-issue-108) alike, because both declare those fields `readonly` and a published `readonly` has to be backed by the object actually handed out. Mutating a field on either now throws instead of silently doing nothing: a behavior change from before this fix for a host that happened to mutate what it was handed. (`onAction`'s context object is frozen as a whole as well, and is a fresh snapshot per call.)
- **Copy PNG, Download PNG and zoom keep working — on the host render.** The image occupies the canvas paper, so Fit / 50 / 100 / 200% apply to it unchanged, and the two PNG exports carry the *host's* bytes. They never silently substitute the designer's own rasterization: with no render on screen yet they report "Display preview is still rendering". A download taken in preview mode is named `display-preview-<session>.png`, so it lands beside the designer's own `<session>.png` instead of overwriting it — diffing the two is what this seam is for.
- **The dither control stays live and re-requests.** It travels in `context.render` and a flip asks for a new render, so the preview always agrees with the designer's own dither setting. `render` is the slice [issue #105](https://github.com/schlomo/odl-drawcustom-designer/issues/105) formalizes into the full option set; it grows there additively, so read the fields you know. `dither` uses the drawcustom `dither` option's own domain (`0` flat, `1`, `2` ordered halftone) — the designer's control produces `0` or `2` today.
- **`render.colorMode` is the display config's colour mode** (`'bw' | 'bwr' | 'bwy' | 'four' | 'six' | 'rgb'`, type `HostColorMode`) — for a pinned target the target's own mode, for a design pinned to none the user's pick, which a host has no other way to learn. A change re-requests the render. `'rgb'` is the designer's full-colour preview, not a panel palette. `onAction`'s `render` carries it too.
- **Re-requests are debounced, and answers are matched to their request.** Anything the designer sent can change while the preview shows — a `setPayload()` push, the display config, the selected display, the dither option, a shared-variable edit — and each change re-requests after a short quiet period (250ms), so a burst collapses into one round trip. (Not typing: the design cannot be edited in preview mode at all.) The chip says "Rendering on the display…". A response whose request has already been superseded is **discarded, never painted** — a slow render cannot overwrite a newer one, whichever order they arrive in.
  - **A geometry change (a resolution pick, a re-orientation) clears the image immediately**, before the re-request even fires (maintainer manual-validation finding, PR #143): the old image was rendered for the old shape, so leaving it up would letterbox it into the new canvas box for the ~250ms until the new render lands — a visible double resize (the canvas re-orients, the old image letterboxes, then the new render lands). The paper goes blank and the loading chip appears at once instead.
  - **Dither and payload/target changes keep the previous render on screen underneath** while they re-request — none of them can change the image's dimensions, so there is nothing to letterbox, and swapping in place once the new answer lands avoids flashing the canvas empty for no reason.
- **Reject to report failure.** The designer states it in the preview area (your `Error`'s own message when it has one) and shows **no image at all**: a stated error beats a stale or wrong render, and there is no silent fall back to the designer's own rendering, which would quietly answer a different question. Throwing synchronously is treated identically. Turning the preview off and on again retries.
- **What it is asked to render** is exactly the string [`getPayload()`](#getpayload-issue-104) returns at that instant — the same serializer, the same pending-edit flush an action click gets — so the image is a render of precisely what a Send action would transmit.

[`demo/host.js`](../demo/host.js) implements the provider with [`demo/preview-render.js`](../demo/preview-render.js), with an artificial delay and a "Simulate preview failure" button. An earlier version wrote its own crude rasterizer (its own monospace font, its own line-by-line YAML "parser", its own 1-bit quantization) to keep the image visibly different from the designer's own preview — the intended point of the seam being a genuinely independent render to diff against. That parser could not handle a YAML **block scalar** (`value: |-` for a literal newline, `value: >-` for a long folded string — see [`src/core/yaml/blockScalars.ts`](../src/core/yaml/blockScalars.ts), both of which the real serializer produces for ordinary text values) and rendered the scalar's own marker as literal text — a maintainer manual-validation finding on PR #143 caught it as "| -" garbage on screen.

This fake host has no real backend to render against, so — maintainer ruling on that finding — it now round-trips the designer's own PNG export ([`getPngBlob()`](#getpngblob) above, full font/renderer fidelity) instead of maintaining a second, ever-incomplete renderer, and stamps a small, deterministic info strip on top (size, rotation, dither) so the image still reads as *this host's* render rather than a copy of the designer's client preview. Its render is still a snapshot by design — the demo's ticking clock state is whatever this page's template evaluation resolves it to at the moment `getPngBlob()` is called, and the designer re-requests only when something it sent changes, not on every clock tick ([`tests/e2e/embed-preview.spec.ts`](../tests/e2e/embed-preview.spec.ts)).

### `payload`

The payload is the drawcustom **element list YAML** (what the YAML panel shows). The host owns persistence: session autosave is disabled in embedded mode, the share-link button is hidden, and the payload leaves the designer only through [`getPayload()`](#getpayload-issue-104) or an [action](#actions--onaction-issue-108) callback. The designer never writes it anywhere itself.

### `demo`

```js
mount(container, {
  demo: {
    payload: demoYaml,                       // same format as `payload`
    variables: { accent: 'red' },            // optional, seeded on Load Demo
  },
})
```

The designer's **Load Demo** button loads the bundled showcase ([ADR-015](adr/ADR-015-showcase-demo-bundle.md)), which names states no real host has — inside a host it rendered as "unknown" and a send to a real display failed on the states it could not resolve. A host knows which states every install of it can supply, so it may ship its own demo (maintainer decision 2026-10-28): with `demo` set, Load Demo loads **that** payload and seeds **those** variables instead of the showcase's. Everything else about Load Demo stays as documented: the replace confirmation, [payload only under host-fed states](#the-state-simulator-is-off-under-host-fed-states-adr-018), Clear all stripping the demo's unmodified variables and nothing else — no states, since a host demo seeds none (the rule is that Clear all strips exactly what Load Demo seeds). Two differences follow from a host demo carrying only a payload and variables: it changes **no display config** (the showcase applies its own canvas when the display is unlocked; a host demo leaves whatever display is in effect, since the host's displays come through [`targets`](#targets--ontargetselected-issue-106)) and seeds **no states** in either Simulator mode. `variables` absent means the demo seeds none — Load Demo replaces the current variables wholesale either way, exactly as the showcase's do. The next [`onAction`](#actions--onaction-issue-108) or [`renderPreview`](#renderpreview-issue-109) call reports the demo's variables in `context.variables`, typed by the same rules as any other edit.

`demo.payload` is held to the same import treatment as `payload` and validated the same way, by one shared parse rule: an empty string is an empty document, a non-string is a `TypeError` naming the option, and malformed YAML is the parser's error — all three throw out of `mount()` before the container is touched, not out of the Load Demo click. The normalization (missing vertical coordinates written as `0`, dead `multiline` `spacing` dropped) is silent for a demo — it is a fresh document the host authored, not an import to tell the user about. A stable value fixed at mount, not a push channel: there is no `setDemo()`, for the same reason there is no `setRenderPreview()` — a demo is loaded on a click, not painted. Without `demo`, Load Demo is byte-identical to today in every adapter. [`demo/host.js`](../demo/host.js) is the reference use: its demo reads only the states that page pushes, so every row of the States panel resolves after Load Demo; `?demo=showcase` mounts the page without it ([`tests/e2e/embed-host-demo.spec.ts`](../tests/e2e/embed-host-demo.spec.ts)).

### `resolveAsset` ([issue #138](https://github.com/schlomo/odl-drawcustom-designer/issues/138))

Hand-written drawcustom payloads name fonts and images the way the *host*
names them — `Ubuntu-R.ttf`, `logo.png` — because the integration serving the
payload looks them up in its own font and media directories. The designer has
no such directories, so it asks the host:

```js
const handle = mount(el, {
  async resolveAsset(kind, name) {
    // kind: 'font' | 'image'  ·  name: the exact string from the payload
    const file = await myMediaStore.find(kind, name)   // your search paths
    if (!file) return null                             // "I don't have that"
    return file.blob                                   // …or a URL string
  },
})
```

**It is the last tier, not the only one.** A reference resolves in this order,
and the host is only asked for what is left over:

| # | Tier | Where it comes from |
|---|------|---------------------|
| 1 | Local content map | the user's own uploads in Content Manager ([ADR-002](adr/ADR-002-local-content-map.md)) |
| 2 | Bundled assets | `ppb.ttf`, `rbm.ttf` — fonts shipped inside the bundle |
| 3 | **`resolveAsset`** | the host, **by name** |

So a user upload always wins over the host's copy (that is the escape hatch
when a host font is wrong), and a bundled font never costs a round trip.

**`data:` image URLs are outside the tiers.** A `dlimg` whose `url` is a
`data:image/…;base64,…` URI is decoded as-is: it is never a Content Manager
row, never a missing-asset warning, and `resolveAsset` is never called for
it. Only what odl-renderer can render on the host is accepted — base64 raster
(`png`, `jpeg`, `gif`, `bmp`, `webp`); SVG or a non-base64 payload shows the
render-error state instead of a preview the send would reject. The Load Demo
carries its own image this way, so a demo payload sends with no file on the
host. There is no bundled *image* any more: the former demo key
`/local/showcase.png` is an ordinary name now, and like any other name it
reaches `resolveAsset` when nothing local resolves it (fonts are unaffected —
a font name starting with `data:` is still a lookup key).

**Answers.** Return a `Blob` (the bytes — the safest answer: no CORS
questions, and nothing that can taint the PNG export canvas), or a `string`
URL the designer can load (`data:`, `blob:` or same-origin; a cross-origin URL
needs CORS headers, so prefer a blob when in doubt). Return `null` for "I don't
have that".

**Errors are explicit, never silent.** `null`, a rejection, or an
out-of-contract value all settle the same way: every element referencing that
asset gets the designer's usual render-error marker, and the status banner says
what is wrong — naming the asset and that the host could not supply it. A font
whose bytes never arrive is never substituted with another font: a
plausible-looking wrong render is worse than an honest failure
([ADR-013](adr/ADR-013-universal-property-templating.md), issue #10).

**A silent host counts as a failure too.** The designer waits **15 s** for one
call and then settles it as *"the host did not respond within 15s"*, reaching
the user as the same render-error state. A promise you never settle would
otherwise leave those elements mid-load forever — no asset and no error, the one
outcome the rule above forbids. There is no `AbortSignal`: the call is simply
abandoned, and the retry window below is measured from the timeout.

**Search paths stay yours.** The contract is `name -> asset` and nothing else.
The designer learns no directory layout, no `/local/` conventions and no
permission model — an ODL-style search path (media dir, then font dir, then a
default) is host code, implemented once in your adapter
([ADR-018](adr/ADR-018-host-ui-seam.md): domain-neutral vocabulary).

**Cost.** The designer caches per mount, per `(kind, name)` — and the two kinds
never share an entry, so answering for the *font* `logo.png` says nothing about
the *image* of that name:

- **Supplied** assets are cached for the life of the mount — asset loading
  re-runs whenever the payload's set of referenced names changes, and that must
  not cost the host a round trip per edit ([issue #110](https://github.com/schlomo/odl-drawcustom-designer/issues/110)).
- **Unsupplied** ones are cached for **30 s** and then asked again. Be precise
  about what "then" means: there is **no background timer and nothing wakes the
  designer**. The retry happens on the next pass of asset loading that runs
  after the window has elapsed — and asset loading only runs when the payload's
  set of referenced asset names changes. So a media store that comes back, or a
  file the user has just added host-side, heals on the next edit that touches
  assets; sitting still on an unchanged payload never retries by itself.
- Concurrent requests for the same asset share one call.
- `destroy()` forgets everything that mount cached, **and drops the bytes it
  produced** — the parsed font, its entry in the font registry, and its CSS
  `@font-face` are all removed from the page. That is what keeps a second host
  on the same page from inheriting the first host's file for the same name; it
  also means text using a host font shows the render-error state once the mount
  that supplied it is gone.

**Stable closure**, fixed at mount, like `onAction`: there is no update
channel for it (ADR-018 pushes data, not functions), and it is live before the
designer creates any DOM, so the initial payload's own host assets never flash
as an error on the way in.

**Content Manager** shows a host-supplied asset with a **Host** badge instead of
**Missing**, and the "Missing local assets" warning does not fire for it — it is
genuinely there, just not from here. Uploading over it moves it to tier 1.

**Two mounts on one page share asset resolution.** The content map has always
been page-wide, and this tier joins it: the **most recently mounted** resolver
answers new requests, and disposing it hands resolution back to the earlier one.
An asset either mount has already been supplied stays recognised as
host-supplied for as long as that mount lives, so a second mount appearing never
prunes an image the first one is painting. The lossy edge is honest and narrow:
two mounts that would answer *differently* for the same `(kind, name)` — the
newer one's answer is the one used, and whichever mount asked first keeps the
bytes it already got. Out of scope; give them one resolver, or mount them in
separate documents.

**Not in this layer:** a re-pushable catalog of available names (feeding the
font picker) and a host-side upload round-trip. Those are layer 2 of
[issue #138](https://github.com/schlomo/odl-drawcustom-designer/issues/138),
deliberately deferred until this layer is consumed upstream.

### `hostOwnsAssets` (ADR-002)

A host that resolves its own assets (`resolveAsset` above, or otherwise) has a
trap waiting in the Content tab: its upload/replace/delete controls write to
this **one browser's** IndexedDB, which the host never reads. An uploaded
image renders fine on the canvas — it came straight back out of that same
IndexedDB — and then fails the moment the design is sent, because whatever
finally draws it looks in the host's own directories and finds nothing. This
was found on real Home Assistant hardware, not hypothesized.

```js
mount(el, {
  resolveAsset(kind, name) { /* … */ },
  hostOwnsAssets: {
    hint: 'Add files to the media folder in your Home Assistant config.',
  },
})
```

`true` also works if you have no hint to add:

```js
mount(el, { resolveAsset: myResolver, hostOwnsAssets: true })
```

**Never inferred from `resolveAsset`.** A host might want the resolver tier
*and* local uploads (a design mixing host-provided and user-uploaded assets),
so this is its own explicit option — set it only when you mean "uploads must
not happen here."

**What changes.** The Content tab stays visible — it keeps listing every font
and image the current payload references and how each one resolves, **Host**-badged
rows included, exactly as before (a maintainer verified this directly: a
payload referencing a `/media/…` image never uploaded to that browser still
listed it, labelled `HOST`). What disappears is every write path into the
local store: the Upload/Replace button and its hidden file input, the Clear
button, and the upload affordances on font and image-URL
property fields (a select option, a button plus file input) — removed from
the render tree, not merely `disabled`. `useProjectState`'s `uploadAsset`/
`clearAsset` also refuse outright, so even a path that somehow still called in
would not touch the store. **Resolution order is unchanged** (local content
map → bundled → `resolveAsset`, ADR-002): this stops new entries from
reaching the first tier, it does not reorder or remove any tier, and anything
already stored still resolves and still lists. **This does not make the
host's own asset library appear in the tab** — there is still no
directory-browsing API (ADR-002 stays `name -> asset`); it only removes an
affordance that silently fails at send time.

**`hint` replaces the upload instructions, verbatim.** The designer's
published surface stays domain-neutral (ADR-018) — it never learns Home
Assistant's `/media`/`/config/www` or any other host's paths — so it cannot
word this for you. Give it a sentence in your own words, and the designer
renders exactly that string, in the sidebar's existing muted/hint style,
where the upload button used to be. **Always plain text** — never parsed as
HTML or Markdown (no `dangerouslySetInnerHTML`, no link parsing): a
`<b>`/`**`/`<script>` in your string shows up as those literal characters. A
missing or blank `hint` (or plain `true`) falls back to a neutral sentence of
the designer's own, itself free of any host-specific vocabulary: "Assets are
provided by the host application. Nothing is stored in this browser."

**Standalone is untouched.** The GitHub Pages SPA adapter takes no
`MountOptions` at all, so there is nothing for this option to reach; uploads
there behave exactly as before this option existed.

### `persistence`

By default an embedded designer writes nothing: the host owns the payload and reads it with `getPayload()` or an action. A host that **unmounts the designer when the user navigates away** (a single-page app's router, a dashboard panel) would lose the user's work that way. `persistence: { key }` lets the designer keep this mount's work in the browser instead:

```js
mount(container, { payload: starter, persistence: { key: 'my-app-designer' } })
```

- **Where:** an IndexedDB database of its own per key and origin (`odl-drawcustom-designer-mount-<key>`). It is never the standalone designer's store, and two keys never share one. `key` must match `/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/`; `mount()` throws otherwise.
- **What:** the design (elements, display config, undo history, service options), the user's display choice (restored only if the first targets the next mount sees offer it — see [the targets rules](#targets--ontargetselected-issue-106)) and the shared variables, written 250ms after a change, **flushed on `destroy()`** and written at once when the page becomes hidden (`visibilitychange`), so unmounting or leaving right after an edit keeps it. A draft still being typed in a property field (a template, before the field is left) is not part of the design yet: it counts as unsaved work (`persisted: false`, `lastEditAt` set) once the user has typed into it. Hiding the page leaves it — and focus — exactly as they are (tabbing away is not leaving; your unload guard covers a close or reload). `destroy()` commits it into the design before unmounting, since the field is going away — as it does a focused variable rename and YAML typed within the editor's short parse delay (the same flush `getPayload()` does); focus elsewhere (your page) is never touched. Simulator values are kept only when the host pushes no `states`; pushed states stay the host's and are never written.
- **Not kept:** uploaded fonts and images (use [`hostOwnsAssets`](#hostownsassets-adr-002) plus `resolveAsset` if the host has its own store), and anything the host pushed (states, targets, actions — the host pushes them again).
- **`payload` is only the starting document:** a kept design wins over it. `setPayload()` still replaces the document, and the replacement is kept in turn.
- The first frame waits for one IndexedDB read.
- **Failures are visible, never silent.** Each shows a notice inside the mount and keeps [`persisted`](#getstatus--onstatuschange-issue-133) `false`:
  - **No IndexedDB** (some private windows, locked-down browsers): the mount starts from `payload` and keeps nothing.
  - **The store cannot be opened or read:** the mount starts from `payload` and **writes nothing** for its lifetime, so the kept work (perhaps written by a newer designer, perhaps a transient failure) is left untouched for the next mount. A keyed store is **never deleted** on an open failure — only the standalone designer's own store has a wipe-and-recover path.
  - **A write fails:** one console error and a notice; editing goes on, and the next successful write clears the notice.
- **Shared across tabs:** two tabs of one origin mounting the same key share one store; the last write wins.
- The store's database connection is closed when the mount goes away (after `destroy()` has flushed pending writes, or on a failed mount).

### `title`

Optional text for the designer's header, for a host that presents the designer under a name of its own. Fixed at mount; there is no setter. Absent, the header shows the designer's product name. The text is trimmed; an empty or non-string `title` throws out of `mount()` before the container is touched. The mount never reads or writes the page's `document.title`.

### `theme`

`'light' | 'dark'`, applied as a class on the designer's wrapper element inside the mount's shadow root — embedded mounts never touch `document.documentElement` or `localStorage` theme preferences. Because every instance carries its own wrapper and stylesheet, two mounts on one page can hold different themes simultaneously.

## Clipboard requires a secure context

The copy buttons (Copy PNG, Copy YAML, share link) use the async clipboard
API, which browsers only expose in [secure contexts](https://developer.mozilla.org/en-US/docs/Web/Security/Secure_Contexts)
— HTTPS or `http://localhost`. When the host page is served from a plain-http
LAN IP or `file://` — the typical local Home Assistant box
(`http://192.168.1.2:8123`, `http://homeassistant.local:8123`), so the common
case rather than an edge case:

- **Copy YAML** and the share link still work — the designer falls back to the
  legacy `document.execCommand('copy')` path for text. They carry no warning.
- **Copy PNG** has no insecure-context clipboard path, and signals that
  upfront: the button renders warning-marked (amber surface plus a corner
  badge) from first paint, and hovering or focusing it shows
  "Copy PNG needs HTTPS or localhost — use Download PNG instead". It stays
  clickable; a click still fails with the visible "Clipboard requires HTTPS
  or localhost" alert as backstop. Use Download PNG, or serve the host page
  over HTTPS/localhost to get Copy PNG back.

## Standalone SPA

The standalone GitHub Pages app is a **host adapter over the same mount lifecycle** the library exports ([issue #72](https://github.com/schlomo/odl-drawcustom-designer/issues/72), [ADR-017](adr/ADR-017-host-adapter-seam.md)): [`src/main.tsx`](../src/main.tsx) calls `mountStandaloneApp()` ([`src/embed/standalone.tsx`](../src/embed/standalone.tsx)), which mounts `createStandaloneHost()` ([`src/embed/standaloneHost.ts`](../src/embed/standaloneHost.ts)) through the internal `mountDesigner()` in [`src/embed/mount.tsx`](../src/embed/mount.tsx) — the same function the public `mount()` uses with the embedded adapter.

Standalone behavior is unaffected by embedding: page-DOM rendering (no shadow root), document-level theme, IndexedDB session/mocks/variables autosave, `#d=` share-hash bootstrap and same-tab re-bootstrap, share link and theme toggle in the chrome. Pushes on a standalone handle behave exactly as they do in an embed — one lifecycle, one push path.

#### Pushes across a re-bootstrap ([issue #118](https://github.com/schlomo/odl-drawcustom-designer/issues/118))

A re-bootstrap (standalone same-tab `#d=` navigation; embedded hosts never re-bootstrap today) discards the running App entirely and mounts a fresh one from the new bootstrap. What a host pushed before that moment is not simply forgotten:

- **`setStates()`, `setActions()`, `setTargets()` replay into the fresh App.** These are host context, not document content, so the designer keeps reflecting whatever the host last pushed on each of these channels across the re-bootstrap — the same "eventually applied" guarantee a push gets on first mount, extended past a re-bootstrap.
- **`setPayload()` does not replay — the new bootstrap always wins.** `payload` is document content, and a bootstrap is the payload authority: a payload pushed under the discarded generation is superseded the moment the new bootstrap resolves, the same way a fresh document replaces whatever was open before. Push `setPayload()` again after the re-bootstrap if the new document still needs it.
- **Replay order across channels is fixed** (`states`, then `payload`, then `actions`, then `targets`), independent of the order the host originally pushed them in.
- **A re-registration *within* the same generation replays nothing** — e.g. `setTheme()` gives `bridge` a new `host` identity and re-triggers the registration effect, but that re-registration does not re-assert `states`/`actions`/`targets`, so it can never overwrite a user's own in-designer choice (a manual display unlock, an in-progress edit) with a stale push. Replay only ever happens when a re-bootstrap has actually discarded the previous App.
- **Single-target re-lock asymmetry is inherent, not a bug to fix**: if the user unlocks the display picker after a `setTargets()` push and then a real re-bootstrap occurs, the fresh App re-adopts and re-locks to the replayed target — discarding the App discards the in-progress "unlocked" choice along with everything else that lived only in that App's state. The multi-target case is the mirror image, not an exception: after a `setTargets()` push with more than one entry and a user pick, a re-bootstrap still replays the whole list, but adoption only auto-applies to a single-entry list — the pick itself lived only in the discarded App's state, so it is lost too, and the fresh App's canvas falls back to the designer's own default rather than the picked target.

### Host adapters

Everything that would otherwise be an `embedded` conditional in the React shell is policy on the `DesignerHost` adapter ([`src/embed/host.ts`](../src/embed/host.ts)):

| Policy | Standalone | Embedded (`mount()`) |
|--------|-----------|----------------------|
| `styleScope` | `page` (page's own stylesheet) | `shadow` (isolated root + injected CSS) |
| `title` | the product name (ADR-014) | the `title` mount option, or the product name |
| `theme` | `{ owner: 'designer' }` — persisted preference on `document.documentElement`, theme toggle shown | `{ owner: 'host', value }` — fixed, scoped to the mount wrapper |
| `fill` | `viewport` | `container` |
| `shareLink` | `true` | `false` |
| `persistence` | IndexedDB writers | `null` — the host owns the payload; with the [`persistence`](#persistence) mount option, writers to that key's own IndexedDB store |
| `actions` / `onAction` | absent — no action chrome | host-registered buttons |
| `targets` / `onTargetSelected` | absent — no display picker | host-pushed displays in the picker |
| `onTargetDetails` | absent — no details button | the handler for targets that declare `details` |
| `renderPreview` | absent — no Display preview toggle | host-rendered preview when supplied |
| `resolveAsset` | absent — local resolution only | host-supplied last tier when supplied |
| `assetUploadsEnabled` | always `true` | `false` only when `hostOwnsAssets` is set |
| `assetUploadsHint` | never set | the `hostOwnsAssets` `{ hint }` string, or absent |
| `loadBootstrap` | async: session + `#d=` hash | sync: `payload`/`states`/`targets` options (async overlay of the kept design with `persistence`) |

The interface is **internal on purpose** — it references internal types, so publishing it would freeze designer internals under semver ([`docs/releasing.md`](releasing.md)). The public embedded surface is `mount`, `MountOptions`, `MountHandle` and the host data contract above.
