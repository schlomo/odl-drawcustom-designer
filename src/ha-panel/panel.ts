/**
 * `<odl-designer-panel>`: the Home Assistant sidebar panel of the Visual
 * Designer for OpenDisplay companion integration (ADR-019). Home Assistant vocabulary lives
 * here and in `custom_components/odl_designer/`, never in `src/embed/`.
 *
 * Data in: displays from the companion's `odl_designer/subscribe_displays`
 * subscription (pushed again whenever a stock entry loads, unloads or changes;
 * made anew by the panel itself whenever Home Assistant's connection comes back),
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
  type DisplaysResult,
  SUBSCRIBE_DISPLAYS,
  errorMessage,
  type HomeAssistant,
  devicePageUrl,
  targetsFrom,
  themeOf,
} from './hostData.ts'
import { containKeyEvents } from './keyContainment.ts'
import { installUnsavedWorkWarning } from './unsavedWork.ts'
import { haTemplateRenderer, prerenderElements, type ReconnectingConnection } from './templatePrerender.ts'

export const PANEL_TAG = 'odl-designer-panel'
const PANEL_TITLE = 'Visual Designer'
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
.notice{white-space:pre-line;padding:12px 16px;color:var(--secondary-text-color,#57534e);border-bottom:1px solid var(--divider-color,#e7e5e4)}
.notice[hidden]{display:none}
.topbar{display:flex;align-items:center;gap:8px;box-sizing:border-box;height:calc(48px + var(--safe-area-inset-top,env(safe-area-inset-top,0px)));padding:var(--safe-area-inset-top,env(safe-area-inset-top,0px)) 4px 0;flex:0 0 auto;border-bottom:1px solid var(--divider-color,#e7e5e4);background:var(--app-header-background-color,var(--primary-background-color,#fafaf9));color:var(--app-header-text-color,var(--primary-text-color,#1c1917));font-size:20px}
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
const UNAVAILABLE_SEND_REASON = 'This display is not available now'
/** The reason is beside the display picker, and only there. */
const NO_PREVIEW_WHILE_UNAVAILABLE = 'No display preview while this display is unavailable'
const COPY_ACTION = 'copy-action'
const HOST_DATA_DEBOUNCE_MS = 250
const HOST_DATA_MAX_WAIT_MS = 1000

export class OdlDesignerPanel extends HTMLElement {
  private _hass: HomeAssistant | null = null
  private _narrow = false
  private handle: MountHandle | null = null
  private pushTimer: ReturnType<typeof setTimeout> | null = null
  private pushBurstStartedAt = 0
  // One number per connection: whatever a previous connection subscribed or
  // awaited carries an older number and must not land.
  private session = 0
  private subscription: Promise<(() => unknown) | null> | null = null
  // The connection whose `ready` (it is up again) the panel listens to.
  private watched: ReconnectingConnection | null = null
  // After a refused subscription: the `hass` it was refused under. It is
  // retried once Home Assistant's config or connection is a new object (an
  // integration loaded, a reconnect) — never per state update, never by timer.
  private refusedUnder: { config: unknown; connection: unknown } | null = null
  // The newest displays event of this connection; `null` before the first.
  private displays: DisplaysResult | null = null
  private displaySpecs = new Map<string, HostDisplaySpec>()
  // The displays OpenDisplay cannot send to now. Why is the designer's to
  // show, beside its display picker; here it only stops the send.
  private unavailable = new Set<string>()
  /** OpenDisplay has not set these up: the companion renders no preview of them. */
  private notSetUp = new Set<string>()
  private wwwDir: string | null = null
  private selectedTargetId: string | null = null
  private yamlValid = true
  private yamlErrorSummary: string | undefined
  private sending = false
  private disposers: (() => void)[] = []

  set hass(value: HomeAssistant) {
    this._hass = value
    if (!this.isConnected) return
    this.updateMenu()
    this.subscribeDisplays()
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
    this.updateMenu()
  }

  /** Shown exactly when HA's `ha-menu-button` shows: narrow, or the sidebar set to always hidden. */
  private updateMenu(): void {
    const topbar = this.shadowRoot?.querySelector<HTMLElement>('.topbar')
    if (topbar) topbar.hidden = !(this._narrow || this._hass?.dockedSidebar === 'always_hidden')
  }

  get narrow(): boolean {
    return this._narrow
  }

  connectedCallback(): void {
    const root = this.shadowRoot ?? this.attachShadow({ mode: 'open' })
    if (!root.querySelector('.host')) {
      root.innerHTML =
        `<style>${CSS}</style><div class="host">` +
        `<div class="topbar" hidden><button class="menu" type="button" aria-label="Open the Home Assistant sidebar">${MENU_ICON}</button><span>${PANEL_TITLE}</span></div>` +
        `<div class="error" hidden></div><div class="notice" hidden></div><div class="mount"></div></div>`
      root.querySelector('.menu')!.addEventListener('click', () => {
        this.dispatchEvent(new Event(TOGGLE_MENU_EVENT, { bubbles: true, composed: true }))
      })
    }
    this.session++
    this.updateMenu()
    this.disposers.push(
      containKeyEvents(this),
      this.flushOnPageHide(),
      installUnsavedWorkWarning(window, () => this.handle),
    )
    this.subscribeDisplays()
  }

