/** @vitest-environment jsdom */
import { act } from 'react'
import { fireEvent, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '../../src/embed'
import type { MountHandle } from '../../src/embed'
import Dexie from 'dexie'
import { EditorView } from '@codemirror/view'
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

function noticeText(): string {
  return Array.from(container.shadowRoot?.querySelectorAll('[role="status"]') ?? [])
    .map((node) => node.textContent ?? '')
    .join('\n')
}

/** Dexie's shared table prototype (each database subclasses it): every read and write goes through it. */
function baseTablePrototype(): object {
  let prototype: object | null = Object.getPrototypeOf(new DesignerDatabase('prototype-probe').session) as object
  while (prototype && !Object.prototype.hasOwnProperty.call(prototype, 'put')) {
    prototype = Object.getPrototypeOf(prototype) as object | null
  }
  if (!prototype) throw new Error('Dexie table prototype not found')
  return prototype
}

const tablePrototype = baseTablePrototype() as {
  get: (...args: unknown[]) => Promise<unknown>
  put: (...args: unknown[]) => Promise<unknown>
}

async function keepDesign(key: string, payload: string): Promise<void> {
  const handle = mountDesigner({ payload: FIRST, persistence: { key } })
  await rendered()
  act(() => handle.setPayload(payload))
  destroy(handle)
  await waitFor(async () =>
    expect(JSON.stringify((await readSessionFromDb(new DesignerDatabase(persistenceDatabaseName(key))))?.elements)).toContain(
      'Edited',
    ),
  )
}

/** Every IndexedDB connection the designer opened during a test. */
function trackConnections(): DesignerDatabase[] {
  const opened: DesignerDatabase[] = []
  const open = DesignerDatabase.prototype.open
  vi.spyOn(DesignerDatabase.prototype, 'open').mockImplementation(function (this: DesignerDatabase) {
    opened.push(this)
    return open.call(this)
  })
  return opened
}

describe('MountOptions.persistence: when an edit counts as kept', () => {
  it('counts an edit as kept only once its write has committed', async () => {
    const key = freshKey()
    const handle = mountDesigner({ payload: FIRST, persistence: { key } })
    await rendered()
    await waitFor(() => expect(handle.getStatus().persisted).toBe(true))
    act(() => handle.setPayload(EDITED))
    // Still inside the write debounce: a page unload now would lose it.
    expect(handle.getStatus().persisted).toBe(false)
    await waitFor(() => expect(handle.getStatus().persisted).toBe(true))
    const kept = await readSessionFromDb(new DesignerDatabase(persistenceDatabaseName(key)))
    expect(JSON.stringify(kept?.elements)).toContain('Edited')
  })

  it('writes a pending edit at once when the page is hidden', async () => {
    const handle = mountDesigner({ payload: FIRST, persistence: { key: freshKey() } })
    await rendered()
    await waitFor(() => expect(handle.getStatus().persisted).toBe(true))
    const put = vi.spyOn(tablePrototype, 'put')
    act(() => handle.setPayload(EDITED))
    put.mockClear()
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    try {
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'))
      })
      // Far inside the 250ms debounce: only the hidden-page flush can have written.
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(put).toHaveBeenCalled()
    } finally {
      visibility.mockRestore()
      put.mockRestore()
    }
  })

  it('lets a setPayload() pushed while the kept work is loading win over it', async () => {
    const key = freshKey()
    await keepDesign(key, EDITED)
    const pushed = FIRST.replace('First', 'Pushed')
    const handle = mountDesigner({ payload: FIRST, persistence: { key } })
    act(() => handle.setPayload(pushed))
    await rendered()
    await waitFor(() => expect(handle.getStatus().persisted).toBe(true))
    expect(handle.getPayload()).toContain('Pushed')
    expect(handle.getPayload()).not.toContain('Edited')
    destroy(handle)
    const again = mountDesigner({ payload: FIRST, persistence: { key } })
    await waitFor(() => expect(again.getPayload()).toContain('Pushed'))
  })
})

