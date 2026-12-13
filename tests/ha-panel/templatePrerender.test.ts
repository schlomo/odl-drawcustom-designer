import { describe, expect, it, vi } from 'vitest'
import {
  haTemplateRenderer,
  isTemplateString,
  prerenderElements,
  type SubscribeConnection,
  type TemplateRenderer,
} from '../../src/ha-panel/templatePrerender'

/** A render_template stand-in: `{{ name }}` → variables[name]; `boom` errors. */
const fakeRender: TemplateRenderer = async (template, variables) => {
  if (template.includes('boom')) throw new Error('UndefinedError: boom')
  const name = /\{\{\s*(\w+)\s*\}\}/.exec(template)?.[1] ?? ''
  return variables[name]
}

describe('isTemplateString', () => {
  it('mirrors HA: {{, {% or {#', () => {
    expect(['{{ x }}', '{% if %}', '{# c #}'].every(isTemplateString)).toBe(true)
    expect(['{x}', 'plain', '}}'].some(isTemplateString)).toBe(false)
  })
})

describe('prerenderElements', () => {
  it('renders every templated leaf with the variables, natively typed, and leaves the rest', async () => {
    const out = await prerenderElements(
      [{ type: 'circle', fill: '{{ color }}', visible: '{{ alert }}', points: [[1, '{{ n }}']], x: 3 }],
      { color: 'red', alert: false, n: 5 },
      fakeRender,
    )
    expect(out).toEqual([{ type: 'circle', fill: 'red', visible: false, points: [[1, 5]], x: 3 }])
  })

  it('renders identical templates once and never more than maxInFlight at a time', async () => {
    let inFlight = 0
    let peak = 0
    const render = vi.fn<TemplateRenderer>(async (template) => {
      peak = Math.max(peak, ++inFlight)
      await new Promise((resolve) => setTimeout(resolve, 1))
      inFlight--
      return template.length
    })
    const elements = Array.from({ length: 10 }, (_, i) => ({ type: 'text', value: `{{ v${i} }}`, again: `{{ v${i} }}` }))
    await prerenderElements(elements, {}, render, { maxInFlight: 3 })
    expect(render).toHaveBeenCalledTimes(10)
    expect(peak).toBe(3)
  })

  it('rejects naming element index, type and field path of the first failure in document order', async () => {
    await expect(
      prerenderElements([{ type: 'text', value: 'ok' }, { type: 'icon', style: { color: '{{ boom }}' } }], {}, fakeRender),
    ).rejects.toThrow("Element 1 (type 'icon') field 'style.color' has an invalid template: UndefinedError: boom")
  })

  it('refuses a result that is itself a template (it would be rendered twice)', async () => {
    await expect(prerenderElements([{ type: 'text', value: '{{ t }}' }], { t: '{{ x }}' }, fakeRender)).rejects.toThrow(
      'still contains template syntax',
    )
  })
})

describe('haTemplateRenderer', () => {
  function connection(answer: (callback: (event: unknown) => void) => void) {
    const unsubscribe = vi.fn()
    const conn: SubscribeConnection & { sent: Record<string, unknown>[] } = {
      sent: [],
      subscribeMessage: (callback, message) => {
        conn.sent.push(message)
        answer(callback)
        return Promise.resolve(unsubscribe)
      },
    }
    return { conn, unsubscribe }
  }

  it('sends a strict render_template with the variables, takes the first result and unsubscribes', async () => {
    const { conn, unsubscribe } = connection((cb) => cb({ result: 42 }))
    await expect(haTemplateRenderer(conn)('{{ x }}', { x: 42 })).resolves.toBe(42)
    expect(conn.sent[0]).toMatchObject({ type: 'render_template', template: '{{ x }}', variables: { x: 42 }, strict: true, report_errors: true })
    await vi.waitFor(() => expect(unsubscribe).toHaveBeenCalledOnce())
  })

  it('turns an error event into a rejection and a silent socket into a timeout', async () => {
    const failing = connection((cb) => cb({ error: 'UndefinedError: x', level: 'ERROR' }))
    await expect(haTemplateRenderer(failing.conn)('{{ x }}', {})).rejects.toThrow('UndefinedError: x')
    const silent = connection(() => {})
    await expect(haTemplateRenderer(silent.conn, { replyTimeoutMs: 20 })('{{ x }}', {})).rejects.toThrow('did not answer')
  })
})
