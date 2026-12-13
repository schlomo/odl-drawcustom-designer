// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MountOptions } from '../../src/embed/index.ts'

// The designer itself is the library build's job; here only the panel's
// wiring is under test, so `mount` records its options.
const mounted: { options?: MountOptions; handle?: Record<string, ReturnType<typeof vi.fn>> } = {}
vi.mock('../../src/embed/index.ts', () => ({
  mount: (_el: HTMLElement, options: MountOptions) => {
    mounted.options = options
    mounted.handle = {
      setActions: vi.fn(),
      setStates: vi.fn(),
      setTargets: vi.fn(),
      setTheme: vi.fn(),
      destroy: vi.fn(),
      getStatus: vi.fn(() => ({ lastEditAt: null as number | null, persisted: true })),
    }
    return mounted.handle
  },
}))

const { PANEL_TAG, PERSISTENCE_KEY, RENDER_URL } = await import('../../src/ha-panel/panel')

const SPEC = { pixelWidth: 296, pixelHeight: 128, rotationDegrees: 90, colorScheme: 1 }
const DISPLAYS = { displays: [{ id: 'dev1', label: 'Kitchen', display: SPEC }], www_dir: '/config/www' }
const CONTEXT = {
  targetId: 'dev1',
  display: { width: 128, height: 296, rotation: 0 as const },
  render: { dither: 2 as const, colorMode: 'bwr' as const },
  variables: { color: 'red' },
}
const PAYLOAD = '- type: dlimg\n  url: /local/pic.png\n  x: 0\n  y: 0\n- type: text\n  value: "{{ color }}"\n  x: 1\n  y: 1\n'

type DisplaysListener = (event: unknown) => void

/** A subscription the server confirms without sending a list (yet). */
const NO_EVENT = Symbol('no event')

/**
 * `displays` answers each `odl_designer/subscribe_displays` subscription:
 * resolving sends that first event and confirms the subscription, rejecting
 * fails it. Later events go through `emitDisplays` to the newest subscriber.
 */
function fakeHass(displays: () => Promise<unknown>) {
  const subscribers: DisplaysListener[] = []
  const unsubscribed: DisplaysListener[] = []
  const ready = new Set<() => void>()
  const hass = {
    states: { 'sun.sun': { state: 'above_horizon', attributes: { friendly_name: 'Sun' } } },
    themes: { darkMode: true },
    dockedSidebar: 'docked' as string,
    config: { components: ['opendisplay'] } as { components: string[] },
    callWS: vi.fn(async () => ({})),
    callService: vi.fn(async () => ({})),
    fetchWithAuth: vi.fn(async () => new Response(new Blob(['png']), { status: 200 })),
    subscribers,
    unsubscribed,
    emitDisplays: (event: unknown) => subscribers.at(-1)!(event),
    /** Home Assistant's connection is up again after it was lost. */
    reconnect: () => ready.forEach((listener) => listener()),
    readyListeners: ready,
    connection: {
      addEventListener: (_type: 'ready', listener: () => void) => void ready.add(listener),
      removeEventListener: (_type: 'ready', listener: () => void) => void ready.delete(listener),
      subscribeMessage: vi.fn(async (cb: (event: unknown) => void, message: Record<string, unknown>) => {
        if (message.type === 'odl_designer/subscribe_displays') {
          subscribers.push(cb)
          const answer = await displays()
          if (answer !== NO_EVENT) cb(answer)
          return () => {
            unsubscribed.push(cb)
          }
        }
        const variables = message.variables as Record<string, unknown>
        cb({ result: String(message.template).includes('color') ? variables.color : message.template })
        return () => {}
      }),
    },
  }
  return hass
}

async function connect(hass: ReturnType<typeof fakeHass>) {
  const panel = document.createElement(PANEL_TAG) as HTMLElement & { hass: unknown }
  panel.hass = hass
  document.body.append(panel)
  await vi.waitFor(() => expect(mounted.options).toBeDefined())
  return panel
}

function targetIds(targets: unknown): string[] {
  return (targets as { id: string }[]).map((target) => target.id)
}

beforeEach(() => {
  mounted.options = undefined
})
afterEach(() => {
  document.body.innerHTML = ''
})

