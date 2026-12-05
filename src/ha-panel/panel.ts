/**
 * `<odl-designer-panel>`: the Home Assistant sidebar panel of the ODL
 * Designer companion integration (ADR-019). Home Assistant vocabulary lives
 * here and in `custom_components/odl_designer/`, never in `src/embed/`.
 *
 * Data in: displays from the companion's `odl_designer/displays` command,
 * states and theme from `hass`. Intent out: `renderPreview` posts to the
 * companion's own render endpoint (it never touches a stock entity or
 * device); the `send` action calls the public `opendisplay.drawcustom`.
 *
 * Built by `vite.ha.config.ts`; the designer library is NOT bundled in — the
 * `../embed/index.ts` import becomes `./odl-drawcustom-designer.js`, the
 * library build that ships next to this module.
 */
import { parse } from 'yaml'
import type {
  HostAction,
  HostActionContext,
  HostDisplaySpec,
  HostPreviewContext,
  MountHandle,
} from '../embed/index.ts'
import { mount } from '../embed/index.ts'
import { assetRequestUrl } from './assetRequest.ts'
import { HA_DEMO } from './demo.ts'
import { actionYaml, renderRequestBody, SEND_DOMAIN, SEND_SERVICE, sendCallData } from './drawcustomRequest.ts'
import {
  collectStates,
  DISPLAYS_COMMAND,
  type DisplaysResult,
  errorMessage,
  type HomeAssistant,
  targetsFrom,
  themeOf,
} from './hostData.ts'
import { containKeyEvents } from './keyContainment.ts'
import { haTemplateRenderer, prerenderElements } from './templatePrerender.ts'

export const PANEL_TAG = 'odl-designer-panel'
export const RENDER_URL = '/api/odl_designer/render'
/**
 * The designer's browser store for this panel (`MountOptions.persistence`):
 * IndexedDB is per origin, so this is per Home Assistant instance and browser.
 */
export const PERSISTENCE_KEY = 'home-assistant-panel'
/** What Home Assistant's own `ha-menu-button` fires to open the sidebar. */
export const TOGGLE_MENU_EVENT = 'hass-toggle-menu'

const MENU_ICON =
  '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path fill="currentColor" d="M3,6H21V8H3V6M3,11H21V13H3V11M3,16H21V18H3V16Z"/></svg>'

const CSS = `
:host{display:block;position:relative;height:100vh;height:100dvh;overflow:hidden;box-sizing:border-box;font-family:var(--ha-font-family-body,system-ui,sans-serif);color:var(--primary-text-color,#1c1917);background:var(--primary-background-color,#fafaf9)}
.host{display:flex;flex-direction:column;width:100%;height:100%;min-height:0;min-width:0;overflow:hidden}
.mount{flex:1 1 0;min-height:0;min-width:0;position:relative;overflow:hidden}
.mount>*{width:100%!important;height:100%!important;max-width:none!important;box-sizing:border-box}
.error{padding:12px 16px;color:var(--error-color,#db4437);border-bottom:1px solid var(--error-color,#db4437)}
.error[hidden]{display:none}
.topbar{display:flex;align-items:center;gap:8px;height:48px;padding:0 4px;flex:0 0 auto;border-bottom:1px solid var(--divider-color,#e7e5e4);background:var(--app-header-background-color,var(--primary-background-color,#fafaf9));color:var(--app-header-text-color,var(--primary-text-color,#1c1917));font-size:20px}
.topbar[hidden]{display:none}
.menu{display:inline-flex;align-items:center;justify-content:center;width:40px;height:40px;border:0;border-radius:50%;background:transparent;color:inherit;cursor:pointer}
.menu:focus-visible{outline:2px solid var(--primary-color,#03a9f4)}
`

/** YAML 1.2 core schema, so a key `y` stays a key (1.1 would booleanize it). */
export function parsePayload(text: string): unknown[] {
  const doc: unknown = parse(String(text || '').trim() || '[]', { schema: 'core' })
  if (!Array.isArray(doc)) throw new Error('Payload must be a YAML list')
  return doc
}

