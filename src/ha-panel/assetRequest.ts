import type { AssetKind } from '../embed/index.ts'

/** The companion's `resolveAsset` endpoint (custom_components/odl_designer/views.py). */
export const ASSET_URL = '/api/odl_designer/asset'

const RESOLVABLE_KINDS: readonly string[] = ['font', 'image'] satisfies AssetKind[]

/** URL for one `(kind, name)` reference, or `null` when nothing is worth asking for. */
export function assetRequestUrl(kind: string | undefined, name: string | undefined): string | null {
  if (!kind || !RESOLVABLE_KINDS.includes(kind) || !name) return null
  return `${ASSET_URL}?kind=${encodeURIComponent(kind)}&name=${encodeURIComponent(name)}`
}
