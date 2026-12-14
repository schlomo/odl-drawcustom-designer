import { StrictMode } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import cssText from '../index.css?inline'
import {
  APP_VERSION,
  installHostAssetResolver,
  parseYamlPayload,
  serializeYamlPayload,
  type DrawElement,
} from '../core'
import { App } from '../ui/App'
import { commitFocusedField } from '../ui/lib/fieldDrafts'
import type { AppBootstrap } from '../ui/bootstrap/appBootstrap'
import { createEmbeddedHost } from './embeddedHost'
import { hostSuppliedTheme, type DesignerHost } from './host'
import { assertActionsAreHandled, normalizeHostActions } from './hostActions'
import { assertHostStates } from './hostContract'
import { assertTargetDetailsAreHandled, normalizeHostTargets } from './hostTargets'
import type {
  DesignerStatus,
  EmbedTheme,
  HostPushTarget,
  MountHandle,
  MountOptions,
} from './types'

const STYLE_MARKER = 'data-odl-designer-styles'

/**
 * The shadow root the designer renders into (issue #21): reuse one the host
 * already attached (the OpenDisplay HA panel pattern — a custom element
 * calling `this.attachShadow({ mode: 'open' })` and mounting into itself),
 * otherwise create it. All designer DOM and styles live inside this root,
 * so host-page CSS cannot reach the designer and designer CSS cannot leak
 * out.
 */
function resolveShadowRoot(container: HTMLElement): ShadowRoot {
  return container.shadowRoot ?? container.attachShadow({ mode: 'open' })
}

/**
 * Inject the compiled stylesheet into the mount's shadow root. Injected once
 * per root; multiple mounts share it, and destroy() intentionally leaves it
 * in place.
 */
function injectStyles(shadowRoot: ShadowRoot): void {
  if (shadowRoot.querySelector(`style[${STYLE_MARKER}]`)) {
    return
  }
  const style = shadowRoot.host.ownerDocument.createElement('style')
  style.setAttribute(STYLE_MARKER, '')
  style.textContent = cssText
  shadowRoot.appendChild(style)
}

/** Theme lives on the designer's own wrapper — never on the host document. */
function applyTheme(wrapper: HTMLElement, theme: EmbedTheme): void {
  wrapper.classList.toggle('dark', theme === 'dark')
  wrapper.dataset.theme = theme
}

/** The DOM the shell renders into, per the host's style-scope policy. */
interface RenderTarget {
  element: HTMLElement
  setTheme(theme: EmbedTheme): void
  cleanup(): void
}

function createRenderTarget(container: HTMLElement, host: DesignerHost): RenderTarget {
  // Whether a theme may be pushed is decided by theme *ownership*, not by
  // style scope: an adapter that owns the preference itself rejects the push
  // whatever its DOM looks like, so a shadow-scoped adapter with a
  // designer-owned theme (the M4 HA panel following HA's theme) is guarded by
  // construction.
  const themeSetter = (element: HTMLElement): RenderTarget['setTheme'] =>
    host.theme.owner === 'designer'
      ? () => {
          throw new Error('setTheme() is unavailable: this host owns the theme preference')
        }
      : (theme) => applyTheme(element, theme)

  if (host.styleScope === 'page') {
    // Standalone SPA: the page already links the stylesheet, and the theme
    // class belongs to `document.documentElement` (the designer's own
    // preference — see useThemePreference). Nothing to isolate, nothing to
    // scope: render into the container itself so the page DOM is unchanged.
    return {
      element: container,
      setTheme: themeSetter(container),
      cleanup() {},
    }
  }

  const shadowRoot = resolveShadowRoot(container)
  injectStyles(shadowRoot)

  const wrapper = container.ownerDocument.createElement('div')
  wrapper.style.height = '100%'
  // In-shadow anchor for designer-internal overlays (e.g. CodeMirror
  // tooltips): everything that would otherwise portal to document.body must
  // stay inside the shadow boundary to keep its styles.
  wrapper.setAttribute('data-odl-designer-root', '')
  applyTheme(wrapper, hostSuppliedTheme(host) ?? 'light')
  shadowRoot.appendChild(wrapper)

  return {
    element: wrapper,
    setTheme: themeSetter(wrapper),
    cleanup: () => wrapper.remove(),
  }
}