const SEND_ACTION = 'send'
const COPY_ACTION = 'copy-action'
const HOST_DATA_DEBOUNCE_MS = 250
const HOST_DATA_MAX_WAIT_MS = 1000

export class OdlDesignerPanel extends HTMLElement {
  private _hass: HomeAssistant | null = null
  private _narrow = false
  private handle: MountHandle | null = null
  private pushTimer: ReturnType<typeof setTimeout> | null = null
  private pushBurstStartedAt = 0
  // The device registry object the shown displays were read for: set only
  // once a read succeeds, so a failed read is retried on the next update.
  private lastDevices: unknown = undefined
  // The registry object a read is in flight for, and that read's number:
  // only the newest read may land; disconnecting invalidates all of them.
  private loadingDevices: unknown = undefined
  private displaysRead = 0
  private displaySpecs = new Map<string, HostDisplaySpec>()
  private wwwDir: string | null = null
  private selectedTargetId: string | null = null
  private yamlValid = true
  private yamlErrorSummary: string | undefined
  private sending = false
  private disposers: (() => void)[] = []

  set hass(value: HomeAssistant) {
    this._hass = value
    if (!this.isConnected) return
    // Debounced with a max wait: a busy instance can update `hass` faster
    // than the debounce forever.
    const now = Date.now()
    if (this.pushTimer === null) this.pushBurstStartedAt = now
    else clearTimeout(this.pushTimer)
    const delay = Math.min(HOST_DATA_DEBOUNCE_MS, Math.max(0, HOST_DATA_MAX_WAIT_MS - (now - this.pushBurstStartedAt)))
    this.pushTimer = setTimeout(() => {
      this.pushTimer = null
      void this.pushHostData()
    }, delay)
  }

  get hass(): HomeAssistant | null {
    return this._hass
  }

  /**
   * Home Assistant sets this on phone-width layouts, where it hides its
   * sidebar: then the panel shows the same menu button HA's own panels do.
   */
  set narrow(value: boolean) {
    this._narrow = Boolean(value)
    const topbar = this.shadowRoot?.querySelector<HTMLElement>('.topbar')
    if (topbar) topbar.hidden = !this._narrow
  }

  get narrow(): boolean {
    return this._narrow
  }

  connectedCallback(): void {
    const root = this.shadowRoot ?? this.attachShadow({ mode: 'open' })
    if (!root.querySelector('.host')) {
      root.innerHTML =
        `<style>${CSS}</style><div class="host">` +
        `<div class="topbar" hidden><button class="menu" type="button" aria-label="Open the Home Assistant sidebar">${MENU_ICON}</button><span>ODL Designer</span></div>` +
        `<div class="error" hidden></div><div class="mount"></div></div>`
      root.querySelector('.menu')!.addEventListener('click', () => {
        this.dispatchEvent(new Event(TOGGLE_MENU_EVENT, { bubbles: true, composed: true }))
      })
    }
    this.narrow = this._narrow
    this.disposers.push(containKeyEvents(this), this.flushOnPageHide())
    void this.mountDesigner()
  }

  disconnectedCallback(): void {
    if (this.pushTimer !== null) clearTimeout(this.pushTimer)
    this.pushTimer = null
    for (const dispose of this.disposers.splice(0)) dispose()
    this.handle?.destroy()
    this.handle = null
    this.lastDevices = undefined
    this.loadingDevices = undefined
    this.displaysRead++
    this.selectedTargetId = null
    this.yamlValid = true
    this.yamlErrorSummary = undefined
    this.sending = false
  }

  /**
   * A reload or tab close is no destroy(): the designer's debounced write of
   * the last edit would be lost. Unmounting on `pagehide` flushes it; a page
   * restored from the back/forward cache mounts again from the kept design.
   */
  private flushOnPageHide(): () => void {
    const hide = () => {
      this.handle?.destroy()
      this.handle = null
    }
    const show = (event: PageTransitionEvent) => {
      if (event.persisted && this.isConnected) void this.mountDesigner()
    }
    window.addEventListener('pagehide', hide)
    window.addEventListener('pageshow', show)
    return () => {
      window.removeEventListener('pagehide', hide)
      window.removeEventListener('pageshow', show)
    }
  }

