/** @vitest-environment jsdom */
import { act } from 'react'
import { fireEvent, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '../../src/embed'
import type { HostTarget, MountHandle } from '../../src/embed'

// Full-designer mounts under parallel load exceed vitest's 5s default on
// 2-core CI runners — the documented gotcha, not a slow test.
vi.setConfig({ testTimeout: 30_000 })

/**
 * Unavailable targets (ADR-018 targets seam): a host may declare a target it
 * knows but cannot act on right now, with its reason. The target stays in the
 * picker, marked, and while it is the selected one the reason is shown in the
 * one status box under the picker — the same box that says a selected display
 * left the host's list, which keeps its generic text only when the host gave
 * no reason.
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

const WAITING = { reason: 'Waiting for the display to answer; it comes back by itself.' }
const AWAY_KITCHEN: HostTarget = { ...KITCHEN, unavailable: WAITING }

function optionLabels(): string[] {
  return Array.from(picker().options, (option) => option.textContent ?? '')
}

/** Every status box of the display-config section. */
function statusTexts(): string[] {
  const section = designer().getByRole('heading', { name: 'Display config' }).closest('section')!
  return within(section)
    .queryAllByRole('status')
    .map((box) => box.textContent ?? '')
}

describe('unavailable targets', () => {
  it('shows the host’s reason for the selected target in the one box, without the generic advice', () => {
    mountDesigner({ payload: PAYLOAD, targets: [AWAY_KITCHEN], onTargetDetails: vi.fn() })

    expect(optionLabels()).toEqual(['Kitchen tag (unavailable)', 'Virtual display'])
    expect(statusTexts()).toEqual([WAITING.reason])
    // It is still that display: its declared size, and the host's details.
    expect(designer().getByLabelText('Resolution')).toHaveTextContent(/296\s*×\s*128/)
    expect(headerButtons()).toEqual(['Open details', 'Unlock display config'])
  })

  it('lists an unavailable target that is not selected, and shows its reason once it is picked', () => {
    const onTargetSelected = vi.fn()
    mountDesigner({
      payload: PAYLOAD,
      targets: [AWAY_KITCHEN, OFFICE, HALLWAY],
      onTargetSelected,
      onTargetDetails: vi.fn(),
    })
    expect(optionLabels()).toEqual([
      'Kitchen tag (unavailable)',
      'Office display',
      'Hallway 7.5"',
      'Virtual display',
    ])
    expect(statusTexts()).toEqual([])

    selectDisplay('Office display')
    expect(statusTexts()).toEqual([])

    selectDisplay('Kitchen tag (unavailable)')
    expect(statusTexts()).toEqual([WAITING.reason])
    expect(designer().getByLabelText('Resolution')).toHaveTextContent(/296\s*×\s*128/)
    // The host declared it and is told it is the selected one: refusing to
    // act on it is the host's, with its own reason.
    expect(onTargetSelected.mock.calls.at(-1)).toEqual(['display.kitchen'])

    selectDisplay('Virtual display')
    expect(statusTexts()).toEqual([])
  })

  it('follows pushes: the reason appears, changes and goes without moving the design', () => {
    const onTargetSelected = vi.fn()
    const handle = mountDesigner({
      payload: PAYLOAD,
      targets: [KITCHEN, OFFICE],
      onTargetSelected,
      onTargetDetails: vi.fn(),
    })
    selectDisplay('Kitchen tag')
    onTargetSelected.mockClear()

    act(() => handle.setTargets([AWAY_KITCHEN, OFFICE]))
    expect(statusTexts()).toEqual([WAITING.reason])
    expect(picker().selectedOptions[0]?.textContent).toBe('Kitchen tag (unavailable)')

    act(() => handle.setTargets([{ ...KITCHEN, unavailable: { reason: '  Needs a repair.  ' } }, OFFICE]))
    expect(statusTexts()).toEqual(['Needs a repair.'])

    act(() => handle.setTargets([KITCHEN, OFFICE]))
    expect(statusTexts()).toEqual([])
    expect(picker().selectedOptions[0]?.textContent).toBe('Kitchen tag')
    expect(designer().getByLabelText('Resolution')).toHaveTextContent(/296\s*×\s*128/)
    expect(onTargetSelected).not.toHaveBeenCalled()
  })

  it('keeps the generic text for a selected display the host dropped without a word', () => {
    const handle = mountDesigner({
      payload: PAYLOAD,
      targets: [KITCHEN, OFFICE],
      onTargetDetails: vi.fn(),
    })
    selectDisplay('Kitchen tag')

    act(() => handle.setTargets([OFFICE]))
    expect(statusTexts()).toEqual([
      'Display no longer available — showing its last known display config — pick another display to switch',
    ])

    // The host names it again, with its reason: one box, the host's words.
    act(() => handle.setTargets([AWAY_KITCHEN, OFFICE]))
    expect(statusTexts()).toEqual([WAITING.reason])
  })

  it('rejects a malformed declaration, leaving the designer untouched', () => {
    const handle = mountDesigner({ payload: PAYLOAD, targets: [KITCHEN], onTargetDetails: vi.fn() })
    expect(() =>
      handle.setTargets([{ ...KITCHEN, unavailable: { reason: ' ' } }]),
    ).toThrow(/reason/i)
    expect(() =>
      handle.setTargets([{ ...KITCHEN, unavailable: true as unknown as HostTarget['unavailable'] }]),
    ).toThrow(/unavailable/i)
    expect(optionLabels()).toEqual(['Kitchen tag', 'Virtual display'])
    expect(statusTexts()).toEqual([])
  })
})
