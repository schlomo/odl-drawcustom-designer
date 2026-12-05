/**
 * `beforeunload` warning while the designer holds edits (`getStatus().lastEditAt`).
 * Covers tab close, reload and browser navigation. It CANNOT cover Home
 * Assistant's in-app sidebar navigation: that is an SPA route swap with no
 * cancelable hook — verify with a reload, not a sidebar click.
 */
export interface StatusSource {
  getStatus(): { lastEditAt: number | null }
}

export function hasUnsavedWork(handle: StatusSource | null | undefined): boolean {
  return handle?.getStatus().lastEditAt != null
}

/** `getHandle` is a thunk: the handle is replaced across a remount. */
export function makeBeforeUnloadHandler(getHandle: () => StatusSource | null | undefined) {
  return (event: BeforeUnloadEvent): void => {
    if (!hasUnsavedWork(getHandle())) return
    event.preventDefault()
    event.returnValue = ''
  }
}

export function installUnsavedWorkWarning(
  win: Pick<Window, 'addEventListener' | 'removeEventListener'>,
  getHandle: () => StatusSource | null | undefined,
): () => void {
  const handler = makeBeforeUnloadHandler(getHandle)
  win.addEventListener('beforeunload', handler)
  return () => win.removeEventListener('beforeunload', handler)
}
