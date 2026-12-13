import { db, ensureDbReady, type DesignerDatabase } from './db'
import type { StoredVariable } from './types'

/** User-defined template variables: name → string value (may be a template). */
export type StoredVariables = Record<string, string>

/** Serializes variable writes — overlapping clear+bulkPut races otherwise. */
let variableWriteChain: Promise<void> = Promise.resolve()

export async function readVariablesFromDb(database: DesignerDatabase = db): Promise<StoredVariables | null> {
  await ensureDbReady(database)
  const rows = await database.variables.toArray()
  if (rows.length === 0) {
    return null
  }

  const variables: StoredVariables = {}
  for (const row of rows) {
    if (typeof row.value === 'string') {
      variables[row.name] = row.value
    }
  }
  return variables
}

export async function writeVariablesToDb(
  variables: StoredVariables,
  database: DesignerDatabase = db,
): Promise<void> {
  await ensureDbReady(database)
  const rows: StoredVariable[] = Object.entries(variables)
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
    .map(([name, value]) => ({ name, value }))

  const written = variableWriteChain.then(() =>
    database.transaction('rw', database.variables, async () => {
      await database.variables.clear()
      if (rows.length > 0) {
        await database.variables.bulkPut(rows)
      }
    }),
  )
  // The failure is this caller's; the next write must still run.
  variableWriteChain = written.catch(() => {})
  return written
}

/** Test helper — wait until queued variable writes finish. */
export async function flushVariableWrites(): Promise<void> {
  await variableWriteChain
}
