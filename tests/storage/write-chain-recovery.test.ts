import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  db,
  readMocksFromDb,
  readVariablesFromDb,
  writeMocksToDb,
  writeVariablesToDb,
} from '../../src/storage'
import { DesignerDatabase } from '../../src/storage/db'

/**
 * Mock and variable writes are serialized through one module-level chain per
 * table kind, shared by every database (the standalone one and each keyed
 * mount store). One failed write must reject to its own caller only: the
 * next write — on any database — still runs and is stored.
 */
afterEach(() => {
  vi.restoreAllMocks()
})

function failNextTransaction(database: DesignerDatabase) {
  const transaction = database.transaction.bind(database)
  vi.spyOn(database, 'transaction')
    .mockImplementationOnce((() => Promise.reject(new Error('QuotaExceededError'))) as never)
    .mockImplementation(transaction as never)
}

describe('a failed storage write', () => {
  it('rejects to its caller, and the next mock write still runs and is stored', async () => {
    failNextTransaction(db)
    await expect(writeMocksToDb({ states: { 'sensor.a': '1' }, attributes: {} })).rejects.toThrow(
      'QuotaExceededError',
    )
    await writeMocksToDb({ states: { 'sensor.b': '2' }, attributes: {} })
    expect(await readMocksFromDb()).toEqual({ states: { 'sensor.b': '2' }, attributes: {} })
  })

  it('rejects to its caller, and the next variable write still runs and is stored', async () => {
    failNextTransaction(db)
    await expect(writeVariablesToDb({ a: '1' })).rejects.toThrow('QuotaExceededError')
    await writeVariablesToDb({ b: '2' })
    expect(await readVariablesFromDb()).toEqual({ b: '2' })
  })

  it('does not poison another database’s writes', async () => {
    const other = new DesignerDatabase('write-chain-recovery-other', { wipeOnOpenFailure: false })
    failNextTransaction(other)
    await expect(writeVariablesToDb({ a: '1' }, other)).rejects.toThrow('QuotaExceededError')
    await writeVariablesToDb({ c: '3' })
    expect(await readVariablesFromDb()).toEqual({ c: '3' })
    other.close()
  })
})