describe('MountOptions.persistence: a property-field edit in progress', () => {
  function valueField(): HTMLTextAreaElement | HTMLInputElement {
    const row = container.shadowRoot!.querySelector<HTMLElement>('[data-testid="element-list-row"]')!
    act(() => {
      fireEvent.click(row)
    })
    const field = Array.from(container.shadowRoot!.querySelectorAll('label')).find(
      (label) => label.textContent?.trim().startsWith('value'),
    )?.querySelector('textarea, input') as HTMLTextAreaElement | HTMLInputElement | null
    if (!field) throw new Error('value field not found')
    return field
  }

  it('counts a keystroke still in the focused field as unsaved work', async () => {
    const handle = mountDesigner({ payload: FIRST, persistence: { key: freshKey() } })
    await rendered()
    await waitFor(() => expect(handle.getStatus().persisted).toBe(true))
    const field = valueField()
    act(() => {
      field.focus()
      fireEvent.focus(field)
    })
    act(() => {
      fireEvent.change(field, { target: { value: 'Typed' } })
    })
    // The field still has focus: a reload right now must be guarded.
    const status = handle.getStatus()
    expect(status.lastEditAt).not.toBeNull()
    expect(status.persisted).toBe(false)
  })

  it('stores the focused field\'s edit at once when the page is hidden', async () => {
    const key = freshKey()
    const handle = mountDesigner({ payload: FIRST, persistence: { key } })
    await rendered()
    await waitFor(() => expect(handle.getStatus().persisted).toBe(true))
    const field = valueField()
    act(() => {
      field.focus()
      fireEvent.focus(field)
    })
    act(() => {
      fireEvent.change(field, { target: { value: 'Typed' } })
    })
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    try {
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'))
      })
      // Far inside the 250ms write debounce: only the hidden-page flush can have stored it.
      await new Promise((resolve) => setTimeout(resolve, 60))
      const kept = await readSessionFromDb(new DesignerDatabase(persistenceDatabaseName(key)))
      expect(JSON.stringify(kept?.elements)).toContain('Typed')
    } finally {
      visibility.mockRestore()
    }
  })

  /** A template being typed into a number field lives only in the field until it is committed. */
  function typeTemplateDraft(template: string): HTMLTextAreaElement {
    const row = container.shadowRoot!.querySelector<HTMLElement>('[data-testid="element-list-row"]')!
    act(() => {
      fireEvent.click(row)
    })
    const x = container.shadowRoot!.querySelector<HTMLInputElement>('[data-testid="property-input-x"]')!
    act(() => {
      x.focus()
      fireEvent.focus(x)
      fireEvent.keyDown(x, { key: '{' })
    })
    const area = x.ownerDocument.defaultView!.HTMLTextAreaElement
    const draft = Array.from(container.shadowRoot!.querySelectorAll('textarea')).find(
      (candidate) => candidate instanceof area && candidate.placeholder.includes('| float'),
    ) as HTMLTextAreaElement
    act(() => {
      draft.focus()
      fireEvent.focus(draft)
    })
    act(() => {
      fireEvent.change(draft, { target: { value: template } })
    })
    return draft
  }

  function hidePage(): void {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    try {
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'))
      })
    } finally {
      visibility.mockRestore()
    }
  }

  it('counts a template draft still in its field as unsaved work, and leaves it alone when the page is hidden', async () => {
    const key = freshKey()
    const handle = mountDesigner({ payload: FIRST, persistence: { key } })
    await rendered()
    await waitFor(() => expect(handle.getStatus().persisted).toBe(true))
    const draft = typeTemplateDraft('{{ 7 }}')
    draft.setSelectionRange(3, 4)
    expect(handle.getStatus().persisted).toBe(false)
    expect(handle.getStatus().lastEditAt).not.toBeNull()

    hidePage()
    await new Promise((resolve) => setTimeout(resolve, 60))

    // Tabbing away is not leaving: focus, caret and draft stay as they were,
    // and the draft still counts as unsaved (the unload guard covers a close).
    expect(container.shadowRoot!.activeElement).toBe(draft)
    expect([draft.selectionStart, draft.selectionEnd]).toEqual([3, 4])
    expect(draft.value).toBe('{{ 7 }}')
    expect(handle.getStatus().persisted).toBe(false)
    const kept = await readSessionFromDb(new DesignerDatabase(persistenceDatabaseName(key)))
    expect(JSON.stringify(kept?.elements ?? [])).not.toContain('{{ 7 }}')
  })

  function focusYamlEditor(): HTMLElement {
    const editor = container.shadowRoot!.querySelector<HTMLElement>('.cm-content')
    if (!editor) throw new Error('YAML editor not found')
    act(() => {
      editor.focus()
    })
    expect(container.shadowRoot!.activeElement).toBe(editor)
    return editor
  }

  it('leaves the YAML editor focused when the page is hidden', async () => {
    const handle = mountDesigner({ payload: FIRST, persistence: { key: freshKey() } })
    await rendered()
    await waitFor(() => expect(handle.getStatus().persisted).toBe(true))
    const editor = focusYamlEditor()
    const blurred = vi.fn()
    editor.addEventListener('blur', blurred)
    hidePage()
    expect(blurred).not.toHaveBeenCalled()
    expect(container.shadowRoot!.activeElement).toBe(editor)
  })

  it('never blurs the YAML editor when the mount is destroyed', async () => {
    const handle = mountDesigner({ payload: FIRST, persistence: { key: freshKey() } })
    await rendered()
    const editor = focusYamlEditor()
    const blurred = vi.fn()
    editor.addEventListener('blur', blurred)
    destroy(handle)
    expect(blurred).not.toHaveBeenCalled()
  })

  it('does not count opening the template editor without typing as an edit', async () => {
    const handle = mountDesigner({ payload: FIRST, persistence: { key: freshKey() } })
    await rendered()
    await waitFor(() => expect(handle.getStatus().persisted).toBe(true))
    const row = container.shadowRoot!.querySelector<HTMLElement>('[data-testid="element-list-row"]')!
    act(() => {
      fireEvent.click(row)
    })
    const x = container.shadowRoot!.querySelector<HTMLInputElement>('[data-testid="property-input-x"]')!
    act(() => {
      x.focus()
      fireEvent.focus(x)
      fireEvent.keyDown(x, { key: '{' })
    })
    expect(container.shadowRoot!.querySelector('textarea[placeholder*="| float"]')).not.toBeNull()
    expect(handle.getStatus().lastEditAt).toBeNull()
    expect(handle.getStatus().persisted).toBe(true)
  })

  it('takes back the unsaved mark when a template draft is abandoned', async () => {
    const polygon = ['- type: polygon', '  points: [[0, 0], [10, 0], [10, 10]]', ''].join('\n')
    const handle = mountDesigner({ payload: polygon, persistence: { key: freshKey() } })
    await rendered()
    await waitFor(() => expect(handle.getStatus().persisted).toBe(true))
    const before = handle.getPayload()
    const row = container.shadowRoot!.querySelector<HTMLElement>('[data-testid="element-list-row"]')!
    act(() => {
      fireEvent.click(row)
    })
    const points = Array.from(container.shadowRoot!.querySelectorAll('textarea')).find((area) =>
      area.value.includes('10'),
    )!
    act(() => {
      fireEvent.change(points, { target: { value: '{{ ' } })
    })
    const draft = Array.from(container.shadowRoot!.querySelectorAll('textarea')).find((area) =>
      area.value.startsWith('{{'),
    )!
    act(() => {
      fireEvent.change(draft, { target: { value: '{{ 1 }}' } })
    })
    expect(handle.getStatus().lastEditAt).not.toBeNull()
    expect(handle.getStatus().persisted).toBe(false)

    const back = within(container.shadowRoot as unknown as HTMLElement).getByRole('button', { name: /back to json/i })
    act(() => {
      fireEvent.click(back)
    })
    expect(handle.getStatus().lastEditAt).toBeNull()
    expect(handle.getPayload()).toBe(before)
  })

  it('stores a template draft when the mount is destroyed', async () => {
    const key = freshKey()
    const handle = mountDesigner({ payload: FIRST, persistence: { key } })
    await rendered()
    typeTemplateDraft('{{ 8 }}')
    destroy(handle)
    const again = mountDesigner({ payload: FIRST, persistence: { key } })
    await waitFor(() => expect(again.getPayload()).toContain('{{ 8 }}'))
  })

  it('stores the focused field\'s edit when the mount is destroyed', async () => {
    const key = freshKey()
    const handle = mountDesigner({ payload: FIRST, persistence: { key } })
    await rendered()
    await waitFor(() => expect(handle.getStatus().persisted).toBe(true))
    const field = valueField()
    act(() => {
      field.focus()
      fireEvent.focus(field)
    })
    act(() => {
      fireEvent.change(field, { target: { value: 'Typed' } })
    })
    destroy(handle)
    const again = mountDesigner({ payload: FIRST, persistence: { key } })
    await waitFor(() => expect(again.getPayload()).toContain('Typed'))
  })
})

