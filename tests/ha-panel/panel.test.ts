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
      getStatus: vi.fn(() => ({ lastEditAt: null })),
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

function fakeHass(displays: () => Promise<unknown>) {
  return {
    states: { 'sun.sun': { state: 'above_horizon', attributes: { friendly_name: 'Sun' } } },
    devices: {},
    themes: { darkMode: true },
    callWS: vi.fn(displays),
    callService: vi.fn(async () => ({})),
    fetchWithAuth: vi.fn(async () => new Response(new Blob(['png']), { status: 200 })),
    connection: {
      subscribeMessage: vi.fn(async (cb: (event: unknown) => void, message: Record<string, unknown>) => {
        const variables = message.variables as Record<string, unknown>
        cb({ result: String(message.template).includes('color') ? variables.color : message.template })
        return () => {}
      }),
    },
  }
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
    expect(hass.callWS).toHaveBeenCalledWith({ type: 'odl_designer/displays' })
    const options = mounted.options!
    expect(options.targets).toEqual([{ id: 'dev1', label: 'Kitchen', display: SPEC }])
    expect(options.states).toMatchObject({ 'sun.sun': { state: 'above_horizon', name: 'Sun' } })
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
    const toggled = vi.fn()
    document.addEventListener('hass-toggle-menu', toggled)
    panel.shadowRoot!.querySelector<HTMLButtonElement>('.menu')!.click()
    document.removeEventListener('hass-toggle-menu', toggled)
    expect(toggled).toHaveBeenCalledTimes(1)
    panel.narrow = false
    expect(topbar.hidden).toBe(true)
  })
  it('retries the displays after a failed read even if the device registry did not change', async () => {
    let fail = true
    const hass = fakeHass(async () => {
      if (fail) throw { code: 'unknown_error', message: 'connection lost' }
      return DISPLAYS
    })
    const panel = (await connect(hass)) as HTMLElement & { hass: unknown }
    expect(mounted.options!.targets).toEqual([])
    fail = false
    vi.useFakeTimers()
    try {
      panel.hass = { ...hass } // same `devices` object: the registry did not change
      await vi.advanceTimersByTimeAsync(1000)
    } finally {
      vi.useRealTimers()
    }
    expect(hass.callWS).toHaveBeenCalledTimes(2)
    expect(targetIds(mounted.handle!.setTargets.mock.lastCall?.[0])).toEqual(['dev1'])
    expect(panel.shadowRoot!.querySelector<HTMLElement>('.error')!.hidden).toBe(true)
  })

  it('never lets an older displays answer overwrite a newer one', async () => {
    const answers: ((value: unknown) => void)[] = []
    let first = true
    const hass = fakeHass(() => {
      if (first) {
        first = false
        return Promise.resolve(DISPLAYS)
      }
      return new Promise((resolve) => answers.push(resolve))
    })
    const panel = (await connect(hass)) as HTMLElement & { hass: unknown }
    vi.useFakeTimers()
    try {
      panel.hass = { ...hass, devices: { older: true } }
      await vi.advanceTimersByTimeAsync(1000)
      panel.hass = { ...hass, devices: { newer: true } }
      await vi.advanceTimersByTimeAsync(1000)
    } finally {
      vi.useRealTimers()
    }
    expect(answers).toHaveLength(2)
    const newer = { displays: [{ id: 'dev2', label: 'Hall', display: SPEC }], www_dir: '/config/www' }
    answers[1]!(newer)
    await Promise.resolve()
    await Promise.resolve()
    answers[0]!(DISPLAYS)
    await Promise.resolve()
    await Promise.resolve()
    const pushed = mounted.handle!.setTargets.mock.calls.map(([targets]) => targetIds(targets))
    expect(pushed).toEqual([['dev2']])
    mounted.options!.onTargetSelected!('dev2')
    const send = mounted.handle!.setActions.mock.lastCall?.[0].find((a: { id: string }) => a.id === 'send')
    expect(send.disabledReason).toBeUndefined()
  })
})
