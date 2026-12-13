/** @vitest-environment jsdom */
import { act } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { APP_TITLE } from '../../src/core'
import { mount } from '../../src/embed'
import { mountStandaloneApp } from '../../src/embed/standalone'

vi.setConfig({ testTimeout: 30_000 })

/**
 * Header title as host policy (ADR-017): an embedding host may name the
 * designer for its own users (`MountOptions.title`); the standalone app and a
 * host that names nothing show the product name (ADR-014). The page's own
 * `document.title` is never the mount's to change.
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

const PAGE_TITLE = 'The host page'

function container(): HTMLElement {
  const el = document.createElement('div')
  document.body.append(el)
  return el
}

function headerTitle(root: ParentNode): string | null | undefined {
  return root.querySelector('header h1')?.textContent
}

beforeEach(() => {
  document.body.innerHTML = ''
  document.title = PAGE_TITLE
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
})

describe('header title', () => {
  it('shows the title an embedding host gives, and leaves the page title alone', async () => {
    const el = container()
    let handle!: ReturnType<typeof mount>
    await act(async () => {
      handle = mount(el, { title: '  Visual Designer ' })
    })
    expect(headerTitle(el.shadowRoot!)).toBe('Visual Designer')
    expect(document.title).toBe(PAGE_TITLE)
    act(() => handle.destroy())
    expect(document.title).toBe(PAGE_TITLE)
  })

  it('shows the product name when the host gives none', async () => {
    const el = container()
    let handle!: ReturnType<typeof mount>
    await act(async () => {
      handle = mount(el, {})
    })
    expect(headerTitle(el.shadowRoot!)).toBe(APP_TITLE)
    act(() => handle.destroy())
  })

  it.each(['', '   ', 7, null])('rejects the title %j before touching the container', (title) => {
    const el = container()
    expect(() => mount(el, { title: title as never })).toThrow(/Invalid title/)
    expect(el.shadowRoot).toBeNull()
    expect(el.childNodes).toHaveLength(0)
  })

  it('keeps the product name in the standalone app', async () => {
    const el = container()
    let handle!: ReturnType<typeof mountStandaloneApp>
    await act(async () => {
      handle = mountStandaloneApp(el)
    })
    await vi.waitFor(() => expect(headerTitle(el)).toBe(APP_TITLE))
    expect(APP_TITLE).toBe('ODL/OEPL Drawcustom Designer')
    act(() => handle.destroy())
  })
})
