/** @vitest-environment jsdom */
import { act } from 'react'
import { fireEvent, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '../../src/embed'
import type { HostTarget, MountHandle } from '../../src/embed'
import { DesignerDatabase, readSessionFromDb } from '../../src/storage'
import { persistenceDatabaseName } from '../../src/embed/embeddedHost'

// Full-designer mounts under parallel load exceed vitest's 5s default on
// 2-core CI runners — the documented gotcha, not a slow test.
vi.setConfig({ testTimeout: 30_000 })

/**
 * `MountOptions.persistence` keeps the user's display choice with the rest of
 * the work (ADR-018, ADR-019): a host that unmounts the designer on
 * navigation gets the same display back once its `targets` offer it again —
 * as the user's own choice, so no single-target push adopts over it.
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

const PAYLOAD = ['- type: text', '  value: hello', '  x: 10', '  y: 10', ''].join('\n')

const KITCHEN: HostTarget = {
  id: 'display.kitchen',
  label: 'Kitchen tag',
  display: { renderWidth: 296, renderHeight: 128, colorScheme: 0x01 },
}
const OFFICE: HostTarget = {
  id: 'display.office',
  label: 'Office display',
  display: { renderWidth: 400, renderHeight: 300, colorScheme: 0x00 },
}

let container: HTMLElement
const handles: MountHandle[] = []
let keySerial = 0

function freshKey(): string {
  keySerial += 1
  return `display-${Date.now()}-${keySerial}`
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

function designer() {
  return within(container.shadowRoot as unknown as HTMLElement)
}

async function rendered(): Promise<void> {
  await waitFor(() => {
    expect(container.shadowRoot?.querySelector('[data-testid="element-list-row"]')).not.toBeNull()
  })
}

function picker(): HTMLSelectElement {
  return designer().getByLabelText('Display') as HTMLSelectElement
}

function pickedLabel(): string | undefined {
  return picker().selectedOptions[0]?.textContent ?? undefined
}

function selectDisplay(label: string): void {
  const option = Array.from(picker().options).find((entry) => entry.textContent === label)
  if (!option) throw new Error(`no display option labelled ${JSON.stringify(label)}`)
  fireEvent.change(picker(), { target: { value: option.value } })
}

function resolution(): HTMLElement {
  return designer().getByLabelText('Resolution')
}

function locked(): boolean {
  return designer().queryByRole('button', { name: 'Unlock display config' }) != null
}

/** Mount with `options`, run `choose`, and destroy — the user leaving the page. */
async function leaveAfter(
  key: string,
  options: Parameters<typeof mount>[1],
  choose: (handle: MountHandle) => void,
): Promise<void> {
  const first = mountDesigner({ payload: PAYLOAD, persistence: { key }, ...options })
  await rendered()
  choose(first)
  destroy(first)
}

async function comeBack(
  key: string,
  options: Parameters<typeof mount>[1] = {},
): Promise<MountHandle> {
  const second = mountDesigner({ payload: PAYLOAD, persistence: { key }, ...options })
  await rendered()
  return second
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', ResizeObserverMock)
  stubMatchMedia()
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

describe('MountOptions.persistence: the display the user picked', () => {
  it('is picked again when the first targets offer it', async () => {
    const key = freshKey()
    await leaveAfter(key, { targets: [KITCHEN, OFFICE] }, () => selectDisplay('Office display'))

    const onTargetSelected = vi.fn()
    await comeBack(key, { targets: [KITCHEN, OFFICE], onTargetSelected })

    expect(pickedLabel()).toBe('Office display')
    expect(locked()).toBe(true)
    expect(resolution()).toHaveTextContent(/400\s*×\s*300/)
    expect(onTargetSelected).toHaveBeenLastCalledWith('display.office')
  })

  it('is picked again when the targets arrive after the mount', async () => {
    const key = freshKey()
    await leaveAfter(key, { targets: [KITCHEN, OFFICE] }, () => selectDisplay('Office display'))

    const onTargetSelected = vi.fn()
    const second = await comeBack(key, { onTargetSelected })
    act(() => second.setTargets([KITCHEN, OFFICE]))

    expect(pickedLabel()).toBe('Office display')
    expect(locked()).toBe(true)
    expect(resolution()).toHaveTextContent(/400\s*×\s*300/)
    expect(onTargetSelected).toHaveBeenLastCalledWith('display.office')
  })

  it('counts as the user’s choice: a later single-target push does not adopt over it', async () => {
    const key = freshKey()
    await leaveAfter(key, { targets: [KITCHEN, OFFICE] }, () => selectDisplay('Office display'))

    const second = await comeBack(key, { targets: [KITCHEN, OFFICE] })
    act(() => second.setTargets([KITCHEN]))

    // Office is gone from the list: kept and marked stale, never swapped for Kitchen.
    expect(resolution()).toHaveTextContent(/400\s*×\s*300/)
    expect(designer().getByText(/Display no longer available/i)).toBeInTheDocument()
  })

  it('is never picked while absent: the designer starts as it does today and picks it once it appears', async () => {
    const key = freshKey()
    await leaveAfter(key, { targets: [KITCHEN, OFFICE] }, () => selectDisplay('Office display'))

    const second = await comeBack(key, { targets: [KITCHEN] })
    // A lone Kitchen is adopted exactly as without a remembered pick.
    expect(pickedLabel()).toBe('Kitchen tag')
    expect(locked()).toBe(true)
    expect(resolution()).toHaveTextContent(/296\s*×\s*128/)

    act(() => second.setTargets([KITCHEN, OFFICE]))
    expect(pickedLabel()).toBe('Office display')
    expect(resolution()).toHaveTextContent(/400\s*×\s*300/)
  })

  it('is forgotten once the user picks something else while it is absent', async () => {
    const key = freshKey()
    await leaveAfter(key, { targets: [KITCHEN, OFFICE] }, () => selectDisplay('Office display'))

    const second = await comeBack(key)
    act(() => second.setTargets([KITCHEN, { ...OFFICE, id: 'display.other', label: 'Other' }]))
    selectDisplay('Kitchen tag')
    act(() => second.setTargets([KITCHEN, OFFICE]))

    expect(pickedLabel()).toBe('Kitchen tag')
    expect(resolution()).toHaveTextContent(/296\s*×\s*128/)
  })

  it('keeps the virtual display: a lone pushed target is not adopted over it', async () => {
    const key = freshKey()
    await leaveAfter(key, { targets: [KITCHEN] }, () => selectDisplay('Virtual display'))

    const second = await comeBack(key, { targets: [KITCHEN] })
    expect(pickedLabel()).toBe('Virtual display')
    expect(locked()).toBe(false)

    act(() => second.setTargets([KITCHEN]))
    expect(pickedLabel()).toBe('Virtual display')
    expect(locked()).toBe(false)
  })

  it('keeps an unlocked display config unlocked, and locking returns to the picked display', async () => {
    const key = freshKey()
    await leaveAfter(key, { targets: [KITCHEN, OFFICE] }, () => {
      selectDisplay('Office display')
      fireEvent.click(designer().getByRole('button', { name: 'Unlock display config' }))
      fireEvent.click(designer().getByRole('button', { name: '90°' }))
    })

    await comeBack(key, { targets: [KITCHEN, OFFICE] })
    expect(locked()).toBe(false)
    expect(designer().getByRole('button', { name: '90°' })).toHaveAttribute('aria-pressed', 'true')

    fireEvent.click(designer().getByRole('button', { name: 'Lock display config' }))
    expect(pickedLabel()).toBe('Office display')
    expect(resolution()).toHaveTextContent(/400\s*×\s*300/)
  })

  it('keeps nothing of the pick without the option', async () => {
    const first = mountDesigner({ payload: PAYLOAD, targets: [KITCHEN, OFFICE] })
    await rendered()
    selectDisplay('Office display')
    destroy(first)

    mountDesigner({ payload: PAYLOAD, targets: [KITCHEN, OFFICE] })
    await rendered()
    expect(pickedLabel()).toBe('Virtual display')
    expect(locked()).toBe(false)
    expect(await readSessionFromDb()).toBeNull()
  })

  it('stores no display choice the user never made', async () => {
    const key = freshKey()
    await leaveAfter(key, { targets: [KITCHEN] }, () => {})
    const database = new DesignerDatabase(persistenceDatabaseName(key))
    await waitFor(async () => expect(await readSessionFromDb(database)).not.toBeNull())
    expect(await readSessionFromDb(database)).not.toHaveProperty('displayChoice')
    database.close()
  })
})