  private showError(message: string | null): void {
    const el = this.shadowRoot?.querySelector<HTMLElement>('.error')
    if (!el) return
    el.textContent = message ?? ''
    el.hidden = message === null
  }

  private notify(message: string): void {
    this.dispatchEvent(new CustomEvent('hass-notification', { detail: { message }, bubbles: true, composed: true }))
  }

  /** The displays the companion reports; on failure the reason stays visible in the panel. */
  private async loadDisplays(): Promise<DisplaysResult | null> {
    const hass = this._hass
    if (!hass) return null
    const devices = hass.devices
    const read = ++this.displaysRead
    this.loadingDevices = devices
    const current = () => read === this.displaysRead
    try {
      const result = await hass.callWS<DisplaysResult>({ type: DISPLAYS_COMMAND })
      if (!current()) return null
      this.lastDevices = devices
      this.loadingDevices = undefined
      this.showError(null)
      this.wwwDir = result.www_dir
      this.displaySpecs = new Map(result.displays.map((d) => [d.id, d.display]))
      this.pushActions()
      return result
    } catch (err) {
      if (!current()) return null
      this.loadingDevices = undefined
      this.showError(`ODL Designer cannot read the OpenDisplay displays: ${errorMessage(err)}`)
      return null
    }
  }

  private actions(): HostAction[] {
    const copySupported = window.isSecureContext && Boolean(navigator.clipboard?.writeText)
    const blocked = !this.yamlValid
      ? `Fix the YAML errors first${this.yamlErrorSummary ? `: ${this.yamlErrorSummary}` : ''}`
      : !this.selectedTargetId
        ? 'No display selected'
        : !this.displaySpecs.has(this.selectedTargetId)
          ? 'This display’s description is not loaded; reload the page'
          : undefined
    return [
      {
        id: COPY_ACTION,
        label: 'Copy action YAML',
        icon: 'content-copy',
        disabledReason: !copySupported
          ? 'Copying needs a secure (HTTPS) connection to Home Assistant'
          : blocked,
      },
      {
        id: SEND_ACTION,
        label: 'Send to display',
        icon: 'send',
        severity: 'caution',
        disabledReason: this.sending ? 'Sending…' : blocked,
      },
    ]
  }

  private pushActions(): void {
    this.handle?.setActions(this.actions())
  }

  private async mountDesigner(): Promise<void> {
    const mountEl = this.shadowRoot?.querySelector<HTMLElement>('.mount')
    if (this.handle || !mountEl) return
    const displays = await this.loadDisplays()
    if (this.handle || !this.isConnected) return
    try {
      this.handle = mount(mountEl, {
        payload: '[]\n',
        // Sidebar navigation destroys this element: the work must outlive it.
        persistence: { key: PERSISTENCE_KEY },
        demo: HA_DEMO,
        states: collectStates(this._hass),
        theme: themeOf(this._hass),
        targets: displays ? targetsFrom(displays) : [],
        onTargetSelected: (targetId) => {
          this.selectedTargetId = targetId
          this.pushActions()
        },
        actions: this.actions(),
        onAction: (id, payload, context) => {
          if (id === SEND_ACTION) void this.send(payload, context)
          if (id === COPY_ACTION) void this.copyAction(payload, context)
        },
        renderPreview: (payload, context) => this.renderPreview(payload, context),
        resolveAsset: (kind, name) => this.resolveAsset(kind, name),
        // Uploads would land in this browser only and fail on send: the
        // server reads assets from HA's own directories.
        hostOwnsAssets: {
          hint: 'Put images under /config/www (reference them as /local/…) or /media, and fonts in /config/www/fonts or /config/media/fonts.',
        },
        onStatusChange: (status) => {
          this.yamlValid = status.yamlValid
          this.yamlErrorSummary = status.yamlErrorSummary
          this.pushActions()
        },
      })
    } catch (err) {
      this.showError(`Failed to load the designer: ${errorMessage(err)}`)
    }
  }

