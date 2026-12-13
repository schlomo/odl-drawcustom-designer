/**
 * Home Assistant's frontend `hass` object, reduced to what the panel reads,
 * and the pure translations from it into designer pushes.
 */
import type { EmbedTheme, HostDisplaySpec, HostStates, HostTarget } from '../embed/index.ts'
import type { SubscribeConnection } from './templatePrerender.ts'

export interface HassStateObject {
  state?: unknown
  attributes?: Record<string, unknown>
}

export interface HomeAssistant {
  states?: Record<string, HassStateObject | undefined>
  /** HA hides its sidebar on narrow layouts and when the user set "always hidden". */
  dockedSidebar?: 'docked' | 'always_hidden' | 'auto'
  themes?: { darkMode?: unknown }
  /** Replaced by Home Assistant whenever its configuration (e.g. the loaded integrations) changes. */
  config?: unknown
  connection?: SubscribeConnection
  callWS<T>(message: Record<string, unknown>): Promise<T>
  callService(
    domain: string,
    service: string,
    data: Record<string, unknown>,
    target?: Record<string, unknown>,
  ): Promise<unknown>
  fetchWithAuth(path: string, init?: RequestInit): Promise<Response>
}

/**
 * One event of the companion's `odl_designer/subscribe_displays`
 * subscription: the current displays, or why there are none (`error`).
 */
export interface DisplaysResult {
  displays: { id: string; label: string; display: HostDisplaySpec }[]
  www_dir: string
  error?: string | null
}

export const SUBSCRIBE_DISPLAYS = 'odl_designer/subscribe_displays'

export function targetsFrom(result: DisplaysResult): HostTarget[] {
  return result.displays.map(({ id, label, display }) => ({ id, label, display }))
}

/** Host state catalog; `friendly_name` becomes the display name. */
export function collectStates(hass: HomeAssistant | null): HostStates {
  const out: HostStates = {}
  for (const [entityId, st] of Object.entries(hass?.states ?? {})) {
    if (!st || typeof st !== 'object') continue
    const attributes = st.attributes && typeof st.attributes === 'object' ? { ...st.attributes } : undefined
    const name = typeof attributes?.friendly_name === 'string' ? attributes.friendly_name.trim() : ''
    out[entityId] = {
      state: String(st.state ?? ''),
      ...(attributes ? { attributes } : {}),
      ...(name ? { name } : {}),
    }
  }
  return out
}

/** HA's own resolved dark-mode choice; the OS preference only when HA has none. */
export function themeOf(hass: HomeAssistant | null): EmbedTheme {
  const darkMode = hass?.themes?.darkMode
  if (typeof darkMode === 'boolean') return darkMode ? 'dark' : 'light'
  const dark = typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches
  return dark ? 'dark' : 'light'
}

export function errorMessage(err: unknown): string {
  if (!err || typeof err !== 'object') return String(err)
  const message = (err as { message?: unknown }).message
  const body = (err as { body?: { message?: unknown } }).body
  const bodyMessage = body && typeof body === 'object' && body.message ? String(body.message) : ''
  return [typeof message === 'string' ? message : '', bodyMessage].filter(Boolean).join(' — ') || 'Error'
}
