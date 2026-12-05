/**
 * The two drawcustom-shaped requests the panel builds — the companion's
 * preview render body and the `opendisplay.drawcustom` service data — from
 * ONE source: the live designer context handed to the callback that asks.
 * Preview and send therefore derive `dither`/`rotate` identically; nothing
 * is remembered between callbacks.
 */
import { stringify } from 'yaml'
import type { HostDisplaySpec, HostDisplayGeometry, HostRenderOptions } from '../embed/index.ts'
import { expandPayloadImages } from './localPaths.ts'
import { rotateDeltaFor } from './rotation.ts'

export const SEND_DOMAIN = 'opendisplay'
export const SEND_SERVICE = 'drawcustom'

/** What the panel reads off `HostActionContext` / `HostPreviewContext`. */
export interface RequestContext {
  readonly targetId?: string | null
  readonly display: HostDisplayGeometry
  readonly render: HostRenderOptions
}

/**
 * The designer's numeric dither (`0` flat, `1`/`2` ordered halftone) as a
 * drawcustom dither NAME — since stock 4.0 the service accepts names only.
 */
export function ditherName(dither: number): 'none' | 'ordered' {
  return dither === 0 ? 'none' : 'ordered'
}

export interface RenderRequestBody {
  device_id?: string
  display?: { width: number; height: number }
  payload: unknown[]
  background: 'white'
  dither: string
  rotate: number
}

/**
 * Body for `POST /api/odl_designer/render`. The Virtual display (no
 * `targetId`) has no device: its geometry is already the final orientation,
 * so `rotate` is 0.
 */
export function renderRequestBody(
  elements: unknown[],
  displaySpec: HostDisplaySpec | undefined,
  context: RequestContext,
): RenderRequestBody {
  const common = { payload: elements, background: 'white' as const, dither: ditherName(context.render.dither) }
  if (!context.targetId) {
    return { display: { width: context.display.width, height: context.display.height }, ...common, rotate: 0 }
  }
  return { device_id: context.targetId, ...common, rotate: rotateDeltaFor(displaySpec, context.display.rotation) }
}

export interface SendCallData {
  device_id: string[]
  payload: unknown[]
  background: 'white'
  dither: string
  rotate: number
  refresh_type: 'full'
}

/**
 * Service data for `opendisplay.drawcustom`: `/local/` image references
 * expanded to absolute paths under `wwwDir` (stock opens files, not URLs).
 */
export function sendCallData(
  elements: unknown[],
  displaySpec: HostDisplaySpec | undefined,
  context: RequestContext & { readonly targetId: string },
  wwwDir: string,
): SendCallData {
  return {
    device_id: [context.targetId],
    payload: expandPayloadImages(elements, wwwDir),
    background: 'white',
    dither: ditherName(context.render.dither),
    rotate: rotateDeltaFor(displaySpec, context.display.rotation),
    refresh_type: 'full',
  }
}

/** The send as a copyable automation/script action, exactly what Send would call. */
export function actionYaml(data: SendCallData): string {
  return stringify([{ action: `${SEND_DOMAIN}.${SEND_SERVICE}`, data }])
}
