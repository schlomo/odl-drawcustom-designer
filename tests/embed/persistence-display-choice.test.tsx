/** @vitest-environment jsdom */
import { act } from 'react'
import { fireEvent, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '../../src/embed'
import type { HostTarget, MountHandle } from '../../src/embed'
import { DesignerDatabase, readSessionFromDb } from '../../src/storage'
import { persistenceDatabaseName } from '../../src/embed/embeddedHost'
import { mountStandaloneApp } from '../../src/embed/standalone'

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

/** Mounted at 90°: its declared rotation must never leak onto another display. */
const HALLWAY: HostTarget = {
  id: 'display.hallway',
  label: 'Hallway',
  display: { pixelWidth: 800, pixelHeight: 480, rotationDegrees: 90, colorScheme: 0x01 },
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

function activeRotation(): string | null {
  const buttons = designer().getAllByRole('button', { name: /^\d+°$/ })
  return buttons.find((button) => button.getAttribute('aria-pressed') === 'true')?.textContent ?? null
}

function lockButton(): HTMLElement | null {
  return designer().queryByRole('button', { name: /lock display config/i })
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
  it('is picked again when the mount-option targets offer it, reported once', async () => {
    const key = freshKey()
    await leaveAfter(key, { targets: [KITCHEN, OFFICE] }, () => selectDisplay('Office display'))

    const onTargetSelected = vi.fn()
    await comeBack(key, { targets: [KITCHEN, OFFICE], onTargetSelected })

    expect(pickedLabel()).toBe('Office display')
    expect(locked()).toBe(true)
    expect(resolution()).toHaveTextContent(/400\s*×\s*300/)
    expect(onTargetSelected.mock.calls).toEqual([['display.office']])
  })

  it('is picked again by the first targets push after the mount, reported once', async () => {
    const key = freshKey()
    await leaveAfter(key, { targets: [KITCHEN, OFFICE] }, () => selectDisplay('Office display'))

    const onTargetSelected = vi.fn()
    const second = await comeBack(key, { onTargetSelected })
    act(() => second.setTargets([]))
    act(() => second.setTargets([KITCHEN, OFFICE]))

    expect(pickedLabel()).toBe('Office display')
    expect(locked()).toBe(true)
    expect(resolution()).toHaveTextContent(/400\s*×\s*300/)
    expect(onTargetSelected.mock.calls).toEqual([['display.office']])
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

  it('is only applied by the first targets: offered later in the mount it moves nothing, the next mount restores it', async () => {
    const key = freshKey()
    await leaveAfter(key, { targets: [KITCHEN, OFFICE] }, () => selectDisplay('Office display'))

    const second = await comeBack(key, { targets: [KITCHEN] })
    // A lone Kitchen is adopted exactly as without a kept choice.
    expect(pickedLabel()).toBe('Kitchen tag')
    expect(locked()).toBe(true)
    act(() => second.setTargets([KITCHEN, OFFICE]))
    expect(pickedLabel()).toBe('Kitchen tag')
    expect(resolution()).toHaveTextContent(/296\s*×\s*128/)
    destroy(second)

    await comeBack(key, { targets: [KITCHEN, OFFICE] })
    expect(pickedLabel()).toBe('Office display')
  })

  it('is not applied by a later push when the first push lacked it', async () => {
    const key = freshKey()
    await leaveAfter(key, { targets: [KITCHEN, OFFICE] }, () => selectDisplay('Office display'))

    const second = await comeBack(key)
    act(() => second.setTargets([KITCHEN, { ...OFFICE, id: 'display.other', label: 'Other' }]))
    act(() => second.setTargets([KITCHEN, OFFICE]))

    expect(pickedLabel()).toBe('Virtual display')
    expect(locked()).toBe(false)
  })

  it('is not applied once the user has changed the display before the first push', async () => {
    const key = freshKey()
    await leaveAfter(key, { targets: [KITCHEN, OFFICE] }, () => selectDisplay('Office display'))

    const second = await comeBack(key)
    fireEvent.click(designer().getByRole('button', { name: '90°' }))
    act(() => second.setTargets([KITCHEN, OFFICE]))

    expect(pickedLabel()).toBe('Virtual display')
    expect(activeRotation()).toBe('90°')
  })

  it('is not applied once the user has loaded the demo before the first push', async () => {
    const key = freshKey()
    await leaveAfter(key, { targets: [KITCHEN, OFFICE] }, () => selectDisplay('Office display'))

    const second = await comeBack(key)
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    act(() => {
      fireEvent.click(designer().getByRole('button', { name: /Load Demo/ }))
    })
    act(() => second.setTargets([KITCHEN, OFFICE]))

    expect(pickedLabel()).toBe('Virtual display')
    expect(locked()).toBe(false)
  })

  it('settles against the kept choice a push made while the kept work is still loading', async () => {
    const key = freshKey()
    await leaveAfter(key, { targets: [KITCHEN, OFFICE] }, () => selectDisplay('Office display'))

    const second = mountDesigner({ payload: PAYLOAD, persistence: { key } })
    act(() => second.setTargets([KITCHEN, OFFICE]))
    await rendered()

    expect(pickedLabel()).toBe('Office display')
    expect(locked()).toBe(true)
  })

  it('restores an unlocked choice whose display arrives with the first push, and locking returns to it', async () => {
    const key = freshKey()
    await leaveAfter(key, { targets: [KITCHEN, OFFICE] }, () => {
      selectDisplay('Office display')
      fireEvent.click(designer().getByRole('button', { name: 'Unlock display config' }))
      fireEvent.click(designer().getByRole('button', { name: '90°' }))
    })

    const second = await comeBack(key)
    act(() => second.setTargets([KITCHEN, OFFICE]))
    expect(pickedLabel()).toBe('Virtual display')
    expect(activeRotation()).toBe('90°')

    fireEvent.click(designer().getByRole('button', { name: 'Lock display config' }))
    expect(pickedLabel()).toBe('Office display')
    expect(resolution()).toHaveTextContent(/400\s*×\s*300/)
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

  it('keeps the virtual display when its remembered display is not offered, and offers no lock onto another', async () => {
    const key = freshKey()
    await leaveAfter(key, { targets: [KITCHEN, OFFICE] }, () => {
      selectDisplay('Office display')
      fireEvent.click(designer().getByRole('button', { name: 'Unlock display config' }))
    })

    const second = await comeBack(key, { targets: [HALLWAY] })
    expect(pickedLabel()).toBe('Virtual display')
    expect(lockButton()).toBeNull()

    act(() => second.setTargets([HALLWAY, OFFICE]))
    expect(pickedLabel()).toBe('Virtual display')
    expect(lockButton()).toBeNull()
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
    expect(activeRotation()).toBe('90°')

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

describe('the standalone designer', () => {
  it('keeps its session without any display choice', async () => {
    const handle = mountStandaloneApp(container)
    handles.push(handle)
    await waitFor(() => {
      expect(container.querySelector('[data-testid="element-list-row"]')).not.toBeNull()
    })
    act(() => handle.setPayload(PAYLOAD.replace('hello', 'standalone')))
    destroy(handle)
    await waitFor(async () => expect(JSON.stringify((await readSessionFromDb())?.elements)).toContain('standalone'))
    expect(await readSessionFromDb()).not.toHaveProperty('displayChoice')
  })
})

describe('MountOptions.persistence: rotation of a kept display', () => {
  it('never brings a kept display back with the rotation of a display adopted meanwhile', async () => {
    const key = freshKey()
    await leaveAfter(key, { targets: [OFFICE, HALLWAY] }, () => selectDisplay('Office display'))

    // Office is not offered: the lone Hallway is adopted at its own 90°.
    const second = await comeBack(key)
    act(() => second.setTargets([HALLWAY]))
    expect(activeRotation()).toBe('90°')
    destroy(second)

    await comeBack(key, { targets: [OFFICE, HALLWAY] })
    expect(pickedLabel()).toBe('Office display')
    expect(activeRotation()).toBe('0°')
    expect(resolution()).toHaveTextContent(/400\s*×\s*300/)
  })

  it('follows a rotation the host declares since, when the user never turned it', async () => {
    const key = freshKey()
    await leaveAfter(key, { targets: [KITCHEN, OFFICE] }, () => selectDisplay('Office display'))

    const turned: HostTarget = { ...OFFICE, display: { ...OFFICE.display, rotationDegrees: 90 } }
    await comeBack(key, { targets: [KITCHEN, turned] })
    expect(pickedLabel()).toBe('Office display')
    expect(activeRotation()).toBe('90°')
  })

  it('keeps the rotation the user chose for the kept display', async () => {
    const key = freshKey()
    await leaveAfter(key, { targets: [KITCHEN, OFFICE] }, () => {
      selectDisplay('Office display')
      fireEvent.click(designer().getByRole('button', { name: '180°' }))
    })

    await comeBack(key, { targets: [KITCHEN, OFFICE] })
    expect(pickedLabel()).toBe('Office display')
    expect(locked()).toBe(true)
    expect(activeRotation()).toBe('180°')
  })

  it('never brings a kept display back with the rotation the user gave a display adopted meanwhile', async () => {
    const key = freshKey()
    await leaveAfter(key, { targets: [OFFICE, HALLWAY] }, () => selectDisplay('Office display'))

    const second = await comeBack(key, { targets: [HALLWAY] })
    expect(pickedLabel()).toBe('Hallway')
    fireEvent.click(designer().getByRole('button', { name: '180°' }))
    destroy(second)

    await comeBack(key, { targets: [OFFICE, HALLWAY] })
    expect(pickedLabel()).toBe('Office display')
    expect(activeRotation()).toBe('0°')
  })

  it('never applies a rotation kept for one display to another', async () => {
    const key = freshKey()
    await leaveAfter(key, { targets: [OFFICE, HALLWAY] }, () => {
      selectDisplay('Office display')
      fireEvent.click(designer().getByRole('button', { name: '180°' }))
    })

    await comeBack(key, { targets: [HALLWAY] })
    expect(pickedLabel()).toBe('Hallway')
    expect(activeRotation()).toBe('90°')
  })
})
