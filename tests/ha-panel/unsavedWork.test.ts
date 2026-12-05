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

const handleWith = (lastEditAt: number | null, persisting: boolean): StatusSource => ({
  getStatus: () => ({ lastEditAt, persisting }),
})

function warned(win: ReturnType<typeof fakeWindow>): boolean {
  const event = { preventDefault: vi.fn(), returnValue: undefined as unknown }
  win.listeners.get('beforeunload')?.(event as unknown as BeforeUnloadEvent)
  return event.preventDefault.mock.calls.length > 0 && event.returnValue === ''
}

describe('installUnsavedWorkWarning', () => {
  it('warns only for edits the browser store is not keeping, on the live handle', () => {
    const win = fakeWindow()
    let handle: StatusSource | null = handleWith(null, false)
    const dispose = installUnsavedWorkWarning(win as unknown as Window, () => handle)
    expect(warned(win)).toBe(false)
    handle = handleWith(Date.now(), true)
    expect(warned(win)).toBe(false)
    handle = handleWith(Date.now(), false)
    expect(warned(win)).toBe(true)
    handle = null
    expect(warned(win)).toBe(false)
    dispose()
    expect(win.listeners.size).toBe(0)
  })
})
