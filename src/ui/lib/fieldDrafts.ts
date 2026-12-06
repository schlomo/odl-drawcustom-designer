import { createContext } from 'react'
import { flushSync } from 'react-dom'

/**
 * Text a property field holds but has not committed to the design yet (a
 * template being typed is kept in the field until blur). The shell counts
 * such a draft as unsaved work (`DesignerStatus.lastEditAt`/`persisted`).
 * Each field reports with its own token: `dirty` once the user has typed
 * into the draft, `clean` once it is committed or unmounted, `discarded`
 * when the user abandons it (which takes back its `lastEditAt` stamp).
 */
export type FieldDraftState = 'dirty' | 'clean' | 'discarded'
export type FieldDraftReporter = (token: object, state: FieldDraftState) => void

export const FieldDraftContext = createContext<FieldDraftReporter | null>(null)

/**
 * Marks fields that commit on blur (the property panel, variable renames):
 * the only drafts `commitFocusedField` commits.
 */
export const DRAFT_FIELDS_ATTRIBUTE = 'data-draft-fields'

/**
 * Commit the draft a focused draft field inside `root` holds, the way
 * leaving it does: blurring runs the field's own commit. Used only when the
 * field is going away for good — the mount being destroyed. Any other focus
 * (the YAML editor, the host page's own fields) is never touched.
 */
export function commitFocusedField(root: Element | null): void {
  if (!root) return
  const scope = root.getRootNode() as Document | ShadowRoot
  const active = scope.activeElement
  if (
    active instanceof HTMLElement &&
    root.contains(active) &&
    active.closest(`[${DRAFT_FIELDS_ATTRIBUTE}]`) != null
  ) {
    // Synchronously, effects included: the caller writes the work away next.
    flushSync(() => active.blur())
  }
}
