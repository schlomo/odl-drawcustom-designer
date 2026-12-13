/** @vitest-environment jsdom */
import { act } from 'react'
import { fireEvent, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '../../src/embed'
import type { HostTarget, MountHandle } from '../../src/embed'
import { createStandaloneHost } from '../../src/embed/standaloneHost'

// Full-designer mounts under parallel load exceed vitest's 5s default on
// 2-core CI runners — the documented gotcha, not a slow test.
vi.setConfig({ testTimeout: 30_000 })

/**
 * Target details (ADR-018 targets seam): a target may declare `details`, and
 * while the design is pinned to that target the display-config header offers
 * one icon button, named by the host, immediately left of the lock. Activating
 * it reports the target id through `onTargetDetails`; what "details" means and
 * where they open is the host's business.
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

const PAYLOAD = ['- type: text', '  value: hello', '  x: 10', '  y: 10', ''].join('\n')
const DETAILS = { label: 'Open details' }

const KITCHEN: HostTarget = {
  id: 'display.kitchen',
  label: 'Kitchen tag',
  display: { renderWidth: 296, renderHeight: 128, colorScheme: 0x01 },
  details: DETAILS,
}
const OFFICE: HostTarget = {
  id: 'display.office',
  label: 'Office display',
  display: { renderWidth: 400, renderHeight: 300, colorScheme: 0x00 },
  details: DETAILS,
}
/** A display the host has nothing to show for. */
const HALLWAY: HostTarget = {
  id: 'display.hallway',
  label: 'Hallway 7.5"',
  display: { renderWidth: 800, renderHeight: 480, colorScheme: 0x03 },
}

let container: HTMLElement
const handles: MountHandle[] = []

function mountDesigner(options: Parameters<typeof mount>[1] = {}): MountHandle {
  let handle!: MountHandle
  act(() => {
    handle = mount(container, options)
  })
  handles.push(handle)
  return handle
}

function designer() {
  return within(container.shadowRoot as unknown as HTMLElement)
}

function picker(): HTMLSelectElement {
  return designer().getByLabelText('Display') as HTMLSelectElement
}

function selectDisplay(label: string): void {
  const option = Array.from(picker().options).find((entry) => entry.textContent === label)
  if (!option) {
    throw new Error(`no display option labelled ${JSON.stringify(label)}`)
  }
  fireEvent.change(picker(), { target: { value: option.value } })
}

function detailsButton(): HTMLElement | null {
  return designer().queryByRole('button', { name: DETAILS.label })
}

/** The buttons of the display-config header row, in reading order. */
function headerButtons(): string[] {
  const row = designer().getByRole('heading', { name: 'Display config' }).parentElement!
  return within(row)
    .queryAllByRole('button')
    .map((button) => button.getAttribute('aria-label') ?? '')
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', ResizeObserverMock)
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  )
  document.body.innerHTML = ''
  container = document.createElement('div')
  document.body.appendChild(container)
})

afterEach(() => {
  for (const handle of handles.splice(0)) {
    try {
      act(() => handle.destroy())
    } catch {
      // already destroyed by the test
    }
  }
})

describe('target details', () => {
  it('offers the host-named control left of the lock for the adopted target, and reports its id', () => {
    const onTargetDetails = vi.fn()
    mountDesigner({ payload: PAYLOAD, targets: [KITCHEN], onTargetDetails })

    expect(headerButtons()).toEqual(['Open details', 'Unlock display config'])
    expect(onTargetDetails).not.toHaveBeenCalled()

    fireEvent.click(detailsButton()!)
    expect(onTargetDetails.mock.calls).toEqual([['display.kitchen']])
  })

  it('follows the picked target: shown for one that declares details, gone for one that does not', () => {
    const onTargetDetails = vi.fn()
    mountDesigner({ payload: PAYLOAD, targets: [KITCHEN, OFFICE, HALLWAY], onTargetDetails })
    // Several displays are a choice: nothing is pinned yet.
    expect(detailsButton()).toBeNull()

    selectDisplay('Office display')
    fireEvent.click(detailsButton()!)
    expect(onTargetDetails.mock.calls).toEqual([['display.office']])

    selectDisplay('Hallway 7.5"')
    expect(detailsButton()).toBeNull()
    expect(headerButtons()).toEqual(['Unlock display config'])
  })

  it('is gone on the virtual display and while the display config is unlocked', () => {
    mountDesigner({ payload: PAYLOAD, targets: [KITCHEN, OFFICE], onTargetDetails: vi.fn() })
    selectDisplay('Kitchen tag')
    expect(detailsButton()).not.toBeNull()

    selectDisplay('Virtual display')
    expect(detailsButton()).toBeNull()

    fireEvent.click(designer().getByRole('button', { name: 'Lock display config' }))
    expect(detailsButton()).not.toBeNull()
    fireEvent.click(designer().getByRole('button', { name: 'Unlock display config' }))
    expect(detailsButton()).toBeNull()
  })

  it('follows pushes: gone when the host drops the target or its details, renamed by a relabel', () => {
    const handle = mountDesigner({
      payload: PAYLOAD,
      targets: [KITCHEN, OFFICE],
      onTargetDetails: vi.fn(),
    })
    selectDisplay('Kitchen tag')

    act(() => handle.setTargets([{ ...KITCHEN, details: { label: '  Show panel  ' } }, OFFICE]))
    expect(detailsButton()).toBeNull()
    expect(headerButtons()).toEqual(['Show panel', 'Unlock display config'])

    act(() => handle.setTargets([{ ...KITCHEN, details: undefined }, OFFICE]))
    expect(headerButtons()).toEqual(['Unlock display config'])

    act(() => handle.setTargets([KITCHEN, OFFICE]))
    expect(detailsButton()).not.toBeNull()
    // The design stays on a display the host no longer offers, but there is
    // no id left the host could act on.
    act(() => handle.setTargets([OFFICE]))
    expect(detailsButton()).toBeNull()
  })

  it('rejects details nobody could open, and malformed details, leaving the designer untouched', () => {
    expect(() => mount(container, { targets: [KITCHEN] })).toThrow(/onTargetDetails/)
    expect(container.shadowRoot).toBeNull()

    const plain = mountDesigner({ payload: PAYLOAD, targets: [HALLWAY] })
    expect(() => plain.setTargets([KITCHEN])).toThrow(/onTargetDetails/)
    act(() => plain.destroy())

    const handle = mountDesigner({ payload: PAYLOAD, targets: [KITCHEN], onTargetDetails: vi.fn() })
    expect(() => handle.setTargets([{ ...KITCHEN, details: { label: ' ' } }])).toThrow(/label/i)
    expect(() =>
      handle.setTargets([{ ...KITCHEN, details: 'open' as unknown as HostTarget['details'] }]),
    ).toThrow(/details/i)
    expect(headerButtons()).toEqual(['Open details', 'Unlock display config'])
  })

  it('leaves a host without details, and the standalone app, exactly as they were', () => {
    mountDesigner({ payload: PAYLOAD, targets: [HALLWAY], onTargetDetails: vi.fn() })
    expect(headerButtons()).toEqual(['Unlock display config'])

    const standalone = createStandaloneHost()
    expect(standalone.targets).toBeUndefined()
    expect(standalone.onTargetDetails).toBeUndefined()
  })
})