describe('odl-designer-panel', () => {
  it('mounts with the companion’s displays, HA states, theme, demo and read-only assets', async () => {
    const hass = fakeHass(async () => DISPLAYS)
    await connect(hass)
    expect(hass.connection.subscribeMessage).toHaveBeenCalledWith(
      expect.any(Function),
      { type: 'odl_designer/subscribe_displays' },
      { resubscribe: false },
    )
    const options = mounted.options!
    expect(options.targets).toEqual([
      { id: 'dev1', label: 'Kitchen', display: SPEC, details: { label: 'Open device' } },
    ])
    expect(options.states).toMatchObject({ 'sun.sun': { state: 'above_horizon', name: 'Sun' } })
    expect(options.title).toBe('Visual Designer')
    expect(options.theme).toBe('dark')
    expect(options.demo?.payload).toContain('type:')
    expect(options.hostOwnsAssets).toMatchObject({ hint: expect.stringContaining('/local/') })
  })

  it('sends literals with /local/ expanded through opendisplay.drawcustom', async () => {
    const hass = fakeHass(async () => DISPLAYS)
    await connect(hass)
    mounted.options!.onAction!('send', PAYLOAD, CONTEXT)
    await vi.waitFor(() => expect(hass.callService).toHaveBeenCalled())
    expect(hass.callService).toHaveBeenCalledWith(
      'opendisplay',
      'drawcustom',
      {
        device_id: ['dev1'],
        payload: [
          { type: 'dlimg', url: '/config/www/pic.png', x: 0, y: 0 },
          { type: 'text', value: 'red', x: 1, y: 1 },
        ],
        background: 'white',
        dither: 'ordered',
        rotate: 270,
        refresh_type: 'full',
        drive_mode: 'default',
      },
      { device_id: ['dev1'] },
    )
  })

  it('previews through the companion endpoint, never through a stock action', async () => {
    const hass = fakeHass(async () => DISPLAYS)
    await connect(hass)
    const blob = await mounted.options!.renderPreview!(PAYLOAD, CONTEXT)
    expect(blob).toBeInstanceOf(Blob)
    expect(hass.callService).not.toHaveBeenCalled()
    const [url, init] = hass.fetchWithAuth.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(RENDER_URL)
    expect(JSON.parse(String(init.body))).toMatchObject({ device_id: 'dev1', rotate: 270, dither: 'ordered' })
  })

  it('shows why the displays are missing instead of an empty picker', async () => {
    const hass = fakeHass(async () => {
      throw { code: 'stock_layout', message: "OpenDisplay entry 'X' has no data['cached_state']" }
    })
    const panel = await connect(hass)
    const banner = panel.shadowRoot!.querySelector<HTMLElement>('.error')!
    expect(banner.hidden).toBe(false)
    expect(banner.textContent).toContain("has no data['cached_state']")
    expect(mounted.options!.targets).toEqual([])
  })

  it('disables Send until a display is picked and the YAML is valid', async () => {
    const hass = fakeHass(async () => DISPLAYS)
    await connect(hass)
    const send = () => mounted.handle!.setActions.mock.lastCall?.[0].find((a: { id: string }) => a.id === 'send')
    expect(mounted.options!.actions!.find((a) => a.id === 'send')?.disabledReason).toBe('No display selected')
    mounted.options!.onTargetSelected!('dev1')
    expect(send().disabledReason).toBeUndefined()
    mounted.options!.onStatusChange!({ yamlValid: false, yamlErrorSummary: 'line 2', lastEditAt: 1 } as never)
    expect(send().disabledReason).toContain('line 2')
  })

  it('keeps the design in its own browser store, so sidebar navigation does not lose it', async () => {
    await connect(fakeHass(async () => DISPLAYS))
    expect(mounted.options!.persistence).toEqual({ key: PERSISTENCE_KEY })
  })

  it('unmounts on pagehide so the last edit is flushed before a reload', async () => {
    await connect(fakeHass(async () => DISPLAYS))
    const handle = mounted.handle!
    window.dispatchEvent(new Event('pagehide'))
    expect(handle.destroy).toHaveBeenCalled()
  })

  it('refuses to send to a display whose description is missing instead of assuming rotation 0', async () => {
    await connect(fakeHass(async () => DISPLAYS))
    const send = () => mounted.handle!.setActions.mock.lastCall?.[0].find((a: { id: string }) => a.id === 'send')
    mounted.options!.onTargetSelected!('unknown-device')
    expect(send().disabledReason).toMatch(/description/)
    await expect(mounted.options!.renderPreview!(PAYLOAD, { ...CONTEXT, targetId: 'unknown-device' })).rejects.toThrow(
      /description/,
    )
  })

  it('offers Home Assistant’s sidebar menu on narrow layouts', async () => {
    const panel = (await connect(fakeHass(async () => DISPLAYS))) as HTMLElement & { narrow: boolean }
    const topbar = panel.shadowRoot!.querySelector<HTMLElement>('.topbar')!
    expect(topbar.hidden).toBe(true)
    panel.narrow = true
    expect(topbar.hidden).toBe(false)
    expect(topbar.textContent).toContain('Visual Designer')
    expect(topbar.textContent).not.toContain('ODL')
    const toggled = vi.fn()
    document.addEventListener('hass-toggle-menu', toggled)
    panel.shadowRoot!.querySelector<HTMLButtonElement>('.menu')!.click()
    document.removeEventListener('hass-toggle-menu', toggled)
    expect(toggled).toHaveBeenCalledTimes(1)
    panel.narrow = false
    expect(topbar.hidden).toBe(true)
  })
  it('applies every displays update in order, and shows a reported error', async () => {
    const hass = fakeHass(async () => DISPLAYS)
    const panel = await connect(hass)
    const hall = { displays: [{ id: 'dev2', label: 'Hall', display: SPEC }], www_dir: '/config/www', error: null }
    hass.emitDisplays(hall)
    hass.emitDisplays({ displays: [], www_dir: '/config/www', error: "OpenDisplay entry 'X' has no data" })
    hass.emitDisplays(DISPLAYS)
    const pushed = mounted.handle!.setTargets.mock.calls.map(([targets]) => targetIds(targets))
    expect(pushed).toEqual([['dev2'], [], ['dev1']])
    expect(panel.shadowRoot!.querySelector<HTMLElement>('.error')!.hidden).toBe(true)
    hass.emitDisplays({ displays: [], www_dir: '/config/www', error: "OpenDisplay entry 'X' has no data" })
    expect(panel.shadowRoot!.querySelector<HTMLElement>('.error')!.textContent).toContain("entry 'X' has no data")
  })

  it('hands a display’s reason to the designer with the display, and shows no banner of its own for it', async () => {
    const hass = fakeHass(async () => DISPLAYS)
    const panel = await connect(hass)
    const reason = 'OpenDisplay is waiting for the display to answer and retries by itself.'
    hass.emitDisplays({
      displays: [
        { id: 'dev1', label: 'Kitchen', display: SPEC, unavailable: 'OpenDisplay has a repair open for it.' },
        { id: 'dev2', label: 'Hall', display: SPEC, unavailable: reason },
      ],
      www_dir: '/config/www',
      error: null,
    })
    expect(mounted.handle!.setTargets.mock.lastCall?.[0]).toEqual([
      {
        id: 'dev1',
        label: 'Kitchen',
        display: SPEC,
        details: { label: 'Open device' },
        unavailable: { reason: 'OpenDisplay has a repair open for it.' },
      },
      { id: 'dev2', label: 'Hall', display: SPEC, details: { label: 'Open device' }, unavailable: { reason } },
    ])
    expect(panel.shadowRoot!.querySelector<HTMLElement>('.notice')!.hidden).toBe(true)
    expect(panel.shadowRoot!.querySelector<HTMLElement>('.error')!.hidden).toBe(true)
    expect(panel.shadowRoot!.textContent).not.toContain('waiting for the display')
  })

  it('refuses to send to a display that is unavailable and says so, and sends again once it is back', async () => {
    const hass = fakeHass(async () => DISPLAYS)
    const panel = await connect(hass)
    const notified: string[] = []
    panel.addEventListener('hass-notification', (event) => notified.push((event as CustomEvent).detail.message))
    const action = (id: string) =>
      mounted.handle!.setActions.mock.lastCall?.[0].find((a: { id: string }) => a.id === id)
    mounted.options!.onTargetSelected!('dev1')
    expect(action('send').disabledReason).toBeUndefined()

    hass.emitDisplays({
      ...DISPLAYS,
      displays: [{ id: 'dev1', label: 'Kitchen', display: SPEC, unavailable: 'OpenDisplay has a repair open for it.' }],
    })
    expect(action('send').disabledReason).toBe('This display is not available now')
    // A send that is already on its way (the button was enabled when it was pressed).
    mounted.options!.onAction!('send', PAYLOAD, CONTEXT)
    await vi.waitFor(() => expect(notified).toHaveLength(1))
    expect(notified).toEqual(['Send failed: This display is not available now'])
    expect(hass.callService).not.toHaveBeenCalled()

    hass.emitDisplays(DISPLAYS)
    expect(action('send').disabledReason).toBeUndefined()
    mounted.options!.onAction!('send', PAYLOAD, CONTEXT)
    await vi.waitFor(() => expect(hass.callService).toHaveBeenCalledTimes(1))
  })

  it('asks for no preview of a display OpenDisplay has not set up, and points at the picker without the reason', async () => {
    const hass = fakeHass(async () => ({
      ...DISPLAYS,
      displays: [
        {
          id: 'dev1',
          label: 'Kitchen',
          display: SPEC,
          unavailable: 'OpenDisplay is waiting for the display to answer.',
          set_up: false,
        },
      ],
    }))
    await connect(hass)
    const preview = mounted.options!.renderPreview!(PAYLOAD, CONTEXT)
    await expect(preview).rejects.toThrow(/^No display preview while this display is unavailable$/)
    expect(hass.fetchWithAuth).not.toHaveBeenCalled()

    hass.emitDisplays(DISPLAYS)
    await expect(mounted.options!.renderPreview!(PAYLOAD, CONTEXT)).resolves.toBeInstanceOf(Blob)
  })

  it('still previews a display that is unavailable only for an open repair', async () => {
    const hass = fakeHass(async () => ({
      ...DISPLAYS,
      displays: [{ id: 'dev1', label: 'Kitchen', display: SPEC, unavailable: 'OpenDisplay has a repair open for it.' }],
    }))
    await connect(hass)
    await expect(mounted.options!.renderPreview!(PAYLOAD, CONTEXT)).resolves.toBeInstanceOf(Blob)
    const [url, init] = hass.fetchWithAuth.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(RENDER_URL)
    expect(JSON.parse(String(init.body))).toMatchObject({ device_id: 'dev1' })
  })

  it('opens the selected display’s device page in a new tab, on this Home Assistant’s own origin', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const hass = fakeHass(async () => DISPLAYS)
    await connect(hass)
    mounted.options!.onTargetDetails!('dev1')
    expect(open.mock.calls).toEqual([
      [`${window.location.origin}/config/devices/device/dev1`, '_blank', 'noopener'],
    ])
    open.mockRestore()
  })

  it('subscribes again itself when Home Assistant’s connection comes back, and applies the new list', async () => {
    const hass = fakeHass(async () => DISPLAYS)
    await connect(hass)
    const before = hass.subscribers.at(-1)!
    hass.reconnect()
    expect(hass.connection.subscribeMessage).toHaveBeenCalledTimes(2)
    const hall = { displays: [{ id: 'dev2', label: 'Hall', display: SPEC }], www_dir: '/config/www', error: null }
    hass.emitDisplays(hall)
    expect(targetIds(mounted.handle!.setTargets.mock.calls.at(-1)![0])).toEqual(['dev2'])
    // What the lost connection still delivers must not land.
    before(DISPLAYS)
    expect(targetIds(mounted.handle!.setTargets.mock.calls.at(-1)![0])).toEqual(['dev2'])
  })

  it('shows a refusal after a reconnect and subscribes again once the companion is loaded', async () => {
    let refuse = false
    const hass = fakeHass(async () => {
      if (refuse) throw { code: 'unknown_command', message: 'Unknown command.' }
      return DISPLAYS
    })
    const panel = await connect(hass)
    const banner = panel.shadowRoot!.querySelector<HTMLElement>('.error')!
    refuse = true
    hass.reconnect() // Home Assistant restarted: the companion is not set up yet
    await vi.waitFor(() => expect(banner.textContent).toContain('Unknown command'))
    refuse = false
    panel.hass = { ...hass, config: { components: ['opendisplay', 'odl_designer'] } }
    await vi.waitFor(() => expect(hass.connection.subscribeMessage).toHaveBeenCalledTimes(3))
    await vi.waitFor(() => expect(banner.hidden).toBe(true))
    expect(targetIds(mounted.handle!.setTargets.mock.calls.at(-1)![0])).toEqual(['dev1'])
  })

  it('stops listening to the connection when disconnected', async () => {
    const hass = fakeHass(async () => DISPLAYS)
    const panel = await connect(hass)
    expect(hass.readyListeners.size).toBe(1)
    panel.remove()
    expect(hass.readyListeners.size).toBe(0)
  })

  it('never mounts from a previous connection’s displays, and mounts with the newest ones', async () => {
    let answer!: (value: unknown) => void
    const answers: ((value: unknown) => void)[] = []
    const hass = fakeHass(
      () =>
        new Promise((resolve) => {
          answer = resolve
          answers.push(resolve)
        }),
    )
    const panel = document.createElement(PANEL_TAG) as HTMLElement & { hass: unknown }
    panel.hass = hass
    document.body.append(panel) // connection A subscribes
    await Promise.resolve()
    panel.remove() // A disconnects with its subscription still unanswered
    document.body.append(panel) // connection B subscribes
    await Promise.resolve()
    expect(answers).toHaveLength(2)
    const stale = { displays: [{ id: 'old', label: 'Old', display: SPEC }], www_dir: '/config/www', error: null }
    answers[0]!(stale)
    await Promise.resolve()
    await Promise.resolve()
    expect(mounted.options).toBeUndefined()
    answer(DISPLAYS)
    await vi.waitFor(() => expect(mounted.options).toBeDefined())
    expect(targetIds(mounted.options!.targets)).toEqual(['dev1'])
    expect(hass.unsubscribed).toHaveLength(1)
  })

  it('stops listening for displays when disconnected', async () => {
    const hass = fakeHass(async () => DISPLAYS)
    const panel = await connect(hass)
    panel.remove()
    await vi.waitFor(() => expect(hass.unsubscribed).toHaveLength(1))
  })

  it('warns before unload only for edits the browser is not keeping', async () => {
    await connect(fakeHass(async () => DISPLAYS))
    const unload = () => {
      const event = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(event)
      return event.defaultPrevented
    }
    mounted.handle!.getStatus.mockReturnValue({ lastEditAt: 1, persisted: true })
    expect(unload()).toBe(false)
    mounted.handle!.getStatus.mockReturnValue({ lastEditAt: 1, persisted: false })
    expect(unload()).toBe(true)
  })

  it('shows the menu button when Home Assistant hides its sidebar', async () => {
    const hass = fakeHass(async () => DISPLAYS)
    const panel = await connect(hass)
    const topbar = panel.shadowRoot!.querySelector<HTMLElement>('.topbar')!
    expect(topbar.hidden).toBe(true)
    panel.hass = { ...hass, dockedSidebar: 'always_hidden' }
    expect(topbar.hidden).toBe(false)
    panel.hass = { ...hass, dockedSidebar: 'docked' }
    expect(topbar.hidden).toBe(true)
  })


  it('mounts at once with a visible wait while the confirmed subscription has sent no list yet', async () => {
    const hass = fakeHass(async () => NO_EVENT)
    const panel = await connect(hass)
    expect(mounted.options!.targets).toEqual([])
    const notice = panel.shadowRoot!.querySelector<HTMLElement>('.notice')!
    expect(notice.hidden).toBe(false)
    expect(notice.textContent).toMatch(/Waiting for the OpenDisplay displays/)
    hass.emitDisplays(DISPLAYS)
    expect(targetIds(mounted.handle!.setTargets.mock.calls.at(-1)![0])).toEqual(['dev1'])
    expect(notice.hidden).toBe(true)
  })

  it('mounts and shows the error when the first list reports one', async () => {
    const hass = fakeHass(async () => ({ displays: [], www_dir: '/config/www', error: "OpenDisplay entry 'X' cannot be shown: ValueError" }))
    const panel = await connect(hass)
    expect(mounted.options!.targets).toEqual([])
    const banner = panel.shadowRoot!.querySelector<HTMLElement>('.error')!
    expect(banner.hidden).toBe(false)
    expect(banner.textContent).toContain("entry 'X' cannot be shown")
  })

  it('subscribes again after a refusal once Home Assistant loads another integration, not on every update', async () => {
    let refuse = true
    const hass = fakeHass(async () => {
      if (refuse) throw { code: 'not_loaded', message: 'Visual Designer for OpenDisplay is not set up' }
      return DISPLAYS
    })
    const panel = await connect(hass)
    const banner = panel.shadowRoot!.querySelector<HTMLElement>('.error')!
    await vi.waitFor(() => expect(banner.textContent).toContain('not set up'))
    refuse = false
    panel.hass = { ...hass, states: { ...hass.states } }
    await Promise.resolve()
    expect(hass.connection.subscribeMessage).toHaveBeenCalledTimes(1)
    panel.hass = { ...hass, config: { components: ['opendisplay', 'odl_designer'] } }
    await vi.waitFor(() => expect(hass.connection.subscribeMessage).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(targetIds(mounted.handle!.setTargets.mock.calls.at(-1)?.[0] ?? [])).toEqual(['dev1']))
    expect(banner.hidden).toBe(true)
  })
})
