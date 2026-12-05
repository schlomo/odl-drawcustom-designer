import { INDEXEDDB_NAME, normalizeImportedPayload } from '../core'
import {
  DesignerDatabase,
  readMocksFromDb,
  readSessionFromDb,
  readVariablesFromDb,
  writeMocksToDb,
  writeSessionToDb,
  writeVariablesToDb,
} from '../storage'
import type { AppBootstrap } from '../ui/bootstrap/appBootstrap'
import { DEFAULT_DISPLAY_CONFIG } from '../ui/preferences/displayConfig'
import type { DesignerDemo, DesignerHost, DesignerPersistence } from './host'
import { assertActionsAreHandled, normalizeHostActions } from './hostActions'
import { autoAdoptedHostTarget, normalizeHostTargets } from './hostTargets'
import {
  assertHostStates,
  displaySpecToCanvas,
  hostStatesToMockData,
  parseHostPayload,
} from './hostContract'
import type { HostDemo, HostTarget, MountOptions } from './types'

/**
 * A host's Load Demo, parsed once at mount: its `payload` gets exactly the
 * treatment `MountOptions.payload` gets (`parseHostPayload`, then cursor
 * positions made explicit and dead keys dropped) and throws the same errors,
 * so a malformed demo fails `mount()` instead of the Load Demo click later.
 * The normalization is silent — a demo is a fresh document the host authored,
 * not an import the user should be told was adjusted.
 */
function normalizeHostDemo(demo: HostDemo): DesignerDemo {
  if (typeof demo !== 'object' || demo === null) {
    throw new TypeError('Invalid host demo: demo must be { payload, variables? }')
  }
  const elements = normalizeImportedPayload(parseHostPayload(demo.payload, 'demo.payload')).elements
  const variables = demo.variables ?? {}
  if (
    typeof variables !== 'object' ||
    variables === null ||
    Array.isArray(variables) ||
    Object.values(variables).some((value) => typeof value !== 'string')
  ) {
    throw new TypeError('Invalid host demo: demo.variables must map names to strings')
  }
  return { elements, variables: { ...variables } }
}

function buildEmbedBootstrap(
  options: MountOptions,
  targets: readonly HostTarget[] | undefined,
): AppBootstrap {
  const mock = options.states
    ? hostStatesToMockData(options.states)
    : { states: {}, attributes: {} }
  // A single pushed display is adopted without a pick (issue #121): the mount
  // option is an initial push (ADR-018 seam grammar), so the very first painted
  // frame is already that display, locked — no host-visible window of default,
  // unlocked config, and no separate seeding option to keep in sync with it.
  const adopted = targets ? autoAdoptedHostTarget(targets) : null
  // A copy of the canonical defaults, never the shared object itself: the
  // bootstrap's canvas becomes live, mutable-by-setState designer state.
  const canvas = adopted
    ? displaySpecToCanvas(adopted.display, DEFAULT_DISPLAY_CONFIG.previewDitherMode)
    : { ...DEFAULT_DISPLAY_CONFIG }
  // A mount option is an initial push (ADR-018 seam grammar), so the host's
  // `payload` is held to the same import treatment a later `setPayload()` gets
  // in `useProjectState`: cursor-positioned elements made explicit at `0`, dead
  // `multiline` `spacing` dropped, and the shell told to say so.
  const payload = normalizeImportedPayload(
    options.payload === undefined ? [] : parseHostPayload(options.payload, 'payload'),
  )
  return {
    sessionName: 'Untitled',
    elements: payload.elements,
    ...(payload.normalized ? { normalization: payload.normalized } : {}),
    canvas,
    // Host-defined display (issue #70): presence is what enables the lock (and
    // starts locked), and re-locking returns to it.
    hostDisplay: adopted ? canvas : undefined,
    service: undefined,
    mockStates: mock.states,
    mockAttributes: mock.attributes,
    variables: {},
    importSource: 'default',
  }
}

const PERSISTENCE_KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

/**
 * The browser store behind `MountOptions.persistence`: its own IndexedDB
 * database per key, named so it can never be the standalone designer's
 * (`INDEXEDDB_NAME`) nor another key's.
 */
export function persistenceDatabaseName(key: string): string {
  return `${INDEXEDDB_NAME}-mount-${key}`
}

function openPersistence(persistence: MountOptions['persistence']): DesignerDatabase | null {
  if (persistence === undefined) return null
  const key: unknown = typeof persistence === 'object' && persistence !== null ? persistence.key : undefined
  if (typeof key !== 'string' || !PERSISTENCE_KEY.test(key)) {
    throw new TypeError(`Invalid persistence: key must match ${PERSISTENCE_KEY}`)
  }
  return new DesignerDatabase(persistenceDatabaseName(key))
}

function persistenceWriters(database: DesignerDatabase, hostOwnsStates: boolean): DesignerPersistence {
  return {
    writeSession: (payload) => void writeSessionToDb(payload, database),
    // Pushed states are the host's: only Simulator values are the user's work.
    writeMocks: (mock) => {
      if (!hostOwnsStates) void writeMocksToDb(mock, database)
    },
    writeVariables: (variables) => void writeVariablesToDb(variables, database),
  }
}

