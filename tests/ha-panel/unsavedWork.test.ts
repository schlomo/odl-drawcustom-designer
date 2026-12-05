import { describe, expect, it, vi } from 'vitest'
import { installUnsavedWorkWarning, type StatusSource } from '../../src/ha-panel/unsavedWork'

function fakeWindow() {
  const listeners = new Map<string, (event: BeforeUnloadEvent) => void>()
  return {
    listeners,
    addEventListener: (type: string, fn: (event: BeforeUnloadEvent) => void) => listeners.set(type, fn),
    removeEventListener: (type: string) => listeners.delete(type),
  }
}

const handleWith = (lastEditAt: number | null): StatusSource => ({ getStatus: () => ({ lastEditAt }) })

function unload(win: ReturnType<typeof fakeWindow>) {
  const event = { preventDefault: vi.fn(), returnValue: undefined as unknown }
  win.listeners.get('beforeunload')?.(event as unknown as BeforeUnloadEvent)
  return event
}

describe('installUnsavedWorkWarning', () => {
  it('warns only while the LIVE handle reports an edit, and the disposer removes it', () => {
    const win = fakeWindow()
    let handle: StatusSource | null = handleWith(null)
    const dispose = installUnsavedWorkWarning(win as unknown as Window, () => handle)
    expect(unload(win).preventDefault).not.toHaveBeenCalled()
    handle = handleWith(Date.now())
    const event = unload(win)
    expect(event.preventDefault).toHaveBeenCalled()
    expect(event.returnValue).toBe('')
    handle = null
    expect(unload(win).preventDefault).not.toHaveBeenCalled()
    dispose()
    expect(win.listeners.size).toBe(0)
  })
})