describe('MountOptions.persistence: text still being typed outside the property panel', () => {
  it('keeps YAML typed just before the mount is destroyed', async () => {
    const key = freshKey()
    const handle = mountDesigner({ payload: FIRST, persistence: { key } })
    await rendered()
    const view = EditorView.findFromDOM(container.shadowRoot!.querySelector('.cm-editor') as HTMLElement)!
    const text = view.state.doc.toString()
    const at = text.indexOf('First')
    act(() => {
      view.dispatch({
        changes: { from: at, to: at + 'First'.length, insert: 'Typed' },
        userEvent: 'input.type',
      })
    })
    // Inside the editor's parse debounce: only the teardown flush can keep it.
    destroy(handle)
    const again = mountDesigner({ payload: FIRST, persistence: { key } })
    await waitFor(() => expect(again.getPayload()).toContain('Typed'))
  })

  it('keeps a variable rename still in its field when the mount is destroyed', async () => {
    const key = freshKey()
    const demo = { payload: EDITED, variables: { greeting: 'hello' } }
    const handle = mountDesigner({ payload: FIRST, demo, persistence: { key } })
    await rendered()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    await act(async () => {
      fireEvent.click(shadowButton('Load Demo'))
    })
    act(() => {
      fireEvent.click(shadowButton('Simulator'))
    })
    act(() => {
      fireEvent.click(shadowButton('all'))
    })
    const name = await waitFor(() => {
      const input = container.shadowRoot!.querySelector<HTMLInputElement>('input[aria-label="Variable name greeting"]')
      expect(input).not.toBeNull()
      return input!
    })
    act(() => {
      name.focus()
      fireEvent.change(name, { target: { value: 'salutation' } })
    })
    destroy(handle)
    const database = new DesignerDatabase(persistenceDatabaseName(key))
    await waitFor(async () => expect(await readVariablesFromDb(database)).toEqual({ salutation: 'hello' }))
  })
})

