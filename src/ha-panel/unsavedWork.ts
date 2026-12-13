/**
 * `beforeunload` warning while the designer holds edits that are NOT yet
 * committed to its browser store: `lastEditAt` is set and
 * `getStatus().persisted` is false — a write still debounced or in flight, no
 * IndexedDB, a store it could not read, or failing writes. Once the last edit
 * is committed, a reload or tab close loses nothing.
 */
export interface StatusSource {
  getStatus(): { lastEditAt: number | null; persisted: boolean }
}

export function hasUnsavedWork(handle: StatusSource | null | undefined): boolean {
  if (!handle) return false
  const status = handle.getStatus()
  return status.lastEditAt != null && !status.persisted
}

export function installUnsavedWorkWarning(
  win: Pick<Window, 'addEventListener' | 'removeEventListener'>,
  getHandle: () => StatusSource | null | undefined,
): () => void {
  const handler = (event: BeforeUnloadEvent): void => {
    if (!hasUnsavedWork(getHandle())) return
    event.preventDefault()
    event.returnValue = ''
  }
  win.addEventListener('beforeunload', handler)
  return () => win.removeEventListener('beforeunload', handler)
}
