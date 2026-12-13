import Dexie, { type Table } from 'dexie'
import { INDEXEDDB_NAME } from '../core'
import type { SessionSnapshot, StoredAsset, StoredMock, StoredVariable } from './types'

function isRecoverableOpenError(error: unknown): boolean {
  if (!(error instanceof Dexie.DexieError)) {
    return false
  }
  const name = error.name
  return name === 'UpgradeError' || name === 'DatabaseClosedError' || name === 'VersionError'
}

export class DesignerDatabase extends Dexie {
  assets!: Table<StoredAsset, string>
  mocks!: Table<StoredMock, string>
  variables!: Table<StoredVariable, string>
  session!: Table<SessionSnapshot, string>

  /**
   * Whether an unrecoverable open error may wipe and reopen this database
   * (ADR-003 no-migration policy). `false` for a host's keyed mount store
   * (`MountOptions.persistence`): it may hold work a newer designer wrote,
   * and an older bundle must surface the failure, never delete that work.
   */
  readonly wipeOnOpenFailure: boolean

  constructor(name: string = INDEXEDDB_NAME, { wipeOnOpenFailure = true }: { wipeOnOpenFailure?: boolean } = {}) {
    super(name)
    this.wipeOnOpenFailure = wipeOnOpenFailure
    this.version(1).stores({
      assets: 'key',
      mocks: '[projectId+entityId], projectId',
      projects: 'id, updatedAt',
    })
    // Dexie cannot change a store primary key in-place — drop prior stores first.
    this.version(2).stores({
      assets: 'key',
      mocks: null,
      projects: null,
    })
    this.version(3).stores({
      assets: 'key',
      mocks: 'entityId',
      session: 'id',
    })
    // v4 adds a non-indexed `attributes` map to each mock row (issue #4).
    // The primary key is unchanged, so this is a non-destructive upgrade:
    // existing `{ entityId, value }` rows are preserved; `attributes` defaults
    // to an empty object for legacy rows.
    this.version(4)
      .stores({
        assets: 'key',
        mocks: 'entityId',
        session: 'id',
      })
      .upgrade(async (tx) => {
        await tx
          .table('mocks')
          .toCollection()
          .modify((row: StoredMock) => {
            if (row.attributes === undefined) {
              row.attributes = {}
            }
          })
      })
    // v5 adds the `variables` store additively (user-defined template variables,
    // PR #8). Existing assets/mocks (incl. v4 attributes)/session rows are
    // preserved — Dexie only re-keys stores it is told to change.
    this.version(5).stores({
      assets: 'key',
      mocks: 'entityId',
      variables: 'name',
      session: 'id',
    })
  }
}

export const db = new DesignerDatabase()

const readyByName = new Map<string, Promise<void>>()

/** Opens IndexedDB; on unrecoverable upgrade errors, wipes and reopens (ADR-003 no-migration policy). */
export async function ensureDbReady(database: DesignerDatabase = db): Promise<void> {
  const existing = readyByName.get(database.name)
  if (existing) {
    return existing
  }

  const opening = openWithRecovery(database)
  readyByName.set(database.name, opening)
  try {
    await opening
  } catch (error) {
    readyByName.delete(database.name)
    throw error
  }
}

async function openWithRecovery(database: DesignerDatabase): Promise<void> {
  try {
    await database.open()
  } catch (error) {
    if (!isRecoverableOpenError(error) || !database.wipeOnOpenFailure) {
      throw error
    }
    readyByName.delete(database.name)
    await database.delete()
    await database.open()
    readyByName.set(database.name, Promise.resolve())
  }
}

/** Clears all stores — for tests and dev resets. */
export async function clearAllStores(): Promise<void> {
  await ensureDbReady()
  await db.assets.clear()
  await db.mocks.clear()
  await db.variables.clear()
  await db.session.clear()
}

/** @internal Test-only — reset cached open promises. */
export function resetDbReadyForTests(name?: string): void {
  if (name) {
    readyByName.delete(name)
    return
  }
  readyByName.clear()
}
