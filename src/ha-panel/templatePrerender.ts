/**
 * Render every templated payload field with the designer's Variables before
 * the payload leaves the browser — the step HA's script engine performs for
 * an automation's `variables:` and that a directly called action lacks.
 * Each template goes through HA's own `render_template` websocket command;
 * `opendisplay.drawcustom` and the companion's render endpoint then receive
 * literal values. Send and preview call this identically, so the preview
 * shows what the display gets.
 */

/** Mirror of HA's `homeassistant.helpers.template.is_template_string`. */
export function isTemplateString(value: string): boolean {
  return value.includes('{') && (value.includes('{{') || value.includes('{%') || value.includes('{#'))
}

/** Seconds HA may spend rendering one template. */
const RENDER_TIMEOUT_SECONDS = 5
/** Client-side wait for any answer: HA's timeout plus transport slack. */
const REPLY_TIMEOUT_MS = 10_000
/** `report_errors` bypasses HA's template cache, one thread per render. */
const MAX_IN_FLIGHT = 6

export type TemplateRenderer = (template: string, variables: Readonly<Record<string, unknown>>) => Promise<unknown>

/** The slice of `hass.connection` this module uses. */
export interface SubscribeConnection {
  /**
   * By default Home Assistant's connection sends the subscription again after
   * a reconnect and tells nobody when that is refused; `resubscribe: false`
   * leaves it to the caller.
   */
  subscribeMessage(
    callback: (event: unknown) => void,
    message: Record<string, unknown>,
    options?: { resubscribe?: boolean },
  ): Promise<() => Promise<void> | void>
}

/**
 * A connection that also says when it is up again after it was lost
 * (`ready`). Whoever subscribes with `resubscribe: false` needs this, or the
 * subscription ends with the first reconnect.
 */
export interface ReconnectingConnection extends SubscribeConnection {
  addEventListener(type: 'ready', listener: () => void): void
  removeEventListener(type: 'ready', listener: () => void): void
}

function errorText(err: unknown): string {
  if (err && typeof err === 'object' && typeof (err as { message?: unknown }).message === 'string') {
    return (err as { message: string }).message
  }
  return String(err)
}

/**
 * Renderer backed by `render_template`, a SUBSCRIPTION that re-renders on
 * every state change: the first `result` resolves and the subscription is
 * dropped. `strict` turns undefined variables into errors; `report_errors`
 * delivers a failed render as an `{error}` event, which can arrive before
 * the subscribe promise settles. A reply that never comes is cut off by a
 * client timer.
 */
export function haTemplateRenderer(
  connection: SubscribeConnection,
  { replyTimeoutMs = REPLY_TIMEOUT_MS }: { replyTimeoutMs?: number } = {},
): TemplateRenderer {
  return (template, variables) =>
    new Promise((resolve, reject) => {
      let settled = false
      let unsubscribe: (() => Promise<void> | void) | null = null
      const dropSubscription = () => {
        if (!unsubscribe) return
        const unsub = unsubscribe
        unsubscribe = null
        Promise.resolve()
          .then(unsub)
          .catch(() => {})
      }
      const finish = (settle: (value: never) => void, value: unknown) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        settle(value as never)
        dropSubscription()
      }
      const timer = setTimeout(
        () =>
          finish(reject, new Error(`Home Assistant did not answer the template render within ${replyTimeoutMs / 1000}s`)),
        replyTimeoutMs,
      )
      connection
        .subscribeMessage(
          (event) => {
            if (event && typeof event === 'object' && 'error' in event) {
              finish(reject, new Error(String((event as { error: unknown }).error)))
            } else {
              finish(resolve, (event as { result?: unknown } | null)?.result)
            }
          },
          {
            type: 'render_template',
            template,
            variables,
            strict: true,
            report_errors: true,
            timeout: RENDER_TIMEOUT_SECONDS,
          },
        )
        .then(
          (unsub) => {
            unsubscribe = unsub
            if (settled) dropSubscription()
          },
          (err: unknown) => finish(reject, err instanceof Error ? err : new Error(errorText(err))),
        )
    })
}

/** Walk like HA's `render_complex`; `onLeaf` replaces each templated string leaf. */
function walk(value: unknown, path: string, onLeaf: (path: string, template: string) => unknown): unknown {
  if (typeof value === 'string') return isTemplateString(value) ? onLeaf(path, value) : value
  if (Array.isArray(value)) return value.map((item, i) => walk(item, `${path}[${i}]`, onLeaf))
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, walk(item, path ? `${path}.${key}` : key, onLeaf)]),
    )
  }
  return value
}

type Outcome = { value: unknown; error?: undefined } | { value?: undefined; error: unknown }

async function renderAll(
  templates: string[],
  variables: Readonly<Record<string, unknown>>,
  render: TemplateRenderer,
  maxInFlight: number,
): Promise<Map<string, Outcome>> {
  const results = new Map<string, Outcome>()
  const queue = [...templates]
  const worker = async () => {
    for (let template = queue.shift(); template !== undefined; template = queue.shift()) {
      try {
        results.set(template, { value: await render(template, variables) })
      } catch (error) {
        results.set(template, { error })
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(maxInFlight, templates.length) }, worker))
  return results
}

function elementType(element: unknown): string {
  if (element && typeof element === 'object' && !Array.isArray(element)) {
    return String((element as { type?: unknown }).type ?? '?')
  }
  return '?'
}

/**
 * A new elements array with every templated string leaf replaced by its
 * rendered value. Identical templates render once. Every template renders
 * before any verdict; the FIRST failure in document order rejects, naming
 * element index, type and field — no half-rendered payload ever reaches HA.
 * A result that still contains template syntax is refused too.
 */
export async function prerenderElements(
  elements: unknown[],
  variables: Readonly<Record<string, unknown>>,
  render: TemplateRenderer,
  { maxInFlight = MAX_IN_FLIGHT }: { maxInFlight?: number } = {},
): Promise<unknown[]> {
  const templates = new Set<string>()
  for (const element of elements) {
    walk(element, '', (_path, template) => {
      templates.add(template)
    })
  }
  const results = await renderAll([...templates], variables, render, maxInFlight)
  return elements.map((element, index) =>
    walk(element, '', (path, template) => {
      const where = `Element ${index} (type '${elementType(element)}') field '${path}'`
      const outcome = results.get(template) as Outcome
      if (outcome.error !== undefined) throw new Error(`${where} has an invalid template: ${errorText(outcome.error)}`)
      if (typeof outcome.value === 'string' && isTemplateString(outcome.value)) {
        throw new Error(`${where} rendered to a value that still contains template syntax: ${JSON.stringify(outcome.value)}`)
      }
      return outcome.value
    }),
  )
}
