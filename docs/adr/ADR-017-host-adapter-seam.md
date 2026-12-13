# ADR-017: Host-adapter seam (one mount lifecycle)

## Status

Accepted — implemented in [issue #72](https://github.com/schlomo/odl-drawcustom-designer/issues/72) (maintainer ruling 2026-07-20). Extends
[ADR-010](ADR-010-ha-embed-mode.md) (embed mode) and
[ADR-006](ADR-006-ui-framework-react.md) (React shell).

Amended at 2.0 ([issue #121](https://github.com/schlomo/odl-drawcustom-designer/issues/121)):
the `onSaveRequest` policy field and the `setCapabilities()` push are **gone** —
save/send is the [ADR-018](ADR-018-host-ui-seam.md) actions seam, and `targets`
is the only display channel. The adapter shape, the one-lifecycle decision and
the uniform-push rule below are unchanged; the tables and consequences state the
2.0 members, with the 1.x names they superseded noted inline where the record
matters.

Amended 2026-09-01: `DesignerHost` gained `assetUploadsEnabled: boolean` and
`assetUploadsHint?: string`, the adapter's rendering of
`MountOptions.hostOwnsAssets` — `true` for the standalone adapter and every
embedded mount that does not set `hostOwnsAssets`, `false` (with the option's
optional `{ hint }`) for one that does. Full contract, including the
write-boundary enforcement in `useProjectState`, lives in
[ADR-002](ADR-002-local-content-map.md#hostownsassets-read-only-content-tab)
and [`docs/embedding.md`](../embedding.md#hostownsassets-adr-002).

## Context

[Issue #20](https://github.com/schlomo/odl-drawcustom-designer/issues/20) made the designer embeddable and [PR #67](https://github.com/schlomo/odl-drawcustom-designer/pull/67) split mounting in two:
`mountStandaloneApp()` ([`src/embed/standalone.tsx`](../../src/embed/standalone.tsx)) and `mount()`
([`src/embed/mount.tsx`](../../src/embed/mount.tsx)) became **sibling** functions over one App shell. Each
owned its own lifecycle: standalone did document-level theme, the async
IndexedDB/share-hash bootstrap and hashchange re-bootstrap; embedded did the
shadow root, stylesheet injection, container-scoped theme and the host push
queue. The React shell then split behavior on a single `embedded = host != null`
flag: autosave off, share link hidden, Save button shown, viewport vs container
height.

That is a drift class, not just duplication:

- Every lifecycle fix had to be applied twice, or silently applied to one
  runtime (the e2e suites cover both, so drift surfaces late and as a
  full-page bug: theme flash, lost session, page-scrolling embeds).
- `embedded` is a *mode*, so each new host meant another branch inside the
  shell. The M4 HA panel ([issue #25](https://github.com/schlomo/odl-drawcustom-designer/issues/25)) would have been a third mode.
- The standalone SPA — the runtime with real users — was the one path the
  embed test suites never exercised.

## Decision

**One mount lifecycle, three host adapters.**

`mountDesigner(container, host)` ([`src/embed/mount.tsx`](../../src/embed/mount.tsx)) is the single
lifecycle: DOM/render-target setup, the React root, bootstrap (sync or async,
including host-driven re-bootstraps) and the pre-registration push queue.
A re-bootstrap discards the running App and its live `HostPushTarget`
registration entirely; the lifecycle replays each channel's most recent push
into the fresh App's registration so nothing a host already pushed is lost —
except `payload`, where the new bootstrap is the authority and always wins
([issue #118](https://github.com/schlomo/odl-drawcustom-designer/issues/118),
`docs/embedding.md` § "Pushes across a re-bootstrap").
Everything that was a mode conditional is now policy declared by a
**`DesignerHost`** adapter ([`src/embed/host.ts`](../../src/embed/host.ts)):

| Member | Why it is host policy |
|--------|----------------------|
| `styleScope: 'shadow' \| 'page'` | Embedded needs bidirectional CSS isolation (issue #21); the standalone SPA must stay in the page DOM — its theme class lives on `document.documentElement`, which `.dark`-descendant selectors cannot cross a shadow boundary |
| `title: string` | The name in the shell's header: the product name ([ADR-014](ADR-014-product-naming.md)) standalone, the host's `title` mount option embedded (added 2026-12-13). Required, so no adapter gets a name by default |
| `theme: { owner: 'designer' } \| { owner: 'host', value }` | Replaces three shell conditionals at once: apply-to-document, which theme the shell paints, and whether the theme toggle is offered |
| `fill: 'viewport' \| 'container'` | Shell height: full page vs host-sized container |
| `shareLink: boolean` | The share URL is the app's own URL ([ADR-005](ADR-005-share-hash-format.md)) — an embedding host page has none |
| `persistence: DesignerPersistence \| null` | Session/mocks/variables writers. `null` = the host owns persistence ([ADR-010](ADR-010-ha-embed-mode.md)). The M4 HA panel adapter can write HA storage without touching the shell |
| `actions?` / `onAction?` | Host toolbar buttons and the callback they fire — the only save/send channel ([ADR-018](ADR-018-host-ui-seam.md)). *Superseded the 1.x `onSaveRequest?` field (“Save channel; presence alone shows the Save button”), removed at 2.0.* |
| `targets?` / `onTargetSelected?` | The displays the host knows about and the selection report — the only display channel. *Superseded the 1.x `capabilities`/`lock` options and `setCapabilities()`, removed at 2.0.* |
| `onTargetDetails?` | The handler for targets that declare `details` ([ADR-018](ADR-018-host-ui-seam.md), amendment 2026-12-13): the user asked for the host's details of the selected target. Absent standalone |
| `loadBootstrap()` | Initial state. Async for standalone (IndexedDB + `#d=` hash), synchronous for embedded — so invalid `payload` YAML still throws out of `mount()` |
| `subscribeBootstrapChanges?` | Host-driven re-bootstrap; standalone's same-tab `#d=` navigation. Embedded hosts push through `MountHandle` instead |
| `registerPushTarget?` | Supplied by the lifecycle (it owns the push queue), never by an adapter |

Adapters:

| Adapter | Module | Runtime |
|---------|--------|---------|
| Standalone | [`src/embed/standaloneHost.ts`](../../src/embed/standaloneHost.ts) | GitHub Pages SPA — page DOM, document theme, IndexedDB persistence, share hash |
| Embedded | [`src/embed/embeddedHost.ts`](../../src/embed/embeddedHost.ts) | What the public `mount(container, options)` builds — shadow DOM, host theme, no persistence, host `actions`/`targets` |
| HA panel | M4, [issue #25](https://github.com/schlomo/odl-drawcustom-designer/issues/25) | A third adapter (live states, HA-side persistence) — **not a third mode** |

The seam is **internal**. `DesignerHost` references internal types
(`AppBootstrap`, storage payloads), so it is deliberately not exported from the
library entry: publishing it would freeze designer internals under semver
([issue #23](https://github.com/schlomo/odl-drawcustom-designer/issues/23)). The **embedded host API surface is unchanged** — `MountOptions`,
`MountHandle` and the host data contract are byte-for-byte the 1.0.0 shapes;
`mount()` is now just the embedded adapter's factory over `mountDesigner`.

### Conditionals that deliberately stayed declared data, not methods

`fill` and `shareLink` are booleans/enums on the adapter rather than adapter
methods: they always correlate with `styleScope` for today's two adapters, and
turning them into methods would be more machinery than the flag they replace.
Collapsing them into a single `mode` field would just rename the `embedded`
flag we removed — the point is that the shell reads *policy* and no longer
knows a mode exists. Debounce timing for persistence likewise stays in the
shell (`useProjectState`); the adapter supplies only the writers.

## Consequences

- **One lifecycle path.** The standalone SPA is the standalone adapter over
  `mountDesigner`; a lifecycle fix lands once. The embed test suites now cover
  the standalone wiring, and [`tests/embed/standalone-host.test.tsx`](../../tests/embed/standalone-host.test.tsx) pins the
  standalone-observable behavior (page DOM, document theme, IndexedDB autosave,
  `#d=` bootstrap and re-bootstrap, share link + theme toggle, no Save button).
- `mountStandaloneApp()` now returns a `MountHandle`, so a standalone mount can
  be torn down (`destroy()` also unsubscribes the hashchange listener — the
  leak that made two standalone bootstraps race over the same `#d=` hash in
  tests). `setTheme()` throws for a host that owns the theme preference rather
  than silently doing nothing; the guard is keyed on **theme ownership**, not
  style scope, so a shadow-scoped adapter that owns its theme (an HA panel
  following HA's) rejects the push too.
- **Bootstrap ordering is the lifecycle's job, not the adapter's.** Two
  guarantees, both behavior-tested:
  - The first bootstrap is resolved **before** the container is touched, so a
    synchronously failing load (`mount({ payload })` on invalid YAML) leaves no
    shadow root, wrapper or React root behind and the host can retry into the
    same container.
  - Every started load carries a sequence token checked on resolve: with two
    bootstraps in flight (rapid `#d=` navigation), the **newest started** one
    renders even if it resolves first. Without it a stale load that resolved
    last silently won.
- **`destroy()` does not revert document-level theme.** The standalone adapter
  owns the page, so stripping `.dark`/`data-theme` off `documentElement` on
  teardown would only flash the light theme at a dark-theme user; the next
  mount re-applies the stored preference anyway. `destroy()` tears down React,
  subscriptions and the mount's own DOM — document-level theme deliberately
  persists (pinned in `tests/embed/standalone-host.test.tsx`).
- **Handle pushes are uniform across adapters.** The lifecycle registers the
  push target for every host, so `setTargets()` / `setStates()` /
  `setPayload()` on the standalone handle behave exactly like embed pushes (a
  single-display `setTargets()` push locks the standalone display config,
  unlockable as usual — at 1.x this sentence named `setCapabilities()`, which
  the targets seam replaced). One push path, no per-adapter carve-out.
- **The push target registers in a layout effect, not a passive one**
  ([issue #115](https://github.com/schlomo/odl-drawcustom-designer/issues/115)).
  It is the shell's imperative handle to the host and, like
  `useImperativeHandle`, has to exist the moment the DOM does. Passive
  registration left a macrotask-wide window — far wider under CPU contention —
  between the commit and the queue drain, in which a push the host had already
  made was neither applied nor visible: the host painted a frame of default,
  unlocked display config, and anything sampling that frame saw the push as
  lost. Registering at commit time drains the pre-registration queue
  synchronously, so **the first frame a host can observe already reflects
  everything it pushed** (pinned in `tests/embed/mount-lifecycle.test.tsx`).
- **A push already applied survives a re-bootstrap too, except `payload`**
  ([issue #118](https://github.com/schlomo/odl-drawcustom-designer/issues/118)).
  The pre-registration queue above only covers a push made *before* the very
  first registration; a push applied straight to an already-live
  `HostPushTarget` (the ordinary case once the shell has mounted once) lives
  only in that App's React state, and a re-bootstrap (`generation` bump)
  discards that whole App for a fresh one whose registration never itself saw
  it. The lifecycle now replays each channel's last-applied push into every
  registration whose `generation` differs from the one last replayed —
  `states`/`actions`/`targets` (host context) replay across the re-bootstrap;
  `payload` (document content) does not, since `applyBootstrap` clears it the
  moment a new bootstrap takes over — the new document is always the payload
  authority. Gating on `generation` rather than "has this registered before"
  matters: `registerPushTarget` also re-runs *within* the same generation
  (`setTheme()` gives `bridge` a new `host` identity; StrictMode
  double-invokes every effect once in dev) — replaying there would stomp
  whatever the live App did since the last replay (pinned in
  `tests/embed/rebootstrap-push-replay.test.tsx`).
- Document-level theme stays **adapter** code (`applyStoredDocumentTheme` in
  [`src/embed/standalone.tsx`](../../src/embed/standalone.tsx), plus `useThemePreference`'s
  `applyToDocument`): the shared mount internals still never touch
  `document.documentElement`, `document.head` or global theme ([PR #67](https://github.com/schlomo/odl-drawcustom-designer/pull/67)/[#74](https://github.com/schlomo/odl-drawcustom-designer/pull/74)).
- `App` and `useProjectState` now take a **required** `host`. Absent-host meant
  "implicitly standalone" — the exact default that could give an embedded mount
  document-level theming. Unit tests state which adapter they exercise
  (`createStandaloneHost()`), which is also better documentation.
- The M4 HA panel is an adapter file plus its live-state source; no shell
  changes, no third mode ([issue #25](https://github.com/schlomo/odl-drawcustom-designer/issues/25)).

## Alternatives considered

- **Keep sibling mounts, share helpers** — rejected: the drift class lives in
  the lifecycle (bootstrap, theme, root setup), which is exactly what helper
  extraction leaves duplicated.
- **Expose the host seam publicly (`mount(container, { host })`)** — rejected:
  `AppBootstrap` and the storage payloads would become semver-frozen public
  API for one internal consumer ([issue #23](https://github.com/schlomo/odl-drawcustom-designer/issues/23)).
- **Grow public `MountOptions` with async-bootstrap/persistence hooks so
  standalone uses the published `mount()` verbatim** — rejected for the same
  reason: it puts internal bootstrap shapes on the 1.0.0 surface. The internal
  `mountDesigner` gives the same single lifecycle with none of that cost.
- **Standalone renders into a shadow root too (fully uniform DOM)** —
  rejected: `.dark` on `document.documentElement` does not cross a shadow
  boundary, the page already links the stylesheet (injecting it again
  duplicates ~1.6 MiB gzip of assets), and every standalone e2e assertion
  about document scroll slack and page DOM would change meaning.
- **One `mode: 'standalone' | 'embedded'` field on the host** — rejected: that
  is the `embedded` flag with a new name; the shell would keep branching on
  identity instead of reading policy.
