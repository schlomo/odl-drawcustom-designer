import type { DrawElement, ServiceOptions } from '../core'
import { isTagColorMode } from '../core/display/palette'
import { db, ensureDbReady, type DesignerDatabase } from './db'
import {
  SESSION_ROW_ID,
  type PersistedEditHistory,
  type SessionCanvas,
  type SessionDisplayChoice,
  type SessionEditSnapshot,
  type SessionSnapshot,
} from './types'

/** Matches {@link EDIT_HISTORY_MAX} in `src/ui/lib/edit-history.ts`. */
const SESSION_EDIT_HISTORY_MAX = 50

const ROTATIONS = new Set<SessionCanvas['rotation']>([0, 90, 180, 270])
const PREVIEW_DITHER_MODES = new Set<SessionCanvas['previewDitherMode']>([0, 2])

function isDrawElement(value: unknown): value is DrawElement {
  return value != null && typeof value === 'object' && 'type' in value
}

function parseSessionColorMode(record: Record<string, unknown>): SessionCanvas['colorMode'] | null {
  if (isTagColorMode(record.colorMode)) {
    return record.colorMode
  }
  return null
}

function parseSessionCanvas(value: unknown): SessionCanvas | null {
  if (value == null || typeof value !== 'object') {
    return null
  }

  const record = value as Record<string, unknown>
  if (
    typeof record.width !== 'number' ||
    !Number.isFinite(record.width) ||
    record.width < 1 ||
    typeof record.height !== 'number' ||
    !Number.isFinite(record.height) ||
    record.height < 1 ||
    typeof record.rotation !== 'number' ||
    !ROTATIONS.has(record.rotation as SessionCanvas['rotation'])
  ) {
    return null
  }

  const colorMode = parseSessionColorMode(record)
  if (!colorMode) {
    return null
  }

  const previewDitherMode = PREVIEW_DITHER_MODES.has(
    record.previewDitherMode as SessionCanvas['previewDitherMode'],
  )
    ? (record.previewDitherMode as SessionCanvas['previewDitherMode'])
    : 0

  return {
    width: Math.round(record.width),
    height: Math.round(record.height),
    rotation: record.rotation as SessionCanvas['rotation'],
    colorMode,
    previewDitherMode,
  }
}

function parseSelectedIndices(value: unknown): number[] | null {
  if (!Array.isArray(value)) {
    return null
  }
  if (
    !value.every(
      (entry) => typeof entry === 'number' && Number.isInteger(entry) && entry >= 0,
    )
  ) {
    return null
  }
  return value
}

function parseEditSnapshot(value: unknown): SessionEditSnapshot | null {
  if (value == null || typeof value !== 'object') {
    return null
  }

  const record = value as Partial<SessionEditSnapshot>
  const canvas = parseSessionCanvas(record.canvas)
  if (!canvas) {
    return null
  }
  if (!Array.isArray(record.elements) || !record.elements.every(isDrawElement)) {
    return null
  }
  const selectedIndices = parseSelectedIndices(record.selectedIndices)
  if (!selectedIndices) {
    return null
  }

  return {
    elements: record.elements,
    canvas,
    service: record.service as ServiceOptions | undefined,
    selectedIndices,
  }
}

function trimEditHistoryStack(stack: SessionEditSnapshot[]): SessionEditSnapshot[] {
  if (stack.length <= SESSION_EDIT_HISTORY_MAX) {
    return stack
  }
  return stack.slice(stack.length - SESSION_EDIT_HISTORY_MAX)
}

export function parsePersistedEditHistory(value: unknown): PersistedEditHistory | null {
  if (value == null || typeof value !== 'object') {
    return null
  }

  const record = value as Partial<PersistedEditHistory>
  if (!Array.isArray(record.undoStack) || !Array.isArray(record.redoStack)) {
    return null
  }

  const undoStack: SessionEditSnapshot[] = []
  for (const entry of record.undoStack) {
    const parsed = parseEditSnapshot(entry)
    if (!parsed) {
      return null
    }
    undoStack.push(parsed)
  }

  const redoStack: SessionEditSnapshot[] = []
  for (const entry of record.redoStack) {
    const parsed = parseEditSnapshot(entry)
    if (!parsed) {
      return null
    }
    redoStack.push(parsed)
  }

  return {
    undoStack: trimEditHistoryStack(undoStack),
    redoStack: trimEditHistoryStack(redoStack),
  }
}

function parseDisplayChoice(value: unknown): SessionDisplayChoice | undefined {
  if (value == null || typeof value !== 'object') {
    return undefined
  }
  const record = value as Record<string, unknown>
  const { targetId, locked, rotation } = record
  if (typeof locked !== 'boolean') {
    return undefined
  }
  if (targetId === null) {
    return { targetId: null, locked: false }
  }
  if (typeof targetId !== 'string' || targetId === '') {
    return undefined
  }
  return ROTATIONS.has(rotation as SessionCanvas['rotation'])
    ? { targetId, locked, rotation: rotation as SessionCanvas['rotation'] }
    : { targetId, locked }
}

export function parseSessionSnapshot(value: unknown): SessionSnapshot | null {
  if (value == null || typeof value !== 'object') {
    return null
  }

  const record = value as Partial<SessionSnapshot>
  if (typeof record.name !== 'string' || record.name.length === 0) {
    return null
  }

  const canvas = parseSessionCanvas(record.canvas)
  if (!canvas) {
    return null
  }

  if (!Array.isArray(record.elements) || !record.elements.every(isDrawElement)) {
    return null
  }

  const updatedAt =
    typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt)
      ? record.updatedAt
      : Date.now()

  const editHistory =
    record.editHistory == null ? undefined : parsePersistedEditHistory(record.editHistory) ?? undefined

  const displayChoice = parseDisplayChoice(record.displayChoice)

  return {
    id: SESSION_ROW_ID,
    name: record.name,
    canvas,
    service: record.service as ServiceOptions | undefined,
    elements: record.elements,
    editHistory,
    ...(displayChoice ? { displayChoice } : {}),
    updatedAt,
  }
}

export async function readSessionFromDb(database: DesignerDatabase = db): Promise<SessionSnapshot | null> {
  await ensureDbReady(database)
  const row = await database.session.get(SESSION_ROW_ID)
  if (!row) {
    return null
  }
  return parseSessionSnapshot(row)
}

export interface SessionWritePayload {
  name: string
  canvas: SessionCanvas
  service?: ServiceOptions
  elements: DrawElement[]
  editHistory?: PersistedEditHistory
  displayChoice?: SessionDisplayChoice
}

export async function writeSessionToDb(
  payload: SessionWritePayload,
  database: DesignerDatabase = db,
): Promise<void> {
  await ensureDbReady(database)
  const snapshot: SessionSnapshot = {
    id: SESSION_ROW_ID,
    ...payload,
    updatedAt: Date.now(),
  }
  await database.session.put(snapshot)
}