  private async pushHostData(): Promise<void> {
    const handle = this.handle
    if (!handle) return
    handle.setTheme(themeOf(this._hass))
    handle.setStates(collectStates(this._hass))
    // The device registry object is replaced on every registry change:
    // re-read the displays only then, not on every state change.
    const devices = this._hass?.devices
    if (devices !== this.lastDevices && devices !== this.loadingDevices) {
      const displays = await this.loadDisplays()
      if (displays && this.handle === handle) handle.setTargets(targetsFrom(displays))
    }
  }

  private prerender(elements: unknown[], variables: Readonly<Record<string, unknown>>): Promise<unknown[]> {
    const connection = this._hass?.connection
    if (!connection) throw new Error('Home Assistant connection unavailable')
    return prerenderElements(elements, variables, haTemplateRenderer(connection))
  }

  private async prepareSend(payloadYaml: string, context: HostActionContext) {
    const targetId = context.targetId
    if (!targetId) throw new Error('Select a display first')
    if (this.wwwDir === null) throw new Error('The OpenDisplay displays are not loaded')
    const elements = parsePayload(payloadYaml)
    if (!elements.length) throw new Error('Nothing to send — add elements first')
    const rendered = await this.prerender(elements, context.variables)
    return sendCallData(rendered, this.displaySpecs.get(targetId), { ...context, targetId }, this.wwwDir)
  }

  private async send(payloadYaml: string, context: HostActionContext): Promise<void> {
    const hass = this._hass
    if (!hass || this.sending) return
    this.sending = true
    this.pushActions()
    try {
      const data = await this.prepareSend(payloadYaml, context)
      await hass.callService(SEND_DOMAIN, SEND_SERVICE, { ...data }, { device_id: data.device_id })
      this.notify(`Sent ${data.payload.length} element(s) at ${new Date().toLocaleTimeString()}`)
    } catch (err) {
      this.notify(`Send failed: ${errorMessage(err)}`)
    } finally {
      this.sending = false
      this.pushActions()
    }
  }

  private async copyAction(payloadYaml: string, context: HostActionContext): Promise<void> {
    try {
      const data = await this.prepareSend(payloadYaml, context)
      await navigator.clipboard.writeText(actionYaml(data))
      this.notify('Copied the opendisplay.drawcustom action YAML')
    } catch (err) {
      this.notify(`Copy failed: ${errorMessage(err)}`)
    }
  }

  private async renderPreview(payloadYaml: string, context: HostPreviewContext): Promise<Blob> {
    const hass = this._hass
    if (!hass) throw new Error('Home Assistant connection unavailable')
    const elements = await this.prerender(parsePayload(payloadYaml), context.variables)
    const body = renderRequestBody(elements, context.targetId ? this.displaySpecs.get(context.targetId) : undefined, context)
    const res = await hass.fetchWithAuth(RENDER_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!res.ok) {
      let message = `HTTP ${res.status}`
      try {
        const answer = (await res.json()) as { message?: string }
        if (answer?.message) message = answer.message
      } catch {
        // not JSON: keep the status
      }
      throw new Error(`Render failed: ${message}`)
    }
    return await res.blob()
  }

  /** `null` for every failure: the seam's documented "not supplied" outcome. */
  private async resolveAsset(kind: string, name: string): Promise<Blob | null> {
    const url = assetRequestUrl(kind, name)
    if (url === null || !this._hass) return null
    try {
      const res = await this._hass.fetchWithAuth(url)
      return res.ok ? await res.blob() : null
    } catch {
      return null
    }
  }
}

if (!customElements.get(PANEL_TAG)) customElements.define(PANEL_TAG, OdlDesignerPanel)
