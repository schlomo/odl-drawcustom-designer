/**
 * The designer reports an ABSOLUTE on-screen orientation
 * (`context.display.rotation`); the render endpoint and `opendisplay.drawcustom`
 * take a `rotate` DELTA the device composes onto its own mounting rotation.
 * So `rotate = (target - base) mod 360`. The order matters: `base - target`
 * transposes width/height identically (a dimension check cannot see it) but
 * ships mirrored content — tests pin exact deltas, not just parity.
 *
 * A display without a known base rotation is refused, never assumed 0: a
 * wrong base ships the design turned on the panel.
 */
const QUARTER_TURNS = new Set([0, 90, 180, 270])

export function rotateDeltaFor(
  displaySpec: { rotationDegrees?: number } | null | undefined,
  targetOrientation: number,
): number {
  if (!displaySpec) {
    throw new Error('This display’s description is not loaded; reload the displays before previewing or sending')
  }
  const base = displaySpec.rotationDegrees
  if (typeof base !== 'number' || !QUARTER_TURNS.has(base)) {
    throw new Error(`This display reports no usable base rotation (${String(base)})`)
  }
  const target = Number(targetOrientation) || 0
  return (((target - base) % 360) + 360) % 360
}