/**
 * `MountHandle.getStatus()`'s answer in the pre-registration window (issue
 * #133) — before the shell's status source has registered, there have been no
 * edits, no revisions and no selection to report, and a synchronous host's
 * initial `payload` has already been validated by `loadBootstrap()` (invalid
 * YAML throws out of `mount()` itself), so `yamlValid: true` is always safe
 * here. The same "safe default before the shell exists" shape `getPayload()`'s
 * bootstrap fallback uses for text.
 */
function defaultDesignerStatus(): DesignerStatus {
  return Object.freeze({
    yamlValid: true,
    lastEditAt: null,
    payloadRevision: 0,
    selectedElementCount: 0,
    persisted: false,
  })
}

/**
 * The one designer mount lifecycle (issue #72, ADR-017): every runtime —
 * standalone SPA, embedded host page, the future HA panel — is a
 * {@link DesignerHost} adapter over this function. It owns DOM setup, the
 * React root, bootstrap (sync or async, plus host-driven re-bootstraps) and
 * the host push queue; the adapter owns policy.
 *
 * Internal: the public embedded API is {@link mount}.
 */
export function mountDesigner(container: HTMLElement, host: DesignerHost): MountHandle {
  /**
   * Everything mounting has taken ownership of, in the order it was taken.
   * Unwound newest-first by exactly two exits: `destroy()`, and any synchronous
   * failure before the first committed frame (`duringMount` below).
   *
   * One list rather than two teardown sequences on purpose: the container's
   * pristine guarantee (issue #116) is only worth anything if every later
   * addition to mounting is covered by construction. The host asset tier
   * (issue #138) is the case in point — installed before any DOM exists, so a
   * failing mount that only cleaned up DOM would leave an orphan tier per
   * attempt, each shadowing the next.
   */
  const teardown: Array<() => void> = []

  const unwind = () => {
    for (const undo of teardown.splice(0).reverse()) {
      undo()
    }
  }

  /** Run one mount step; on failure unwind what mounting owns and re-throw. */
  const duringMount = <T,>(step: () => T): T => {
    try {
      return step()
    } catch (error) {
      unwind()
      throw error
    }
  }

  // The host's persistence store is the first thing mounting owns, so it is
  // the last thing undone: its close runs after React's unmount has flushed
  // the pending writes, and waits for them. A mount that fails anywhere below
  // closes it too — the restore inside `loadBootstrap()` may already have
  // opened a connection.
  const persistence = host.persistence
  if (persistence?.close) {
    teardown.push(() => void persistence.close!())
  }

  // Resolve the first bootstrap *before* touching the container: a synchronous
  // host throws on invalid YAML (`mount({ payload })` by contract), and that
  // throw must leave the container exactly as the host handed it over —
  // otherwise every failed attempt strands a shadow root, a wrapper and a
  // React root the host can never reach to clean up.
  const initialBootstrap = duringMount(() => host.loadBootstrap())

  // The host's asset tier goes live before the first frame is rendered (issue
  // #138): the initial payload's own fonts and images resolve through it, so a
  // host-supplied font never flashes as a render error on the way in. Disposing
  // it also forgets everything this mount cached, and evicts the host bytes
  // downstream caches kept.
  if (host.resolveAsset) {
    teardown.push(installHostAssetResolver(host.resolveAsset))
  }

  const target = duringMount(() => createRenderTarget(container, host))
  teardown.push(() => target.cleanup())

  // Pushes can arrive before React has flushed the effect that registers the
  // push target (effects flush asynchronously); queue them and replay in
  // order on registration so no host data is dropped.
  let pushTarget: HostPushTarget | null = null
  const pendingPushes: Array<(target: HostPushTarget) => void> = []

  // Whatever the host most recently pushed on each channel (issue #118): a
  // push applied straight to a live `pushTarget` (the common case once the
  // shell has mounted once) lands only in that App instance's React state —
  // `pendingPushes` above is already empty by then, since it exists only for
  // the pre-registration window. A re-bootstrap (`generation` bump) discards
  // that whole App and mounts a fresh one, whose `registerPushTarget` call
  // registers a brand new target that never itself saw the push. Replaying
  // these slots on the first registration of a *new* generation (below)
  // closes that gap for `states`/`actions`/`targets` — host context that
  // outlives any one document. `payload` is document content, not host
  // context: a bootstrap is the payload authority, so `applyBootstrap` below
  // clears this slot the moment a new bootstrap takes over, and an earlier
  // payload push is never replayed over it.
  //
  // Gated on `generation`, not "has this ever registered before" (adversarial
  // review of #159, critical finding): `registerPushTarget` re-runs whenever
  // `useProjectState`'s registration layout effect's deps change — not only
  // on a re-bootstrap, but within the *same* generation too, e.g. `setTheme()`
  // reassigning `bridge` (below) changes the `host` prop identity, and
  // StrictMode double-invokes every effect once in dev. Replaying into a
  // still-live App for the same generation would stomp whatever the user did
  // since the last replay — `replayedGeneration` makes the replay run at most
  // once per generation, exactly when the generation actually changed.
  type PushChannel = 'states' | 'payload' | 'actions' | 'targets'
  const lastPushes: Record<PushChannel, ((target: HostPushTarget) => void) | null> = {
    states: null,
    payload: null,
    actions: null,
    targets: null,
  }
  // The generation the replay above last ran for. 0 is a sentinel meaning
  // "never" — generations themselves start at 1 (see `generation` below) —
  // so the very first registration ever (fully covered by draining
  // `pendingPushes`) is distinguishable from a genuine re-bootstrap.
  let replayedGeneration = 0

  const push = (channel: PushChannel, apply: (target: HostPushTarget) => void) => {
    lastPushes[channel] = apply
    if (pushTarget) {
      apply(pushTarget)
      return
    }
    pendingPushes.push(apply)
  }

  // The read mirror of the push queue above (issue #104): `getPayload()`
  // calls whatever the shell last registered here. Before that registration
  // effect has run — the pre-registration window `pendingPushes` also
  // exists for — there is nothing to call, so `getPayload()` falls back to
  // the bootstrap payload via `bootstrap` below instead of queuing (a read
  // has no "later" to replay into; it must answer synchronously, right now).
  let payloadSource: (() => string) | null = null

  // The mirror of `payloadSource` for the designer's own PNG export (issue
  // #109 review, maintainer-ruled demo fix): `getPngBlob()` calls whatever
  // the shell last registered here. Unlike `payloadSource`, there is no
  // bootstrap fallback — a raster needs fonts/assets the shell only has once
  // it has rendered at least once, so a call in the brief pre-registration
  // window rejects instead of answering with something meaningless.
  let pngSource: (() => Promise<Blob>) | null = null

  // The mirror of `payloadSource` for `getStatus()` (issue #133): `getStatus()`
  // calls whatever the shell last registered here, falling back to
  // `defaultDesignerStatus()` before that registration has run — the same
  // "pull, don't push" shape as `payloadSource` above, but for the derived
  // status snapshot instead of the payload text.
  let statusSource: (() => DesignerStatus) | null = null

  // The latest `setPayload()` accepted into `pendingPushes` during the
  // pre-registration window (Copilot finding on #104): once
  // `registerPushTarget` runs, queued pushes drain in order into
  // `applyPayload`, so this is exactly the elements the designer is about to
  // adopt as its payload. The `getPayload()` fallback below must serialize
  // *this*, not the original bootstrap — no other push channel touches the
  // payload, so only `setPayload` ever updates it, and parsing already
  // happened in `setPayload` (throw semantics on invalid YAML unchanged).
  let pendingPayloadElements: DrawElement[] | null = null

  let bridge: DesignerHost = {
    ...host,
    registerPushTarget(target) {
      pushTarget = target
      for (const apply of pendingPushes.splice(0)) {
        apply(target)
      }
      // Replay at most once per generation (issue #118, see `lastPushes`
      // above): only when this registration belongs to a generation the
      // replay hasn't already run for, and never on the very first
      // registration ever (`replayedGeneration === 0`) — that one is fully
      // covered by draining `pendingPushes` above, and replaying here too
      // would re-apply the same pushes a second time into the same target.
      // A same-generation re-registration (StrictMode's dev double-invoke,
      // or a `host` identity change from `setTheme()`) intentionally
      // replays nothing — the live App may have moved on since the last
      // replay, and re-asserting stale channel values would stomp it.
      if (replayedGeneration !== 0 && generation !== replayedGeneration) {
        for (const apply of Object.values(lastPushes)) {
          apply?.(target)
        }
      }
      replayedGeneration = generation
      return () => {
        if (pushTarget === target) {
          pushTarget = null
        }
      }
    },
    registerPayloadSource(getPayload) {
      payloadSource = getPayload
      return () => {
        if (payloadSource === getPayload) {
          payloadSource = null
        }
      }
    },
    registerRenderSource(getPngBlob) {
      pngSource = getPngBlob
      return () => {
        if (pngSource === getPngBlob) {
          pngSource = null
        }
      }
    },
    registerStatusSource(getStatus) {
      statusSource = getStatus
      return () => {
        if (statusSource === getStatus) {
          statusSource = null
        }
      }
    },
  }
  let destroyed = false
  let bootstrap: AppBootstrap | null = null
  // Bumped per bootstrap: a re-bootstrap (standalone `#d=` navigation) is a
  // fresh project, so the shell remounts instead of merging into live state.
  let generation = 0
  // Bumped per *started* load: rapid `#d=` navigation can leave two async
  // bootstraps in flight, and the one that resolves last is not necessarily
  // the one the user asked for last. Only the newest load may render.
  let loadSequence = 0

  const root = duringMount(() => createRoot(target.element))
  teardown.push(() => root.unmount())
  // Unwound newest-first, so this runs before the unmount: a focused draft
  // field's draft, and the YAML editor's pending parse — through the same
  // flush `getPayload()` uses — are committed while the shell can still keep
  // them; the unmount then flushes the pending store writes.
  teardown.push(() => {
    commitFocusedField(target.element)
    const read = payloadSource
    if (read) flushSync(() => void read())
  })
  const renderApp = () => {
    if (!bootstrap) {
      return
    }
    root.render(
      <StrictMode>
        <App key={generation} bootstrap={bootstrap} host={bridge} />
      </StrictMode>,
    )
  }

  const applyBootstrap = (next: AppBootstrap) => {
    // A bootstrap supersedes earlier payload pushes; host context survives
    // (issue #118 high finding): `payload` is document content, and this new
    // bootstrap — not whatever the host last pushed to a now-superseded
    // generation — is the payload authority for the generation about to
    // render. Clearing here means `registerPushTarget`'s replay (above) never
    // re-applies a stale payload over it. `states`/`actions`/`targets` are
    // host context, not document content, and are deliberately left alone —
    // they replay across the re-bootstrap.
    lastPushes.payload = null
    bootstrap = next
    generation += 1
    renderApp()
  }

  const renderLoaded = (loaded: AppBootstrap | Promise<AppBootstrap>) => {
    const sequence = (loadSequence += 1)
    if (!(loaded instanceof Promise)) {
      // A synchronous host renders in this tick; its exception already reached
      // the caller from `loadBootstrap()` — `mount({ payload })` throws on
      // invalid YAML by contract.
      applyBootstrap(loaded)
      return
    }
    void loaded
      .then((next) => {
        if (destroyed || sequence !== loadSequence) {
          // A newer bootstrap was started while this one was in flight; it
          // owns the screen even if it resolved first.
          return
        }
        applyBootstrap(next)
      })
      .catch((error: unknown) => {
        // Keep whatever is on screen; a first-load failure is the adapter's
        // to turn into a usable fallback bootstrap.
        console.error('Designer bootstrap failed', error)
      })
  }

  const loadAndRender = () => {
    renderLoaded(host.loadBootstrap())
  }

  // The last step mounting can fail at: a synchronous render failure is as
  // unrecoverable as a bootstrap one, so the container goes back untouched
  // instead of half-mounted.
  duringMount(() => {
    renderLoaded(initialBootstrap)
  })

  const unsubscribeBootstrap = host.subscribeBootstrapChanges?.(loadAndRender)
  if (unsubscribeBootstrap) {
    teardown.push(unsubscribeBootstrap)
  }

  const assertMounted = () => {
    if (destroyed) {
      throw new Error('MountHandle used after destroy()')
    }
  }

  return {
    version: APP_VERSION,
    destroy() {
      assertMounted()
      destroyed = true
      // Same list, same order as a failed mount unwinds — see `teardown`.
      unwind()
    },
    setStates(states) {
      assertMounted()
      // Validated before queueing, same reason as `setActions()`/`setTargets()`
      // below: a queued push cannot report its own failure to the host later.
      // Ordering is the point (maintainer ruling 2026-08-17) — a rejected push
      // must not latch the host-fed policy or become the retained
      // last-applied reference, or the identical re-push a ticking host makes
      // gets deduped as "unchanged" and the channel stays wedged.
      assertHostStates(states)
      push('states', (target) => target.applyStates(states))
    },
    setPayload(payload) {
      assertMounted()
      const elements = parseYamlPayload(payload)
      if (!pushTarget) {
        pendingPayloadElements = elements
      }
      push('payload', (target) => target.applyPayload(elements))
    },
    setActions(actions) {
      assertMounted()
      // Validate before queueing, so a malformed list throws at the push that
      // carries it and leaves the designer untouched — a queued push cannot
      // report its own failure to the host later. `onAction` is fixed at
      // mount, so a host that registered none never gains one: reject the
      // push instead of painting permanently inert buttons.
      const normalized = normalizeHostActions(actions)
      assertActionsAreHandled(normalized, host.onAction, 'setActions()')
      push('actions', (target) => target.applyActions(normalized))
    },
    setTargets(targets) {
      assertMounted()
      // Validated before queueing, same reason as `setActions()` above: a
      // queued push cannot report its own failure to the host later.
      // `onTargetSelected` is optional (a selection still reaches the host
      // through `onAction`'s context); `onTargetDetails` is required by any
      // target that declares `details`, as `onAction` is by actions.
      const normalized = normalizeHostTargets(targets)
      assertTargetDetailsAreHandled(normalized, host.onTargetDetails, 'setTargets()')
      push('targets', (pushTarget) => pushTarget.applyTargets(normalized))
    },
    setTheme(nextTheme) {
      assertMounted()
      // Throws for a host that owns the theme preference (standalone).
      target.setTheme(nextTheme)
      bridge = { ...bridge, theme: { owner: 'host', value: nextTheme } }
      renderApp()
    },
    getPayload() {
      assertMounted()
      if (payloadSource) {
        return payloadSource()
      }
      // Nothing registered yet (pre-registration window, or the initial
      // bootstrap load is still in flight for an async host): report the
      // latest queued `setPayload()` push if one exists — the drained queue
      // will apply it as the designer's payload the moment registration
      // happens — otherwise the bootstrap payload, or while an asynchronous
      // bootstrap is still loading the document the host handed in, rather
      // than throwing or returning nothing.
      return serializeYamlPayload(
        pendingPayloadElements ?? bootstrap?.elements ?? host.provisionalElements?.() ?? [],
      )
    },
    getPngBlob() {
      assertMounted()
      if (!pngSource) {
        return Promise.reject(
          new Error('MountHandle.getPngBlob() called before the designer finished mounting'),
        )
      }
      return pngSource()
    },
    getStatus() {
      assertMounted()
      return statusSource ? statusSource() : defaultDesignerStatus()
    },
  }
}

/**
 * Mount the designer into an arbitrary host container (issue #20, ADR-010).
 * Renders into an open shadow root on the container — created here, or
 * reused when the host attached one already (issue #21) — so styles are
 * isolated in both directions.
 *
 * The host pushes data through the returned handle; the designer never
 * persists the payload itself — the host reads the current drawcustom YAML
 * through `getPayload()`, or receives it with the action the user clicked
 * (ADR-018). Invalid `payload` YAML throws synchronously (here and in
 * `setPayload`).
 *
 * This is the embedded host adapter over {@link mountDesigner} (ADR-017);
 * the standalone SPA is a sibling adapter over the same lifecycle.
 */
export function mount(container: HTMLElement, options: MountOptions = {}): MountHandle {
  return mountDesigner(container, createEmbeddedHost(options))
}
