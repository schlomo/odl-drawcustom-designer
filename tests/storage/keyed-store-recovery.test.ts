import 'fake-indexeddb/auto'
import Dexie from 'dexie'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DesignerDatabase, ensureDbReady, resetDbReadyForTests } from '../../src/storage'
import { INDEXEDDB_NAME } from '../../src/core'

/**
 * Wipe-and-reopen recovery (ADR-003) is the standalone store's policy only. A
 * host's keyed mount store may hold work a newer designer wrote: an open
 * failure there must surface, never delete the database.
 */
afterEach(() => {
  vi.restoreAllMocks()
  resetDbReadyForTests()
})

function failingOpen(database: DesignerDatabase) {
  const open = database.open.bind(database)
  let first = true
  vi.spyOn(database, 'open').mockImplementation(() => {
    if (first) {
      first = false
      return Promise.reject(new Dexie.UpgradeError('written by a newer designer')) as never
    }
    return open()
  })
  return vi.spyOn(database, 'delete')
}

describe('ensureDbReady recovery', () => {
  it('never deletes a store that opted out of wiping (a keyed mount store)', async () => {
    const database = new DesignerDatabase(`${INDEXEDDB_NAME}-mount-recovery-test`, { wipeOnOpenFailure: false })
    const deleted = failingOpen(database)
    await expect(ensureDbReady(database)).rejects.toThrow(/newer designer/)
    expect(deleted).not.toHaveBeenCalled()
  })

  it('still wipes and reopens the standalone store', async () => {
    resetDbReadyForTests(INDEXEDDB_NAME) // the shared setup opened it already
    const database = new DesignerDatabase()
    const deleted = failingOpen(database)
    await ensureDbReady(database)
    expect(deleted).toHaveBeenCalledTimes(1)
    database.close()
  })
})