describe('MountOptions.persistence when the browser store fails', () => {
  it('reports the initial payload while the kept work is still loading', () => {
    const handle = mountDesigner({ payload: FIRST, persistence: { key: freshKey() } })
    expect(handle.getPayload()).toContain('First')
  })

  it('never overwrites kept work it could not read, and says so in the mount', async () => {
    const key = freshKey()
    await keepDesign(key, EDITED)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const read = vi.spyOn(tablePrototype, 'get').mockRejectedValue(new DOMException('the disk is unhappy', 'UnknownError'))
    const handle = mountDesigner({ payload: FIRST, persistence: { key } })
    await rendered()
    read.mockRestore()
    expect(handle.getPayload()).toContain('First')
    act(() => handle.setPayload(FIRST.replace('First', 'Overwrite')))
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(noticeText()).toMatch(/could not be loaded/)
    expect(handle.getStatus().persisted).toBe(false)
    destroy(handle)
    await new Promise((resolve) => setTimeout(resolve, 50))
    const kept = await readSessionFromDb(new DesignerDatabase(persistenceDatabaseName(key)))
    expect(JSON.stringify(kept?.elements)).toContain('Edited')
  })

  it('leaves a store written by a newer designer alone', async () => {
    const key = freshKey()
    const newer = new Dexie(persistenceDatabaseName(key))
    newer.version(99).stores({ futureStore: 'id' })
    await newer.table('futureStore').put({ id: 'x', work: 'future' })
    newer.close()
    const handle = mountDesigner({ payload: FIRST, persistence: { key } })
    await rendered()
    act(() => handle.setPayload(EDITED))
    destroy(handle)
    await new Promise((resolve) => setTimeout(resolve, 50))
    const reopened = new Dexie(persistenceDatabaseName(key))
    await reopened.open()
    expect(await reopened.table('futureStore').get('x')).toEqual({ id: 'x', work: 'future' })
    reopened.close()
  })

  it('explains a browser without IndexedDB and keeps editing', async () => {
    vi.stubGlobal('indexedDB', undefined)
    try {
      const handle = mountDesigner({ payload: FIRST, persistence: { key: freshKey() } })
      await rendered()
      expect(noticeText()).toMatch(/IndexedDB/)
      act(() => handle.setPayload(EDITED))
      expect(handle.getPayload()).toContain('Edited')
      expect(handle.getStatus().persisted).toBe(false)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('says once that writes fail, keeps editing, and recovers when they work again', async () => {
    const handle = mountDesigner({ payload: FIRST, persistence: { key: freshKey() } })
    await rendered()
    await waitFor(() => expect(handle.getStatus().persisted).toBe(true))
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const write = vi.spyOn(tablePrototype, 'put').mockRejectedValue(new DOMException('quota exceeded', 'QuotaExceededError'))
    act(() => handle.setPayload(EDITED))
    await waitFor(() => expect(noticeText()).toMatch(/not being saved/))
    const failures = () => errors.mock.calls.filter((call) => String(call[0]).startsWith('Failed to keep'))
    expect(failures()).toHaveLength(1)
    act(() => handle.setPayload(FIRST))
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(noticeText().match(/not being saved/g)).toHaveLength(1)
    expect(failures()).toHaveLength(1)
    expect(handle.getStatus().persisted).toBe(false)
    expect(handle.getPayload()).toContain('First')
    write.mockRestore()
    act(() => handle.setPayload(EDITED))
    await waitFor(() => expect(noticeText()).not.toMatch(/not being saved/))
    await waitFor(() => expect(handle.getStatus().persisted).toBe(true))
  })

  it('closes its connection on destroy, every time', async () => {
    const opened = trackConnections()
    const key = freshKey()
    for (let round = 0; round < 3; round += 1) {
      const handle = mountDesigner({ payload: FIRST, persistence: { key } })
      await rendered()
      act(() => handle.setPayload(round % 2 ? FIRST : EDITED))
      destroy(handle)
    }
    await waitFor(() => {
      expect(opened.length).toBeGreaterThanOrEqual(3)
      expect(opened.filter((database) => database.isOpen())).toEqual([])
    })
  })

  it('closes its connection when the mount fails', async () => {
    const opened = trackConnections()
    const occupied = document.createElement('div')
    occupied.attachShadow({ mode: 'closed' })
    expect(() => mount(occupied, { payload: FIRST, persistence: { key: freshKey() } })).toThrow()
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(opened.length).toBeGreaterThan(0)
    expect(opened.filter((database) => database.isOpen())).toEqual([])
  })
})