  disconnectedCallback(): void {
    if (this.pushTimer !== null) clearTimeout(this.pushTimer)
    this.pushTimer = null
    for (const dispose of this.disposers.splice(0)) dispose()
    this.handle?.destroy()
    this.handle = null
    this.session++
    void this.subscription?.then((unsubscribe) => unsubscribe?.())
    this.subscription = null
    this.watch(null)
    this.refusedUnder = null
    this.displays = null
    this.unavailable = new Set()
    this.notSetUp = new Set()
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
      if (event.persisted && this.isConnected) this.mountDesigner()
    }
    window.addEventListener('pagehide', hide)
    window.addEventListener('pageshow', show)
    return () => {
      window.removeEventListener('pagehide', hide)
      window.removeEventListener('pageshow', show)
    }
  }

  private showError(message: string | null): void {
    this.showBanner('.error', message)
  }

  private showBanner(selector: '.error' | '.notice', message: string | null): void {
    const el = this.shadowRoot?.querySelector<HTMLElement>(selector)
    if (!el) return
    el.textContent = message ?? ''
    el.hidden = message === null
  }

  /**
   * In a new tab: the design in the panel stays open and untouched. Called
   * from inside the user's click, so the browser allows the window.
   */
  private openDevice(deviceId: string): void {
    window.open(devicePageUrl(deviceId), '_blank', 'noopener')
  }

  private notify(message: string): void {
    this.dispatchEvent(new CustomEvent('hass-notification', { detail: { message }, bubbles: true, composed: true }))
  }

  /**
   * Subscribe once per connection. Whatever comes first — the first event,
   * the confirmed subscription, or its refusal — mounts the designer, so the
   * panel is never left blank: until a list arrives it says it is waiting,
   * and a refusal or an event's `error` is shown. Every event replaces the
   * target list. Events of an earlier connection are dropped, so a stale
   * answer can never mount or overwrite anything. A refused subscription is
   * tried again on a later `hass` whose config or connection changed.
   */
  private subscribeDisplays(): void {
    const hass = this._hass
    const connection = hass?.connection
    if (connection && this.isConnected) this.watch(connection)
    if (this.subscription || !hass || !connection || !this.isConnected) return
    const refused = this.refusedUnder
    if (refused && refused.config === hass.config && refused.connection === connection) return
    this.refusedUnder = null
    const session = this.session
    this.subscription = connection
      .subscribeMessage((event) => {
        if (session === this.session) this.applyDisplays(event as DisplaysResult)
      }, { type: SUBSCRIBE_DISPLAYS }, { resubscribe: false })
      .then(
        (unsubscribe) => {
          if (session !== this.session) {
            void unsubscribe()
            return null
          }
          if (!this.displays) this.showBanner('.notice', 'Waiting for the OpenDisplay displays from Home Assistant…')
          this.mountDesigner()
          return unsubscribe
        },
        (err: unknown) => {
          if (session !== this.session) return null
          this.subscription = null
          this.refusedUnder = { config: hass.config, connection }
          this.showError(`${PANEL_TITLE} cannot read the OpenDisplay displays: ${errorMessage(err)}`)
          this.mountDesigner()
          return null
        },
      )
  }

  /**
   * Home Assistant came back (a restart, a network drop): the server has
   * forgotten the subscription. The panel subscribes again itself, so a
   * refusal (the companion still starting) is shown and retried like the
   * first one. Left to the connection, a refused resubscription is dropped
   * without a word and the list on screen would never change again.
   */
  private readonly resubscribe = (): void => {
    this.session++
    this.subscription = null
    this.refusedUnder = null
    this.subscribeDisplays()
  }

  private watch(connection: ReconnectingConnection | null): void {
    if (this.watched === connection) return
    this.watched?.removeEventListener('ready', this.resubscribe)
    this.watched = connection
    connection?.addEventListener('ready', this.resubscribe)
  }

  private applyDisplays(event: DisplaysResult): void {
    this.displays = event
    this.wwwDir = event.www_dir
    this.displaySpecs = new Map(event.displays.map((d) => [d.id, d.display]))
    this.unavailable = new Set(event.displays.filter((d) => d.unavailable).map((d) => d.id))
    this.notSetUp = new Set(event.displays.filter((d) => d.set_up === false).map((d) => d.id))
    // The wait for the first list is over.
    this.showBanner('.notice', null)
    this.showError(event.error ? `${PANEL_TITLE} cannot read the OpenDisplay displays: ${event.error}` : null)
    if (this.handle) {
      this.handle.setTargets(targetsFrom(event))
      this.pushActions()
    } else {
      this.mountDesigner()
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
        disabledReason: this.sending
          ? 'Sending…'
          : (blocked ?? (this.unavailable.has(this.selectedTargetId!) ? UNAVAILABLE_SEND_REASON : undefined)),
      },
    ]
  }

  private pushActions(): void {
    this.handle?.setActions(this.actions())
  }

  private mountDesigner(): void {
    const mountEl = this.shadowRoot?.querySelector<HTMLElement>('.mount')
    if (this.handle || !mountEl || !this.isConnected) return
    const displays = this.displays
    try {
      this.handle = mount(mountEl, {
        payload: '[]\n',
        title: PANEL_TITLE,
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
        onTargetDetails: (targetId) => this.openDevice(targetId),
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
      if (context.targetId && this.unavailable.has(context.targetId)) throw new Error(UNAVAILABLE_SEND_REASON)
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
    if (context.targetId && this.notSetUp.has(context.targetId)) throw new Error(NO_PREVIEW_WHILE_UNAVAILABLE)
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
