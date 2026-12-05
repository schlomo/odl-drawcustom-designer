/** @vitest-environment jsdom */
import { act } from 'react'
import { fireEvent, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '../../src/embed'
import type { MountHandle } from '../../src/embed'
import { DesignerDatabase, readSessionFromDb, readVariablesFromDb } from '../../src/storage'
import { persistenceDatabaseName } from '../../src/embed/embeddedHost'

// Full-designer mounts under parallel load exceed vitest's 5s default on
// 2-core CI runners — the documented gotcha, not a slow test.
vi.setConfig({ testTimeout: 30_000 })

/**
 * `MountOptions.persistence` (HA companion, ADR-019): a host that unmounts
 * the designer on navigation opts into the designer keeping the work in the
 * browser, in a store of the mount's own, never the standalone designer's.
 */

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true

class ResizeObserverMock {
  observe() {}
  disconnect() {}
  unobserve() {}
}

function stubMatchMedia() {
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  )
}

// jsdom has no layout engine; CodeMirror's measure pass needs these stubbed
// (same stub as tests/ui/components/yaml-panel-blocked-sync.test.tsx).
const emptyClientRects = (): DOMRectList =>
  ({ length: 0, item: () => null, [Symbol.iterator]: () => [][Symbol.iterator]() }) as unknown as DOMRectList

const FIRST = ['- type: text', '  value: First', '  x: 10', '  y: 10', ''].join('\n')
const EDITED = ['- type: text', '  value: Edited', '  x: 12', '  y: 12', ''].join('\n')

let container: HTMLElement
const handles: MountHandle[] = []
let keySerial = 0

function freshKey(): string {
  keySerial += 1
  return `test-${Date.now()}-${keySerial}`
}

function mountDesigner(options: Parameters<typeof mount>[1] = {}): MountHandle {
  let handle!: MountHandle
  act(() => {
    handle = mount(container, options)
  })
  handles.push(handle)
  return handle
}

function destroy(handle: MountHandle): void {
  act(() => handle.destroy())
  handles.splice(handles.indexOf(handle), 1)
}

async function rendered(): Promise<void> {
  await waitFor(() => {
    expect(container.shadowRoot?.querySelector('[data-testid="element-list-row"]')).not.toBeNull()
  })
}

function shadowButton(label: string): HTMLButtonElement {
  const button = Array.from(container.shadowRoot!.querySelectorAll('button')).find(
    (candidate) => candidate.textContent?.trim() === label,
  )
  if (!button) throw new Error(`button "${label}" not found`)
  return button
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', ResizeObserverMock)
  stubMatchMedia()
  if (!Range.prototype.getClientRects) {
    Range.prototype.getClientRects = emptyClientRects
  }
  if (!Range.prototype.getBoundingClientRect) {
    Range.prototype.getBoundingClientRect = () =>
      ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => '' }) as DOMRect
  }
  document.body.innerHTML = ''
  container = document.createElement('div')
  document.body.appendChild(container)
  handles.length = 0
  return () => {
    for (const handle of handles.splice(0)) {
      try {
        act(() => handle.destroy())
      } catch {
        // already destroyed by the test
      }
    }
  }
})

describe('MountOptions.persistence', () => {
  it('keeps the design across destroy and a new mount with the same key', async () => {
    const key = freshKey()
    const first = mountDesigner({ payload: FIRST, persistence: { key } })
    await rendered()
    act(() => first.setPayload(EDITED))
    // Destroyed right after the edit, inside the write debounce: a host
    // unmounting on navigation must not lose the newest work.
    destroy(first)

    const second = mountDesigner({ payload: FIRST, persistence: { key } })
    await waitFor(() => expect(second.getPayload()).toContain('Edited'))
  })

  it('never shares a store between keys or with the standalone designer', async () => {
    const key = freshKey()
    const first = mountDesigner({ payload: FIRST, persistence: { key } })
    await rendered()
    act(() => first.setPayload(EDITED))
    destroy(first)

    const other = mountDesigner({ payload: FIRST, persistence: { key: freshKey() } })
    await rendered()
    expect(other.getPayload()).toContain('First')
    expect(await readSessionFromDb()).toBeNull()
    expect(persistenceDatabaseName(key)).not.toBe(new DesignerDatabase().name)
  })

  it('keeps nothing without the option', async () => {
    const first = mountDesigner({ payload: FIRST })
    await rendered()
    act(() => first.setPayload(EDITED))
    destroy(first)
    const second = mountDesigner({ payload: FIRST })
    await rendered()
    expect(second.getPayload()).toContain('First')
    expect(await readSessionFromDb()).toBeNull()
  })

  it('keeps the shared variables', async () => {
    const key = freshKey()
    const demo = { payload: EDITED, variables: { greeting: 'hello' } }
    const first = mountDesigner({ payload: FIRST, demo, persistence: { key } })
    await rendered()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    await act(async () => {
      fireEvent.click(shadowButton('Load Demo'))
    })
    await waitFor(() => expect(first.getPayload()).toContain('Edited'))
    destroy(first)
    const database = new DesignerDatabase(persistenceDatabaseName(key))
    await waitFor(async () => expect(await readVariablesFromDb(database)).toEqual({ greeting: 'hello' }))
  })

  it('rejects a malformed key at mount', () => {
    expect(() => mount(container, { persistence: { key: '../x' } })).toThrow(/persistence/)
    expect(() => mount(container, { persistence: { key: '' } })).toThrow(/persistence/)
  })
})
