import type { DrawElement, ServiceOptions } from '../core'
import type { TagColorMode } from '../core/display/palette'

/** IndexedDB row: exact YAML path → blob + mime (ADR-002, ADR-003). */
export interface StoredAsset {
  key: string
  blob: Blob
  mime: string
  updatedAt: number
}

/** Global HA mock state row — one map per browser (ADR-003). */
export interface StoredMock {
  entityId: string
  value: string | number | boolean
  /**
   * Per-entity attribute map backing `state_attr` / `is_state_attr` / dotted
   * access (issue #4). Values are TYPED JSON (boolean/number/null/array/object/
   * string) and round-trip via IndexedDB structured clone — no stringification,
   * so no schema/version change is needed for typed attribute values.
   */
  attributes?: Record<string, unknown>
}

/**
 * Global user-defined template variable row — one map per browser (ADR-003).
 * The designer's analog of HA script-level `variables:`; injected into every
 * field's template evaluation (ADR-004).
 */
export interface StoredVariable {
  name: string
  value: string
}

export interface SessionCanvas {
  width: number
  height: number
  rotation: 0 | 90 | 180 | 270
  colorMode: TagColorMode
  previewDitherMode: 0 | 2
}

/** One undo/redo history entry — mirrors the in-memory edit snapshot. */
export interface SessionEditSnapshot {
  elements: DrawElement[]
  canvas: SessionCanvas
  service?: ServiceOptions
  selectedIndices: number[]
}

/** Persisted undo/redo stacks (max 50 entries each at save time). */
export interface PersistedEditHistory {
  undoStack: SessionEditSnapshot[]
  redoStack: SessionEditSnapshot[]
}

/**
 * The display the user chose in an embedded designer (ADR-018): a host target
 * id, or `null` for the virtual display, and whether the display config is
 * locked onto it. `rotation` is present only when the user turned that target
 * since picking it — the target's own declared rotation is never kept, so a
 * restore follows what the host declares then. Kept only by a host-opted
 * store (`MountOptions.persistence`), and only once the user has made a
 * choice.
 */
export interface SessionDisplayChoice {
  targetId: string | null
  locked: boolean
  rotation?: SessionCanvas['rotation']
}

/** Single last-edited design row in IndexedDB (ADR-003). */
export interface SessionSnapshot {
  id: typeof SESSION_ROW_ID
  name: string
  canvas: SessionCanvas
  service?: ServiceOptions
  elements: DrawElement[]
  editHistory?: PersistedEditHistory
  displayChoice?: SessionDisplayChoice
  updatedAt: number
}

export const SESSION_ROW_ID = 'current' as const
