/**
 * Keep Home Assistant's global single-key shortcuts (e/c/d/m/a quick bar,
 * registered on `window` in the bubble phase) from firing while the user
 * works in the designer. HA's "is the user typing" gate only knows
 * INPUT/TEXTAREA and its own editor tags, not CodeMirror's contenteditable,
 * so typing `e` in the YAML editor opened the quick bar and stole focus.
 *
 * Selective, never blanket: stop propagation (never preventDefault) when the
 * real target is editable (mirrors the designer's own editable-target guard)
 * or the key is an unmodified letter/digit (the designer binds none).
 * Everything else — Delete, Escape, arrows, ctrl/meta combos — still reaches
 * the designer's own window-level shortcuts. Residual: `?` from the canvas
 * still reaches HA's shortcut dialog.
 */
interface ClosestTarget {
  closest?: (selector: string) => unknown
  tagName?: string
  isContentEditable?: boolean
}

function isEditableTarget(event: Event): boolean {
  const path = typeof event.composedPath === 'function' ? event.composedPath() : []
  const target = (path[0] ?? event.target) as ClosestTarget | null
  if (!target || typeof target.closest !== 'function') return false
  return Boolean(
    target.closest('.cm-editor') ||
      target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.tagName === 'SELECT' ||
      target.isContentEditable,
  )
}

function isUnmodifiedAlphanumeric(event: KeyboardEvent): boolean {
  if (event.ctrlKey || event.metaKey || event.altKey) return false
  return typeof event.key === 'string' && event.key.length === 1 && /[a-zA-Z0-9]/.test(event.key)
}

const KEY_EVENTS = ['keydown', 'keyup', 'keypress'] as const

/** Install on the panel element (the shadow host); returns the disposer. */
export function containKeyEvents(host: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>): () => void {
  const stop = (event: Event) => {
    if (isEditableTarget(event) || isUnmodifiedAlphanumeric(event as KeyboardEvent)) event.stopPropagation()
  }
  for (const type of KEY_EVENTS) host.addEventListener(type, stop)
  return () => {
    for (const type of KEY_EVENTS) host.removeEventListener(type, stop)
  }
}