/**
 * The embed bootstrap with whatever the store keeps laid over it. A kept
 * design replaces the `payload` document; a single adopted target still
 * decides the display config, exactly as without a store.
 */
async function restorePersisted(
  base: AppBootstrap,
  database: DesignerDatabase,
  hostOwnsStates: boolean,
): Promise<AppBootstrap> {
  try {
    const [session, variables, mocks] = await Promise.all([
      readSessionFromDb(database),
      readVariablesFromDb(database),
      hostOwnsStates ? Promise.resolve(null) : readMocksFromDb(database),
    ])
    const restored: AppBootstrap = { ...base, variables: variables ?? base.variables }
    if (mocks) {
      restored.mockStates = mocks.states
      restored.mockAttributes = mocks.attributes
    }
    if (!session) return restored
    delete restored.normalization
    return {
      ...restored,
      sessionName: session.name,
      elements: session.elements,
      service: session.service,
      editHistory: session.editHistory,
      canvas: base.hostDisplay ? base.canvas : { ...base.canvas, ...session.canvas },
      importSource: 'session',
    }
  } catch (error) {
    console.error('Failed to read the persisted design; starting from the payload', error)
    return base
  }
}

/**
 * Embedded host adapter (issue #72, ADR-017): what the public
 * `mount(container, options)` API builds. Shadow-isolated DOM, host-supplied
 * theme scoped to the mount wrapper, no local persistence unless the host opts
 * in with `persistence` — the host owns the payload and reads it through `getPayload()` or an action callback (ADR-010,
 * ADR-018).
 */
export function createEmbeddedHost(options: MountOptions): DesignerHost {
  // Validated eagerly, before `mount()` touches the container: a malformed
  // action list must throw out of `mount()` itself (same contract as invalid
  // `payload` YAML), not half-mount and then fail while rendering. A mount
  // option *is* an initial push (ADR-018 seam grammar), so `states` is held to
  // the same standard as a later `setStates()` — identical validation, identical
  // error (maintainer ruling 2026-08-17).
  if (options.states !== undefined) {
    assertHostStates(options.states)
  }
  const actions = options.actions ? normalizeHostActions(options.actions) : undefined
  if (actions) {
    assertActionsAreHandled(actions, options.onAction, 'mount()')
  }
  const targets = options.targets ? normalizeHostTargets(options.targets) : undefined
  // The host demo is parsed here for the same reason: a malformed one must
  // throw out of `mount()` like an invalid `payload`, never out of a click.
  const demo = options.demo !== undefined ? normalizeHostDemo(options.demo) : undefined
  // The preview provider gets the same eager contract (issue #109): a
  // non-function would otherwise surface as a TypeError from inside a render,
  // long after `mount()` returned successfully and painted its toggle.
  if (options.renderPreview != null && typeof options.renderPreview !== 'function') {
    throw new TypeError('Invalid host preview renderer: renderPreview must be a function')
  }
  const database = openPersistence(options.persistence)
  const hostOwnsStates = options.states !== undefined
  return {
    styleScope: 'shadow',
    theme: { owner: 'host', value: options.theme ?? 'light' },
    fill: 'container',
    shareLink: false,
    // `null` unless the host opted in with `persistence`: then the host
    // still owns meaning, the designer only keeps this mount's work.
    persistence: database ? persistenceWriters(database, hostOwnsStates) : null,
    // Presence is the host-fed-states policy (issue #107): pushing `states` at
    // mount turns the Simulator off and paints the referenced-states panel on
    // the first frame instead — an initial push, exactly like `actions` and
    // `targets` (ADR-018 seam grammar).
    states: options.states,
    actions,
    onAction: options.onAction,
    targets,
    onTargetSelected: options.onTargetSelected,
    renderPreview: options.renderPreview,
    demo,
    // Last asset tier (issue #138): the mount lifecycle installs it, so the
    // very first frame can already paint host-supplied fonts and images.
    resolveAsset: options.resolveAsset,
    // Explicit host declaration, never inferred from `resolveAsset`'s
    // presence — a host may want the resolver tier AND local uploads
    // (ADR-002 host asset resolver). `hostOwnsAssets` (`true` or `{ hint }`,
    // both truthy) is the only thing that turns local writes off; every
    // other embedded mount keeps uploads on.
    assetUploadsEnabled: !options.hostOwnsAssets,
    // Only the `{ hint }` form carries a hint; `true` or absent means "the
    // UI supplies its own domain-neutral fallback".
    assetUploadsHint:
      typeof options.hostOwnsAssets === 'object' && options.hostOwnsAssets !== null
        ? options.hostOwnsAssets.hint
        : undefined,
    // Status notifications (issue #133): a stable closure fixed at mount,
    // like `onAction`/`renderPreview` — there is no update channel for it.
    onStatusChange: options.onStatusChange,
    // Synchronous: invalid `payload` YAML must throw out of `mount()` itself.
    // With a store, the validated bootstrap is then overlaid asynchronously.
    loadBootstrap: () => {
      const base = buildEmbedBootstrap(options, targets)
      return database ? restorePersisted(base, database, hostOwnsStates) : base
    },
  }
}
