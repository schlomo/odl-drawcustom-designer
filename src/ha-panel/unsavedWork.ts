/**
 * `beforeunload` warning while the designer holds edits that are NOT being
 * kept: `lastEditAt` is set and the mount's browser store is not active
 * (`getStatus().persisting`) — no IndexedDB, a store it could not read, or
 * failing writes. With the store active, a reload or tab close loses nothing.
 */
export interface StatusSource {
  getStatus(): { lastEditAt: number | null; persisting: boolean }
}

export function hasUnsavedWork(handle: StatusSource | null | undefined): boolean {
  if (!handle) return false
  const status = handle.getStatus()
  return status.lastEditAt != null && !status.persisting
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
