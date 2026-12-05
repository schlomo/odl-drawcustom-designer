import { createContext } from 'react'
import { flushSync } from 'react-dom'

/**
 * Text a property field holds but has not committed to the design yet (a
 * template being typed is kept in the field until blur). The shell counts
 * such a draft as unsaved work (`DesignerStatus.lastEditAt`/`persisted`).
 * Each field reports with its own token: `true` while its draft differs from
 * the stored value, `false` once it is committed, cancelled or unmounted.
 */
export type FieldDraftReporter = (token: object, dirty: boolean) => void

export const FieldDraftContext = createContext<FieldDraftReporter | null>(null)

/**
 * Commit whatever the focused field inside `root` holds, the way leaving it
 * does: blurring runs the field's own commit. Used before the work is
 * written away for good — the page being hidden, the mount being destroyed.
 * Never touches focus outside `root` (the host page's own fields).
 */
export function commitFocusedField(root: Element | null): void {
  if (!root) return
  const scope = root.getRootNode() as Document | ShadowRoot
  const active = scope.activeElement
  if (active instanceof HTMLElement && active !== root && root.contains(active)) {
    // Synchronously, effects included: the caller writes the work away next.
    flushSync(() => active.blur())
  }
}
