/**
 * The designer reports an ABSOLUTE on-screen orientation
 * (`context.display.rotation`); the render endpoint and `opendisplay.drawcustom`
 * take a `rotate` DELTA the device composes onto its own mounting rotation.
 * So `rotate = (target - base) mod 360`. The order matters: `base - target`
 * transposes width/height identically (a dimension check cannot see it) but
 * ships mirrored content — tests pin exact deltas, not just parity.
 */
export function rotateDeltaFor(
  displaySpec: { rotationDegrees?: number } | null | undefined,
  targetOrientation: number,
): number {
  const base = Number(displaySpec?.rotationDegrees) || 0
  const target = Number(targetOrientation) || 0
  return (((target - base) % 360) + 360) % 360
}
