import type { HostTarget } from '../../embed/types'
import { shell } from '../styles/shell'
import { StatusHint } from './StatusHint'

/**
 * The virtual display — an empty option value, which no target id can ever
 * collide with (ids are validated non-empty). Target ids are prefixed for the
 * same reason: an opaque host id must never be mistaken for a sentinel.
 */
const VIRTUAL_DISPLAY_VALUE = ''
const TARGET_VALUE_PREFIX = 'target:'

const STALE_TARGET_STATUS_TITLE = 'Display no longer available'

interface DisplayTargetSelectProps {
  /** Absent while the host's list is empty and only a selection is remembered. */
  targets?: readonly HostTarget[]
  /** The remembered selection: kept while unlocked, and while stale. */
  selectedTargetId: string | null
  /** The selection's last-known label — the only name a removed target has left. */
  selectedTargetLabel: string | null
  /** Whether the display config is locked onto a host display (issue #70). */
  locked: boolean
  onSelect: (targetId: string | null) => void
}

/**
 * Display picker (issue #106, ADR-018 targets seam): the host pushes the
 * displays it knows about, the designer offers them here, inside its own
 * display-config area — no host chrome outside the mount.
 *
 * What the picker shows is the display the design is *pinned to*, so it reads
 * the same way as the lock next to it:
 *
 * - the selected target while locked onto it — every display the designer can
 *   be pinned to is a named target (issue #121: there is no unnamed display
 *   channel left);
 * - "Virtual display" whenever the config is unlocked, which is what unlocking
 *   means. The selection is still remembered: re-locking (or picking the
 *   target again) returns to it.
 *
 * A selection the host has since removed keeps its last-known display and is
 * marked unavailable rather than switched away (maintainer ruling
 * 2026-08-16) — the remaining displays stay one pick away.
 *
 * A target the host still lists but declares `unavailable` is marked the same
 * way and stays selectable; while it is the selected one, the status box
 * carries the host's reason instead of the generic text. One box, one place
 * (maintainer ruling 2026-12-13).
 *
 * A native `<select>` on purpose: its popup is browser chrome, so this adds no
 * floating layer that could need space outside the mount boundary (embed
 * invariant — an HA panel may give the mount zero room on any side).
 */
export function DisplayTargetSelect({
  targets,
  selectedTargetId,
  selectedTargetLabel,
  locked,
  onSelect,
}: DisplayTargetSelectProps) {
  // "Unavailable" applies exactly while the missing display is the one in
  // effect. Unlocked, the design is pinned to nothing — the picker reads
  // "Virtual display" and offers what the host still has; re-locking returns to
  // the missing display and marks it again.
  const staleTargetId =
    locked &&
    selectedTargetId != null &&
    !targets?.some((target) => target.id === selectedTargetId)
      ? selectedTargetId
      : null

  // The host's own word on the selected display, when it still lists it.
  const unavailableReason =
    locked && staleTargetId == null
      ? (targets?.find((target) => target.id === selectedTargetId)?.unavailable?.reason ?? null)
      : null

  const value =
    locked && selectedTargetId != null
      ? `${TARGET_VALUE_PREFIX}${selectedTargetId}`
      : VIRTUAL_DISPLAY_VALUE

  return (
    <>
      <label className={`mt-2 block text-xs ${shell.muted}`}>
        Display
        <select
          className={`mt-1 w-full ${shell.input}`}
          value={value}
          onChange={(event) => {
            const next = event.target.value
            if (next === VIRTUAL_DISPLAY_VALUE) {
              onSelect(null)
              return
            }
            onSelect(next.slice(TARGET_VALUE_PREFIX.length))
          }}
        >
          {staleTargetId != null ? (
            <option value={`${TARGET_VALUE_PREFIX}${staleTargetId}`}>
              {`${selectedTargetLabel ?? staleTargetId} (unavailable)`}
            </option>
          ) : null}
          {targets?.map((target) => (
            <option key={target.id} value={`${TARGET_VALUE_PREFIX}${target.id}`}>
              {target.unavailable ? `${target.label} (unavailable)` : target.label}
            </option>
          ))}
          <option value={VIRTUAL_DISPLAY_VALUE}>Virtual display</option>
        </select>
      </label>
      {staleTargetId != null ? (
        <StatusHint
          message={{
            severity: 'warning',
            title: STALE_TARGET_STATUS_TITLE,
            summary: 'showing its last known display config — pick another display to switch',
          }}
        />
      ) : null}
      {/* Same box, the host's words: it knows why, and whether the display
          comes back, so the generic advice above does not apply. */}
      {unavailableReason != null ? (
        <StatusHint
          message={{ severity: 'warning', title: unavailableReason, summary: unavailableReason }}
        />
      ) : null}
    </>
  )
}
