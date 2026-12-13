/**
 * The two drawcustom-shaped requests the panel builds — the companion's
 * preview render body and the `opendisplay.drawcustom` service data — from
 * ONE source: the live designer context handed to the callback that asks.
 * Preview and send therefore derive `dither`/`rotate` identically; nothing
 * is remembered between callbacks.
 */
import { stringify } from 'yaml'
import type { HostColorMode, HostDisplaySpec, HostDisplayGeometry, HostRenderOptions } from '../embed/index.ts'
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
 * The designer's numeric dither as a drawcustom dither NAME — since stock 4.0
 * the service accepts names only. The numbers are the ones OpenDisplay used
 * before names: epaper-dithering 6's `DitherMode` (`0` none, `1` burkes,
 * `2` ordered). The designer's own control produces `0` and `2`.
 */
const DITHER_NAMES = { 0: 'none', 1: 'burkes', 2: 'ordered' } as const

export function ditherName(dither: 0 | 1 | 2): 'none' | 'burkes' | 'ordered' {
  return DITHER_NAMES[dither]
}

/**
 * The designer's colour modes as py-opendisplay `ColorScheme` values — the
 * ideal palette the companion dithers a Virtual display onto. `rgb` is the
 * designer's full-colour preview: no e-paper panel has that palette.
 */
const COLOR_SCHEMES: Record<Exclude<HostColorMode, 'rgb'>, number> = {
  bw: 0,
  bwr: 1,
  bwy: 2,
  four: 3,
  six: 4,
}

export function colorSchemeFor(colorMode: HostColorMode): number {
  if (colorMode === 'rgb') {
    throw new Error('RGB has no e-paper palette to preview on; pick a display colour mode')
  }
  return COLOR_SCHEMES[colorMode]
}

export interface RenderRequestBody {
  device_id?: string
  display?: { width: number; height: number; color_scheme: number }
  payload: unknown[]
  background: 'white'
  dither: string
  rotate: number
}

/**
 * Body for `POST /api/odl_designer/render`. The Virtual display (no
 * `targetId`) has no device: its geometry is already the final orientation,
 * so `rotate` is 0, and its palette is the colour mode the user picked.
 */
export function renderRequestBody(
  elements: unknown[],
  displaySpec: HostDisplaySpec | undefined,
  context: RequestContext,
): RenderRequestBody {
  const common = { payload: elements, background: 'white' as const, dither: ditherName(context.render.dither) }
  if (!context.targetId) {
    const { width, height } = context.display
    return { display: { width, height, color_scheme: colorSchemeFor(context.render.colorMode) }, ...common, rotate: 0 }
  }
  return { device_id: context.targetId, ...common, rotate: rotateDeltaFor(displaySpec, context.display.rotation) }
}

/**
 * Stock 4.2.0 added drive modes: a display's "Display mode" select decides
 * how a call without `drive_mode` is dithered, with the mode's own palette.
 * The preview renders the ordinary upload, so the send asks for exactly
 * that; stock releases before 4.2.0 drop the key
 * (ha/tests/test_drive_mode_parity.py).
 */
export const SEND_DRIVE_MODE = 'default'

export interface SendCallData {
  device_id: string[]
  payload: unknown[]
  background: 'white'
  dither: string
  rotate: number
  refresh_type: 'full'
  drive_mode: 'default'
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
    drive_mode: SEND_DRIVE_MODE,
  }
}

/** The send as a copyable automation/script action, exactly what Send would call. */
export function actionYaml(data: SendCallData): string {
  return stringify([{ action: `${SEND_DOMAIN}.${SEND_SERVICE}`, data }])
}
