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
import type { StatusMessage } from '../ui/lib/status-messages'
import type { DesignerPersistence } from './host'

/**
 * The browser store behind `MountOptions.persistence` for one mount: its own
 * IndexedDB database per key, opened by the restore and closed by the mount's
 * teardown once the unmount flush has settled.
 *
 * It fails safe and visibly, never silently:
 *
 * - **No IndexedDB** (some private modes): nothing is kept, and a notice
 *   says so.
 * - **A failed read** (including a store a newer designer wrote): this mount
 *   never writes to the store, so the work it holds is never overwritten by
 *   the `payload` the mount fell back to. Never deleted either — the
 *   standalone designer's wipe-and-reopen recovery does not apply here.
 * - **A failed write**: editing goes on, a notice says once that the work is
 *   not being kept, and it clears when a later write succeeds.
 */
export interface MountStore extends DesignerPersistence {
  restore(base: AppBootstrap): Promise<AppBootstrap>
  /** Wait for the writes already started, then release the connection. */
  close(): Promise<void>
}

type State =
  | { kind: 'opening' }
  | { kind: 'active' }
  | { kind: 'off'; notice: StatusMessage }
  | { kind: 'failing'; notice: StatusMessage }
  | { kind: 'closed' }

const OFF_SUMMARY = 'Your changes in this session are kept only while this page is open.'

function describe(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error)
}

export function createMountStore(name: string, hostOwnsStates: boolean): MountStore {
  const database = new DesignerDatabase(name, { wipeOnOpenFailure: false })
  const listeners = new Set<() => void>()
  const pending = new Set<Promise<unknown>>()
  let state: State = { kind: 'opening' }

  const setState = (next: State) => {
    state = next
    for (const listener of listeners) listener()
  }

  const goOff = (title: string, detail?: string) =>
    setState({ kind: 'off', notice: { severity: 'warning', title, summary: OFF_SUMMARY, detail } })

  /** Issue one write; the returned promise settles with it and never rejects (the failure is this store's to report). */
  const write = (run: () => Promise<unknown>): Promise<unknown> | undefined => {
    if (state.kind !== 'active' && state.kind !== 'failing') return undefined
    const settled = run().then(
      () => {
        if (state.kind === 'failing') setState({ kind: 'active' })
      },
      (error: unknown) => {
        if (state.kind !== 'active') return
        console.error('Failed to keep the design in this browser', error)
        setState({
          kind: 'failing',
          notice: {
            severity: 'warning',
            title: 'Your work is not being saved in this browser',
            summary: 'Editing still works, but leaving this page now may lose your latest changes.',
            detail: describe(error),
          },
        })
      },
    )
    pending.add(settled)
    void settled.finally(() => pending.delete(settled))
    return settled
  }

  return {
    async restore(base) {
      if (typeof globalThis.indexedDB === 'undefined' || globalThis.indexedDB === null) {
        goOff('This browser does not keep the designer’s work', 'Browser storage (IndexedDB) is not available here, for example in a private window.')
        return base
      }
      try {
        // Opened explicitly and without recovery: a store this designer
        // cannot read is left exactly as it is.
        await database.open()
        const [session, variables, mocks] = await Promise.all([
          readSessionFromDb(database),
          readVariablesFromDb(database),
          hostOwnsStates ? Promise.resolve(null) : readMocksFromDb(database),
        ])
        if (state.kind === 'closed') return base
        setState({ kind: 'active' })
        return overlay(base, session, variables, mocks)
      } catch (error) {
        console.error('Failed to read the work kept in this browser', error)
        if (state.kind !== 'closed') {
          goOff(
            'Your saved work could not be loaded',
            `It is left untouched in this browser; this session starts from the host’s design and keeps nothing. (${describe(error)})`,
          )
        }
        return base
      }
    },
    writeSession: (payload) => write(() => writeSessionToDb(payload, database)),
    // Pushed states are the host's: only Simulator values are the user's work.
    writeMocks: (mock) => (hostOwnsStates ? undefined : write(() => writeMocksToDb(mock, database))),
    writeVariables: (variables) => write(() => writeVariablesToDb(variables, database)),
    isActive: () => state.kind === 'active',
    notice: () => (state.kind === 'off' || state.kind === 'failing' ? state.notice : null),
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    async close() {
      await Promise.allSettled([...pending])
      state = { kind: 'closed' }
      listeners.clear()
      database.close()
    },
  }
}

function overlay(
  base: AppBootstrap,
  session: Awaited<ReturnType<typeof readSessionFromDb>>,
  variables: Awaited<ReturnType<typeof readVariablesFromDb>>,
  mocks: Awaited<ReturnType<typeof readMocksFromDb>>,
): AppBootstrap {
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
    // A single adopted target still decides the display config — unless the
    // user made a display choice of their own, which `useProjectState`
    // re-applies against the targets on offer (`resolveInitialDisplay`).
    canvas:
      base.hostDisplay && !session.displayChoice ? base.canvas : { ...base.canvas, ...session.canvas },
    ...(session.displayChoice ? { displayChoice: session.displayChoice } : {}),
    importSource: 'session',
  }
}
