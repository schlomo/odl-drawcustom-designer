import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  buildSharePayload,
  buildShareUrl,
  clearShareHashFromLocation,
  encodeShareHash,
} from '../share'
import type { AppBootstrap } from './bootstrap/appBootstrap'
import { DesignerCanvas } from './components/DesignerCanvas'
import { ElementToolbar } from './components/ElementToolbar'
import { HeaderActionToolbar } from './components/HeaderActionToolbar'
import { HeaderMetaRow } from './components/HeaderMetaRow'
import { PropertyPanel } from './components/PropertyPanel'
import { Sidebar } from './components/Sidebar'
import { StatusBanner } from './components/StatusBanner'
import { YamlPanel } from './components/YamlPanel'
import { remapSelectedIndex } from './editor/yamlElementsSync'
import { collectKnownFontKeys } from './lib/known-font-keys'
import { FieldDraftContext } from './lib/fieldDrafts'
import { copyTextToClipboard } from './lib/export-download'
import {
  CLEAR_ALL_INVALID_CONFIRM_MESSAGE,
  LOAD_DEMO_CONFIRM_MESSAGE,
  UNDO_INVALID_CONFIRM_MESSAGE,
  requestReplaceConfirm,
  shouldConfirmLoadDemo,
} from './lib/replace-confirm'
import {
  HEADER_TOOLBAR_ITEM_SELECTOR,
  headerMetaSlotWidth,
  headerProbeSlotWidth,
} from './lib/header-chrome-layout'
import { getImportNormalizationMessage } from './lib/import-normalization-messages'
import { getMissingAssetMessages } from './lib/missing-asset-messages'
import { summarizeStatusMessages, type StatusMessage } from './lib/status-messages'
import {
  DISPLAY_PREVIEW_YAML_BLOCKED_REASON,
  useDisplayPreview,
} from './hooks/useDisplayPreview'
import { useExportActionFeedback } from './hooks/useExportActionFeedback'
import { useProjectState } from './hooks/useProjectState'
import { useElementSize } from './hooks/useElementSize'
import { useHeaderMetaSegments } from './hooks/useHeaderMetaSegments'
import { useToolbarLabels } from './hooks/useToolbarLabels'
import { useThemePreference } from './hooks/useThemePreference'
import { useYamlBlockedVisibility } from './hooks/useYamlBlockedVisibility'
import { useYamlSelectionCoupling } from './hooks/useYamlSelectionCoupling'
import { shell } from './styles/shell'
import { hostSuppliedTheme, type DesignerHost } from '../embed/host'
import type { DesignerStatus } from '../embed/types'
import { reportVariables, serializeYamlPayload, type DrawElement } from '../core'
import type { AddElementResult } from './hooks/useProjectState'
import { APP_GITHUB_REPO_URL, APP_HEADER_LEGAL_HTML } from '../core'
import { logoUrl } from '../assets/bundled-urls'

/**
 * Debounce window for `onStatusChange` notifications (issue #133): long
 * enough that a burst of keystrokes (each committed on the YAML editor's own
 * 80ms sync debounce) or a canvas drag's per-frame updates coalesce into one
 * call, short enough that a host's "edited N seconds ago" indicator still
 * feels immediate.
 */
const STATUS_CHANGE_DEBOUNCE_MS = 300

/**
 * Ceiling on how long a pending `onStatusChange` transition may be postponed
 * (issue #133 review round 3, MINOR N8): each qualifying re-render resets the
 * {@link STATUS_CHANGE_DEBOUNCE_MS} countdown, so a value that keeps
 * re-triggering the notify effect without ever settling — a selection
 * toggling on some other timer, say — could otherwise push delivery out
 * indefinitely. This caps total wait to this many ms after the *first*
 * pending transition, however many times it gets rescheduled in between.
 */
const MAX_STATUS_NOTIFY_DELAY_MS = 1000

/**
 * `yamlErrorSummary` documents itself as one line (issue #133 MINOR 4), but a
 * raw YAML parse error's message can carry a multi-line caret diagram (e.g.
 * `"Implicit keys need to be on a single line at line 1, column 3:\n\n- type
 * text\n  ^\n"`) — truncate to the first line so the doc promise holds.
 */
function firstLineOf(text: string): string {
  const newlineIndex = text.indexOf('\n')
  return newlineIndex === -1 ? text : text.slice(0, newlineIndex)
}

interface AppProps {
  bootstrap: AppBootstrap
  /**
   * The host adapter this designer runs under (issue #72, ADR-017): theme
   * ownership, persistence, save channel and chrome policy. Standalone SPA,
   * embedded host page and (M4) the HA panel are adapters — the shell has no
   * mode of its own.
   */
  host: DesignerHost
}

export function App({ bootstrap, host }: AppProps) {
  const columnRef = useRef<HTMLDivElement>(null)
  const canvasAllocationRef = useRef<HTMLDivElement>(null)
  const canvasAllocationSize = useElementSize(canvasAllocationRef)
  // A host-supplied theme is fixed and scoped to the mount; otherwise the
  // designer owns the preference and applies it to the document.
  const hostTheme = hostSuppliedTheme(host)
  const themePreference = useThemePreference({ applyToDocument: hostTheme == null })
  const { mode, cycleMode } = themePreference
  const resolvedTheme = hostTheme ?? themePreference.resolvedTheme
  const { couplingEnabled } = useYamlSelectionCoupling()
  const [entityScrollRequest, setEntityScrollRequest] = useState<{
    entityId: string
    token: string
  } | null>(null)
  // Canvas click on the already-selected element: neither the selection nor
  // the document changes, so this fresh-token request is the only signal that
  // re-scrolls the YAML pane to the element (maintainer expectation: a canvas
  // element click always brings its YAML into view while coupling is on).
  const [elementScrollRequest, setElementScrollRequest] = useState<{
    elementIndex: number
    token: string
  } | null>(null)
  const [yamlStatusMessages, setYamlStatusMessages] = useState<StatusMessage[]>([])
  const [canvasDragging, setCanvasDragging] = useState(false)
  const [propertyEditing, setPropertyEditing] = useState(false)
  const [yamlBlocked, setYamlBlocked] = useState(false)
  const yamlBlockedVisible = useYamlBlockedVisibility(yamlBlocked)
  const [elementAddNotice, setElementAddNotice] = useState<StatusMessage | null>(null)
  const { flashSuccess, flashError, getFeedback, getFeedbackMessage } = useExportActionFeedback()
  // The two handles on YamlPanel's debounced edit (issue #104), published by
  // the panel and called from outside it:
  // - flush: `getPayload()` forces the same commit a blur or the 80ms timer
  //   would, so a host read never lags text the user already typed;
  // - discard: a host payload push overrules a draft typed before it, so the
  //   push applier drops that draft instead of letting a later flush commit it
  //   back over the pushed payload. Returns whether a draft actually existed
  //   (issue #133 review round 4, MAJOR N11) — the push applier uses that to
  //   decide whether a dedupe would leave stale text on screen.
  const yamlFlushPendingRef = useRef<(() => void) | null>(null)
  const yamlDiscardPendingRef = useRef<(() => boolean) | null>(null)
  const yamlArmExternalReplaceRef = useRef<(() => void) | null>(null)
  const yamlDocBlockedRef = useRef<(() => boolean) | null>(null)
  const {
    sessionName,
    service,
    elements,
    getElementsSnapshot,
    getCanvasSnapshot,
    getVariablesSnapshot,
    getActiveTargetIdSnapshot,
    getEditStatus,
    editStatusVersion,
    previewElements,
    selectedIndices,
    selectedIndex,
    selectionSource,
    selectedElements,
    selectElement,
    applyYamlSelection,
    canvas,
    renderContext,
    setColorMode,
    setCanvasSize,
    setRotation,
    displayLock,
    toggleDisplayLock,
    hostTargets,
    selectedTargetId,
    selectedTargetLabel,
    selectDisplayTarget,
    activeTargetId,
    activeTargetDetails,
    hostActions,
    setElements,
    mockContext,
    previewMockContext,
    hostStateCatalog,
    setMockState,
    addMockEntity,
    removeMockEntity,
    setMockAttribute,
    renameMockAttribute,
    removeMockAttribute,
    variables,
    setVariable,
    addVariable,
    renameVariable,
    removeVariable,
    extraEntityIds,
    assetRevision,
    uploadAsset,
    clearAsset,
    updateElement,
    updateElementsBatch,
    updateElementProperty,
    updateSelectedProperty,
    deleteSelectedElements,
    addElement,
    clearElements,
    loadDemo,
    importNormalization,
    persistenceNotice,
    isWorkPersisted,
    reportFieldDraft,
    flushPendingWrites,
    persistLocally,
    dismissImportNormalization,
    nudgeSelectedElements,
    selectAllInRect,
    bringSelectionToFront,
    sendSelectionToBack,
    moveSelectionLayer,
    alignSelection,
    reorderElement,
    reorderSelection,
    snapGrid,
    toggleSnapGrid,
    showHiddenHints,
    toggleShowHiddenHints,
    togglePreviewDither,
    undo,
    redo,
    restoreLastValidDesign,
    canUndo,
    canRedo,
    beginEditCoalesce,
    endEditCoalesce,
    cancelEditCoalesce,
  } = useProjectState(bootstrap, host, {
    yamlDiscardPendingRef,
    yamlArmExternalReplaceRef,
    yamlDocBlockedRef,
  })

  const elementsRef = useRef(elements)

  useEffect(() => {
    elementsRef.current = elements
  }, [elements])

  // A hidden page may never run another timer, or come back at all: write
  // the committed work away at once. Focus and a field's draft are left
  // alone — tabbing away is not leaving, and a draft already counts as
  // unsaved work for the unload guard.
  useEffect(() => {
    if (!persistLocally) return
    const keepWhenHidden = () => {
      if (document.visibilityState !== 'hidden') return
      flushPendingWrites()
    }
    document.addEventListener('visibilitychange', keepWhenHidden)
    return () => document.removeEventListener('visibilitychange', keepWhenHidden)
  }, [flushPendingWrites, persistLocally])

  // The one payload read the designer hands outward (issue #104, #108): the
  // pending YAML-editor debounce is flushed first, so a read never lags text
  // the user already typed, and both host channels — `getPayload()` and an
  // action click — report the very same string from the very same serializer.
  const readCurrentPayload = useCallback(() => {
    yamlFlushPendingRef.current?.()
    return serializeYamlPayload(getElementsSnapshot())
  }, [getElementsSnapshot])

  // useLayoutEffect, not useEffect (issue #115/#116 commit-window fix): this
  // is the read-side mirror of `registerPushTarget` (useProjectState), which
  // is committed synchronously at layout time (PR #117). A passive effect
  // here would flush after that — a real window where a host push already
  // applied live (pushTarget registered) while `getPayload()` still fell back
  // to the stale bootstrap (payloadSource not yet registered). Registering at
  // layout time is safe even before #117 lands: this effect only *installs* a
  // pure read callback, touches no DOM and schedules no state update, so
  // running it earlier cannot misorder anything — it only closes the window.
  useLayoutEffect(() => {
    if (!host.registerPayloadSource) {
      return
    }
    return host.registerPayloadSource(readCurrentPayload)
  }, [host, readCurrentPayload])

  // The designer's own PNG-export read channel (issue #109 review,
  // maintainer-ruled demo fix): DesignerCanvas publishes its current
  // rasterizer into this parent-owned ref (fonts/assets live there, not
  // here), and this registers that live closure with the host the same way
  // `readCurrentPayload` above registers the payload read — same
  // commit-time (`useLayoutEffect`) reasoning applies.
  const pngBlobSourceRef = useRef<(() => Promise<Blob>) | null>(null)
  const getCurrentDesignPngBlob = useCallback((): Promise<Blob> => {
    const source = pngBlobSourceRef.current
    if (!source) {
      return Promise.reject(new Error('The designer canvas is not ready yet'))
    }
    return source()
  }, [])
  useLayoutEffect(() => {
    if (!host.registerRenderSource) {
      return
    }
    return host.registerRenderSource(getCurrentDesignPngBlob)
  }, [host, getCurrentDesignPngBlob])

  // The designer's derived status snapshot (issue #133, ADR-018's
  // observability clause): "is the YAML good, what did the user just do, how
  // much has changed" — never designer internals. Combines YAML validity
  // (`yamlBlocked`/`yamlStatusMessages`, lifted from `YamlPanel`) with the
  // edit-tracking half `useProjectState` maintains (`getEditStatus`) and the
  // current selection. Frozen: a later status is always a new object, never a
  // mutation of one a host already holds.
  //
  // Deliberately does NOT flush a pending debounced YAML edit — see
  // `getDesignerStatus` below for the flushing wrapper and why the two must
  // stay separate (issue #133 review, MAJOR 3).
  const buildDesignerStatus = useCallback((): DesignerStatus => {
    const { lastEditAt, payloadRevision } = getEditStatus()
    const base = {
      yamlValid: !yamlBlocked,
      lastEditAt,
      payloadRevision,
      selectedElementCount: selectedIndices.length,
      persisted: isWorkPersisted(),
    }
    if (!yamlBlocked) {
      return Object.freeze(base)
    }
    const summary = summarizeStatusMessages(yamlStatusMessages) ?? 'YAML document is invalid'
    return Object.freeze({ ...base, yamlErrorSummary: firstLineOf(summary) })
  }, [getEditStatus, isWorkPersisted, selectedIndices.length, yamlBlocked, yamlStatusMessages])

  // Host-facing read (issue #133 review, MAJOR 3): flushes a pending
  // debounced YAML edit first, exactly like `readCurrentPayload` does for
  // `getPayload()` — two handle reads must never disagree about whether
  // there is unsaved, uncommitted text. This is what `registerStatusSource`
  // registers and what a settled `onStatusChange` debounce delivers below.
  //
  // The internal notify effect's own per-render bookkeeping intentionally
  // calls the non-flushing `buildDesignerStatus` instead: it runs on every
  // render that could plausibly matter (including a mid-keystroke one, since
  // `yamlBlocked`/`yamlStatusMessages` update on every keystroke, well before
  // the YAML editor's own 80ms elements-sync debounce fires) — flushing there
  // would force-commit every keystroke immediately, defeating that debounce.
  const getDesignerStatus = useCallback((): DesignerStatus => {
    yamlFlushPendingRef.current?.()
    return buildDesignerStatus()
  }, [buildDesignerStatus])

  // Read channel (issue #133): the same commit-time (`useLayoutEffect`)
  // registration as `readCurrentPayload`/`getCurrentDesignPngBlob` above —
  // `MountHandle.getStatus()` must never answer from a stale registration.
  useLayoutEffect(() => {
    if (!host.registerStatusSource) {
      return
    }
    return host.registerStatusSource(getDesignerStatus)
  }, [host, getDesignerStatus])

  // Latest-`getDesignerStatus` mirror (issue #133 review, BLOCKER 2): the
  // debounce timer below is scheduled during one render but fires as an
  // unrelated macrotask, by which time several more renders — and possibly
  // several more transitions, including one that reverts the very one that
  // scheduled it — may have happened. Reading through this ref instead of the
  // closed-over function from the scheduling render is what keeps the
  // delivered snapshot live rather than stale. A layout effect with no
  // dependency array updates it after every commit, well before any 300ms
  // timer could possibly fire.
  const getDesignerStatusRef = useRef(getDesignerStatus)
  useLayoutEffect(() => {
    getDesignerStatusRef.current = getDesignerStatus
  })

  // Change notification (issue #133): fires only on a *transition* — a YAML
  // validity flip or a payload-revision change — never for a selection change
  // alone, and debounced so a burst of keystrokes or drag updates yields one
  // call, not one per commit. A passive effect, not a layout one: this
  // schedules a notification rather than registering a read/push channel a
  // host could race the commit window on.
  const lastNotifiedStatusRef = useRef<{ yamlValid: boolean; payloadRevision: number } | null>(
    null,
  )
  const statusChangeTimerRef = useRef<number | null>(null)
  // When the *current* pending transition first became pending (issue #133
  // review round 3, MINOR N8), or `null` when nothing is pending. Read only
  // to compute the max-wait clamp below; cleared whenever a delivery fires or
  // a flip-flop cancels the pending window entirely.
  const pendingSinceRef = useRef<number | null>(null)
  const clearStatusChangeTimer = useCallback(() => {
    if (statusChangeTimerRef.current != null) {
      window.clearTimeout(statusChangeTimerRef.current)
      statusChangeTimerRef.current = null
    }
  }, [])
  useEffect(() => {
    if (!host.onStatusChange) {
      return
    }
    const status = buildDesignerStatus()
    const transitionKey = { yamlValid: status.yamlValid, payloadRevision: status.payloadRevision }
    const last = lastNotifiedStatusRef.current
    if (last == null) {
      // Baseline for this mount: getStatus() already answers this value
      // synchronously, and onStatusChange documents itself as firing on a
      // transition, not on first observation.
      lastNotifiedStatusRef.current = transitionKey
      return
    }
    if (
      last.yamlValid === transitionKey.yamlValid &&
      last.payloadRevision === transitionKey.payloadRevision
    ) {
      // Either nothing changed since the last delivered/baseline status, or a
      // flip-flop inside the debounce window landed back on it (issue #133
      // review, BLOCKER 2) — cancel whatever is still pending rather than let
      // it later deliver a now-stale snapshot `getStatus()` would no longer
      // agree with. This is also what keeps the equality path from leaking a
      // timer: the previous version returned here without touching one.
      clearStatusChangeTimer()
      pendingSinceRef.current = null
      return
    }
    clearStatusChangeTimer()
    // Issue #133 review round 3 (MINOR N8): a re-run that keeps finding a
    // still-different transition (a selection toggling on some unrelated
    // timer while a validity flip is pending, say) would otherwise reset the
    // full debounce every time and could postpone delivery indefinitely.
    // `pendingSinceRef` anchors the ceiling to the *first* pending moment,
    // and every reschedule spends down the remaining budget instead of
    // resetting it.
    const now = Date.now()
    if (pendingSinceRef.current == null) {
      pendingSinceRef.current = now
    }
    const remainingMaxWait = MAX_STATUS_NOTIFY_DELAY_MS - (now - pendingSinceRef.current)
    const delay = Math.max(0, Math.min(STATUS_CHANGE_DEBOUNCE_MS, remainingMaxWait))
    statusChangeTimerRef.current = window.setTimeout(() => {
      statusChangeTimerRef.current = null
      pendingSinceRef.current = null
      // Read live through the ref, not the scheduling render's closed-over
      // function (issue #133 review, BLOCKER 2) — flushes on read (MAJOR 3),
      // so a host's `onStatusChange` sees exactly what `getStatus()` would
      // answer if called right now, never what was true 300ms ago. Safe by
      // construction: every keystroke re-runs this effect and reschedules
      // this same timer (directly, or via `editStatusVersion` below once its
      // debounced commit lands), and a pending draft always carries its own
      // live 80ms sync timer underneath — so this delivery can never fire
      // *during* an in-progress keystroke burst, only after everything has
      // gone quiet for a full debounce window (or the max-wait ceiling
      // above forces it). A future change that made this timer fire on some
      // signal *other* than a settled render would break that invariant
      // first.
      const delivered = getDesignerStatusRef.current()
      lastNotifiedStatusRef.current = {
        yamlValid: delivered.yamlValid,
        payloadRevision: delivered.payloadRevision,
      }
      host.onStatusChange?.(delivered)
    }, delay)
    // `editStatusVersion` is a deliberate extra dependency (issue #133
    // review rounds 2 and 3, BLOCKER 1 / MAJOR N5): `buildDesignerStatus`
    // reads `payloadRevision`/`lastEditAt` through refs (`getEditStatus`),
    // which change on every committed edit without necessarily changing any
    // of `buildDesignerStatus`'s own listed dependencies
    // (`yamlBlocked`/`selectedIndices`/`yamlStatusMessages`) at the moment
    // the edit actually commits. Round 2 depended on `elements` instead, but
    // `endEditCoalesce` bumps the revision at the end of a coalesced gesture
    // without ever calling `setElements` (every intermediate move already
    // applied itself to `elements` while coalescing), so that bump was
    // invisible to this effect too. `editStatusVersion` is bumped by the
    // *same* function (`bumpEditStatus`) that bumps the refs this reads, in
    // every one of its three call sites (`commitElements`,
    // `endEditCoalesce`, `restoreSnapshot`) — one authoritative signal, no
    // other path to diverge from it.
  }, [host, buildDesignerStatus, editStatusVersion, clearStatusChangeTimer])

  // Unmount-only cleanup for the debounce timer above — `clearStatusChangeTimer`
  // has a stable identity, so this effect runs once (mount) and cleans up
  // once (unmount); the notify effect above cancels/reschedules the same
  // timer inline on every relevant re-run, so this is not that cleanup.
  useEffect(() => clearStatusChangeTimer, [clearStatusChangeTimer])

  /**
   * The surface a host render must be produced at: the oriented logical canvas
   * the payload's coordinates live in (issue #139). Memoized because the
   * `useDisplayPreview` hook takes it as an effect dependency — a fresh object
   * per render would re-request the preview forever. Frozen so a host holding
   * onto it cannot mutate it.
   *
   * `onAction`'s context builds its own `display` from `getCanvasSnapshot()`
   * instead of this memo (issue #105 review, staleness fix): a `useCallback`
   * closing over this value would still hold the *previous* render's object
   * for any `onAction` fired in the same synchronous dispatch as a
   * `setRotation`/`setCanvasSize` call — e.g. a host `fireEvent`-style batch
   * that flips orientation and then clicks Send before React re-renders —
   * exactly the stale-closure class issue #104 fixed for `getPayload()` via
   * `elementsRef`/`getElementsSnapshot`. Both end up equal in value once
   * React has rendered; only the same-tick case can tell them apart.
   */
  const previewDisplayGeometry = useMemo(
    () => Object.freeze({ width: canvas.width, height: canvas.height, rotation: canvas.rotation }),
    [canvas.height, canvas.rotation, canvas.width],
  )
  /**
   * The shared variables a host render must substitute (maintainer ruling
   * 2026-10-27: variables are reported out for rendering, never pushed in).
   * Same memo-for-the-effect / ref-snapshot-for-the-click split as
   * `previewDisplayGeometry` above, same builder (`reportVariables`) as
   * `handleHostAction`'s context below — one map, two consumers. `elements`
   * is a dependency because the referenced-but-unset names it contributes
   * (reported as `""`) change with the payload.
   */
  const onTargetDetails = host.onTargetDetails
  const openTargetDetails = useCallback(() => {
    if (activeTargetId != null) {
      onTargetDetails?.(activeTargetId)
    }
  }, [activeTargetId, onTargetDetails])
  const previewVariables = useMemo(() => reportVariables(variables, elements), [elements, variables])
  // Host-rendered display preview (issue #109, ADR-018 preview seam). It reads
  // the same payload every other host channel does, so the image the user sees
  // is a render of exactly what an action would send.
  const displayPreview = useDisplayPreview({
    renderPreview: host.renderPreview,
    readPayload: readCurrentPayload,
    ditherMode: canvas.previewDitherMode,
    colorMode: canvas.colorMode,
    display: previewDisplayGeometry,
    targetId: activeTargetId ?? undefined,
    variables: previewVariables,
    // Entering a preview of a broken document is refused rather than explained
    // by an error overlay over the host render (maintainer ruling 2026-08-17).
    blockedReason: yamlBlocked ? DISPLAY_PREVIEW_YAML_BLOCKED_REASON : null,
    payloadRevision: elements,
  })
  /**
   * Nothing may edit the design while the host's own render is on screen
   * (maintainer ruling): a server render cannot follow an edit, so every
   * mutating affordance is disabled exactly as it is while the YAML doc is
   * blocked (issue #35) — one disabled-mutation concept, two reasons for it.
   * The YAML-error overlays stay tied to `yamlBlocked` alone: preview mode is
   * not an error state and must not be explained as one.
   */
  const mutationBlocked = yamlBlocked || displayPreview.active
  /**
   * Undo doubles as an escape from a broken document (maintainer ruling
   * 2026-09-01), so it is enabled while `yamlBlocked` even with no history to
   * step through — the design it returns to is the last valid one, which
   * always exists. It stays disabled under a host display preview: that is not
   * a state the user is stuck in, and a server render cannot follow an edit.
   */
  const undoEscapesBlock = yamlBlocked && !displayPreview.active

  useEffect(() => {
    if (bootstrap.importSource === 'hash') {
      clearShareHashFromLocation()
    }
  }, [bootstrap.importSource])

  const fontKeys = useMemo(() => {
    void assetRevision
    return collectKnownFontKeys(elements)
  }, [assetRevision, elements])

  // One-time report on what an import had to rewrite (flow-cursor `y`, dead
  // `multiline` `spacing`). Dismissible because nothing else clears it: it
  // describes something that already happened, not live state.
  const importNormalizationMessage = useMemo(
    () => getImportNormalizationMessage(importNormalization),
    [importNormalization],
  )

  const hashImportMessages = useMemo(() => {
    if (bootstrap.importSource !== 'hash') {
      return []
    }
    return getMissingAssetMessages(elements)
  }, [bootstrap.importSource, elements])

  const handleAddElement = useCallback(
    (type: DrawElement['type']): AddElementResult => {
      const result = addElement(type)
      if (!result.ok) {
        setElementAddNotice({
          severity: 'info',
          title: 'Cannot add element',
          summary: result.message,
        })
      }
      return result
    },
    [addElement],
  )

  useEffect(() => {
    if (elementAddNotice == null) {
      return
    }
    const timer = window.setTimeout(() => setElementAddNotice(null), 4000)
    return () => window.clearTimeout(timer)
  }, [elementAddNotice])

  const handleLoadDemo = useCallback(() => {
    if (
      shouldConfirmLoadDemo(elements.length, yamlBlocked) &&
      !requestReplaceConfirm(LOAD_DEMO_CONFIRM_MESSAGE)
    ) {
      return
    }
    loadDemo()
  }, [elements.length, loadDemo, yamlBlocked])

  /**
   * Clear all prompts only while the document is broken (maintainer ruling
   * 2026-09-01): there it destroys editor text nothing has committed, so
   * nothing downstream would even record that it existed. On a valid document
   * it keeps its long-standing no-prompt behaviour.
   */
  const handleClearAll = useCallback(() => {
    if (yamlBlocked && !requestReplaceConfirm(CLEAR_ALL_INVALID_CONFIRM_MESSAGE)) {
      return
    }
    clearElements()
  }, [clearElements, yamlBlocked])

  /**
   * While the document is broken, Undo is an escape rather than a history
   * step: it returns to the last valid design and drops the unparsed text
   * (see `restoreLastValidDesign` for why it is not `undo()`), so it confirms
   * exactly like the other two replacing controls. CodeMirror's own undo is
   * untouched and remains the keystroke-level alternative — the confirmation
   * says so.
   */
  const handleUndo = useCallback(() => {
    if (!yamlBlocked) {
      undo()
      return
    }
    if (!requestReplaceConfirm(UNDO_INVALID_CONFIRM_MESSAGE)) {
      return
    }
    restoreLastValidDesign()
  }, [restoreLastValidDesign, undo, yamlBlocked])

  // Host-registered action clicked (issue #108): the designer reports the id,
  // the current payload, the opaque id of the display the design is pinned to
  // (issue #106), and — since issue #105's WYSIWYG-send slice — the same live
  // `display`/`render` a `renderPreview` request would carry at this exact
  // instant, so a host's Send ships exactly what the canvas shows rather than
  // a value remembered from the last preview render (maintainer ruling
  // 2026-08-31: sticky-from-last-preview is unacceptable). `targetId` is
  // absent while no target is selected, which is the same thing
  // `onTargetSelected(null)` last reported. Frozen (like `DesignerStatus`):
  // a fresh, read-only snapshot per call, never a mutation of one the host
  // already holds.
  //
  // Every field is read through a ref-backed snapshot accessor —
  // `getCanvasSnapshot()` for the geometry and the render options,
  // `getActiveTargetIdSnapshot()` for the id — never from this callback's
  // render closure, so a click fired in the same synchronous dispatch as a
  // `setRotation`/`setCanvasSize` call or a `setTargets()` push sees what that
  // call just committed (issue #105 review, staleness fix). The whole context
  // has to be live together: reading `targetId` from the closure while the
  // geometry beside it was ref-live made the context internally inconsistent
  // in exactly that tick — a one-element `setTargets` push adopts and locks
  // that display synchronously (issue #121), and the action then reported the
  // new panel's geometry addressed to no target at all.
  const handleHostAction = useCallback(
    (id: string) => {
      const canvasSnapshot = getCanvasSnapshot()
      host.onAction?.(
        id,
        readCurrentPayload(),
        Object.freeze({
          targetId: getActiveTargetIdSnapshot() ?? undefined,
          display: Object.freeze({
            width: canvasSnapshot.width,
            height: canvasSnapshot.height,
            rotation: canvasSnapshot.rotation,
          }),
          render: Object.freeze({ dither: canvasSnapshot.previewDitherMode, colorMode: canvasSnapshot.colorMode }),
          // Ref-live like the rest (`getVariablesSnapshot`/`getElementsSnapshot`),
          // through the same builder the preview memo uses; `reportVariables`
          // freezes its result.
          variables: reportVariables(getVariablesSnapshot(), getElementsSnapshot()),
        }),
      )
    },
    [
      getActiveTargetIdSnapshot,
      getCanvasSnapshot,
      getElementsSnapshot,
      getVariablesSnapshot,
      host,
      readCurrentPayload,
    ],
  )

  const handleShare = useCallback(async () => {
    const payload = buildSharePayload({
      name: sessionName,
      canvas,
      service,
      elements,
    })
    const url = buildShareUrl(encodeShareHash(payload), {
      origin: window.location.origin,
      pathname: window.location.pathname,
    })
    const copied = await copyTextToClipboard(url)
    if (copied.ok) {
      flashSuccess('share-link')
    } else {
      flashError('share-link', copied.reason)
    }
  }, [canvas, elements, flashError, flashSuccess, service, sessionName])

  const handleShareClick = useCallback(() => {
    void handleShare()
  }, [handleShare])

  const handleYamlElementsChange = useCallback(
    (next: typeof elements) => {
      const previous = elementsRef.current
      const remapped = selectedIndices
        .map((index) => remapSelectedIndex(previous, next, index))
        .filter((index): index is number => index != null)
      setElements(next)
      if (remapped.length > 0) {
        const unchanged =
          remapped.length === selectedIndices.length &&
          remapped.every((index, offset) => index === selectedIndices[offset])
        if (!unchanged) {
          applyYamlSelection(remapped)
        }
        return
      }
      const nextIndex = remapSelectedIndex(previous, next, selectedIndex)
      if (nextIndex != null) {
        if (nextIndex !== selectedIndex) {
          selectElement(nextIndex, { source: 'yaml' })
        }
        return
      }
      if (
        selectedIndex != null &&
        next.length === previous.length &&
        selectedIndex < next.length &&
        next[selectedIndex]?.type === previous[selectedIndex]?.type
      ) {
        return
      }
      selectElement(null, { source: 'yaml' })
    },
    [applyYamlSelection, selectedIndex, selectedIndices, selectElement, setElements],
  )

  const handleDeleteSelected = useCallback(() => {
    deleteSelectedElements()
  }, [deleteSelectedElements])

  const handleNudgeSelected = useCallback(
    (dx: number, dy: number) => {
      if (selectedIndices.length === 0) {
        return
      }
      nudgeSelectedElements(dx, dy)
    },
    [nudgeSelectedElements, selectedIndices.length],
  )

  const handleBeginPropertyEdit = useCallback(() => {
    beginEditCoalesce()
    setPropertyEditing(true)
  }, [beginEditCoalesce])

  const handleEndPropertyEdit = useCallback(() => {
    endEditCoalesce()
    setPropertyEditing(false)
  }, [endEditCoalesce])

  const handlePropertyChange = useCallback(
    (key: string, value: unknown) => {
      if (selectedIndices.length === 1) {
        updateElementProperty(selectedIndices[0]!, key, value)
        return
      }
      if (selectedIndices.length > 1) {
        updateSelectedProperty(key, value)
      }
    },
    [selectedIndices, updateElementProperty, updateSelectedProperty],
  )

  const handleUploadFont = useCallback(
    (file: File) => uploadAsset(file.name, 'font', file),
    [uploadAsset],
  )

  const handleUploadImageForUrl = useCallback(
    (urlKey: string, file: File) => uploadAsset(urlKey, 'image', file),
    [uploadAsset],
  )

  const handleReorderElement = useCallback(
    (fromIndex: number, toIndex: number, movingIndices?: readonly number[]) => {
      const indices =
        movingIndices ??
        (selectedIndices.includes(fromIndex) && selectedIndices.length > 1
          ? selectedIndices
          : [fromIndex])
      if (indices.length > 1) {
        reorderSelection(indices, toIndex)
        return
      }
      reorderElement(fromIndex, toIndex)
    },
    [reorderElement, reorderSelection, selectedIndices],
  )

  const handleSimulatorEntityFocus = useCallback(
    (entityId: string) => {
      if (!couplingEnabled) {
        return
      }
      setEntityScrollRequest({ entityId, token: `sim:${entityId}:${Date.now()}` })
    },
    [couplingEnabled],
  )

  const handleSelectedElementPointerDown = useCallback(
    (elementIndex: number) => {
      if (!couplingEnabled) {
        return
      }
      setElementScrollRequest({ elementIndex, token: `canvas:${elementIndex}:${Date.now()}` })
    },
    [couplingEnabled],
  )

  // ---- Page header chrome (ADR-016 measured label collapse) -------------
  // The header is `[brand] gap [meta] gap [actions]`. One off-screen probe
  // holds the meta row at its natural width next to the fully labeled action
  // row; if that does not fit the slot the brand leaves over, the buttons drop
  // their labels first, and only then does the meta row start dropping whole
  // segments against the width the (now collapsed) buttons actually take.
  const headerRowRef = useRef<HTMLDivElement>(null)
  const headerBrandRef = useRef<HTMLDivElement>(null)
  const headerProbeRef = useRef<HTMLDivElement>(null)
  const { width: headerRowWidth } = useElementSize(headerRowRef)
  const { width: headerBrandWidth } = useElementSize(headerBrandRef)
  const { toolbarRef: headerToolbarRef, showLabels: showHeaderLabels } = useToolbarLabels(
    HEADER_TOOLBAR_ITEM_SELECTOR,
    {
      fitWidth: headerProbeSlotWidth(headerRowWidth, headerBrandWidth),
      measureRef: headerProbeRef,
    },
  )
  const { width: headerToolbarWidth } = useElementSize(headerToolbarRef)
  const visibleMetaSegments = useHeaderMetaSegments(
    headerProbeRef,
    headerMetaSlotWidth(headerRowWidth, headerBrandWidth, headerToolbarWidth),
  )
  const headerToolbarProps = {
    previewActive: displayPreview.active,
    yamlBlocked,
    hostActions,
    shareLink: host.shareLink === true,
    showThemeToggle: hostTheme == null,
    themeMode: mode,
    resolvedTheme,
    shareFeedback: getFeedback('share-link'),
    shareFeedbackMessage: getFeedbackMessage('share-link'),
    onClearAll: handleClearAll,
    onLoadDemo: handleLoadDemo,
    onShare: handleShareClick,
    onHostAction: handleHostAction,
    onCycleTheme: cycleMode,
  }

  // Drop the request as soon as the selection moves on (render-time state
  // adjustment): a stale request must never shadow a later navigation's
  // scroll command, nor re-fire when the selection later returns to its
  // element via a YAML cursor move.
  if (elementScrollRequest && elementScrollRequest.elementIndex !== selectedIndex) {
    setElementScrollRequest(null)
  }

  return (
    <FieldDraftContext.Provider value={reportFieldDraft}>
    <div className={host.fill === 'viewport' ? shell.app : shell.appEmbedded}>
      <header className={shell.header}>
        <div ref={headerRowRef} className="flex items-center gap-4">
          <div ref={headerBrandRef} className="flex shrink-0 items-center gap-2.5">
            <a
              href={APP_GITHUB_REPO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="shrink-0 rounded-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
              aria-label="Open ODL/OEPL Drawcustom Designer on GitHub"
            >
              <img
                src={logoUrl}
                alt=""
                className="h-7 w-auto"
                width={792}
                height={603}
              />
            </a>
            <h1 className="truncate text-lg font-semibold tracking-tight">{host.title}</h1>
          </div>
          <div className="flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5">
            <HeaderMetaRow visible={visibleMetaSegments} />
            {APP_HEADER_LEGAL_HTML ? (
              <div
                data-testid="header-legal-subline"
                className={`w-full text-center text-xs ${shell.muted} [&_a]:underline-offset-2 [&_a]:hover:underline`}
                // Build-time HTML from VITE_HEADER_LEGAL_HTML (trusted deploy config only).
                dangerouslySetInnerHTML={{ __html: APP_HEADER_LEGAL_HTML }}
              />
            ) : null}
          </div>
          <div ref={headerToolbarRef} data-testid="header-actions" className="shrink-0">
            <HeaderActionToolbar showLabels={showHeaderLabels} {...headerToolbarProps} />
          </div>
          {/*
            Measurement probe (ADR-016): the meta row at its natural,
            untruncated width beside the fully labeled action row. Comparing it
            with the slot left over after the brand block decides whether the
            buttons may keep their labels — so the buttons give up their text
            BEFORE any header metadata has to give way (maintainer ruling
            2026-08-31), and `useHeaderMetaSegments` reads each segment's real
            cost from the same probe.

            `invisible` (not `display: none`) is required — a display-none
            subtree has no layout to measure. It is safe here only because the
            wrapper is `fixed`, zero-height and `overflow-hidden`, so it adds
            nothing to any scroller (contrast the in-flow hidden boxes of
            AGENTS.md's horizontal-scrollbar rule); the same wrapper as the YAML
            header probe.
          */}
          <div
            aria-hidden
            className="pointer-events-none invisible fixed top-0 -left-[10000px] h-0 overflow-hidden"
          >
            <div ref={headerProbeRef} className="flex w-max flex-nowrap items-center gap-4">
              <HeaderMetaRow visible={visibleMetaSegments} measureOnly />
              <HeaderActionToolbar showLabels {...headerToolbarProps} measureOnly />
            </div>
          </div>
        </div>
      </header>

      {elementAddNotice != null ? (
        <StatusBanner message={elementAddNotice} />
      ) : null}

      {persistenceNotice != null ? <StatusBanner message={persistenceNotice} /> : null}

      {importNormalizationMessage != null ? (
        <StatusBanner
          message={importNormalizationMessage}
          onDismiss={dismissImportNormalization}
        />
      ) : null}

      {hashImportMessages.map((message, index) => (
        <StatusBanner key={`hash-import-${message.title}-${index}`} message={message} />
      ))}

      <div className="flex min-h-0 flex-1">
        <Sidebar
          elements={elements}
          previewElements={previewElements}
          selectedIndices={selectedIndices}
          canvas={canvas}
          mockContext={mockContext}
          hostStateCatalog={hostStateCatalog}
          assetRevision={assetRevision}
          onSelectElement={selectElement}
          onCanvasSizeChange={setCanvasSize}
          onColorModeChange={setColorMode}
          onRotationChange={setRotation}
          displayLock={displayLock}
          onToggleDisplayLock={toggleDisplayLock}
          targets={hostTargets}
          selectedTargetId={selectedTargetId}
          selectedTargetLabel={selectedTargetLabel}
          onSelectDisplayTarget={selectDisplayTarget}
          targetDetailsLabel={activeTargetDetails?.label}
          onOpenTargetDetails={openTargetDetails}
          onSetMockState={setMockState}
          onAddMockEntity={addMockEntity}
          onRemoveMockEntity={removeMockEntity}
          onSetMockAttribute={setMockAttribute}
          onRenameMockAttribute={renameMockAttribute}
          onRemoveMockAttribute={removeMockAttribute}
          variables={variables}
          onSetVariable={setVariable}
          onAddVariable={addVariable}
          onRenameVariable={renameVariable}
          onRemoveVariable={removeVariable}
          onUploadAsset={host.assetUploadsEnabled ? uploadAsset : undefined}
          onClearAsset={host.assetUploadsEnabled ? clearAsset : undefined}
          assetUploadsHint={host.assetUploadsHint}
          onReorderElement={handleReorderElement}
          onFocusSimulatorEntity={handleSimulatorEntityFocus}
          yamlBlocked={mutationBlocked}
        />

        <div ref={columnRef} className="flex min-h-0 min-w-0 flex-1 flex-col">
          <ElementToolbar
            elements={elements}
            onAddElement={handleAddElement}
            blocked={mutationBlocked}
          />
          <div
            ref={canvasAllocationRef}
            data-canvas-allocation
            className="flex min-h-0 min-w-0 flex-1 flex-col"
          >
            <DesignerCanvas
              elements={previewElements}
              editElements={elements}
              renderContext={renderContext}
              selectedIndices={selectedIndices}
              assetRevision={assetRevision}
              sessionName={sessionName}
              allocationSize={canvasAllocationSize}
              snapGrid={snapGrid}
              showHiddenHints={showHiddenHints}
              onToggleShowHiddenHints={toggleShowHiddenHints}
              extraStatusMessages={yamlStatusMessages}
              onSelectElement={selectElement}
              onSelectAllInRect={selectAllInRect}
              onAlignSelection={alignSelection}
              onUpdateElement={updateElement}
              onUpdateElementsBatch={updateElementsBatch}
              onBringSelectionToFront={bringSelectionToFront}
              onSendSelectionToBack={sendSelectionToBack}
              onMoveSelectionLayer={moveSelectionLayer}
              elementCount={elements.length}
              onDeleteSelected={handleDeleteSelected}
              onNudgeSelected={handleNudgeSelected}
              onToggleSnap={toggleSnapGrid}
              previewDitherMode={canvas.previewDitherMode}
              onTogglePreviewDither={togglePreviewDither}
              onDragActiveChange={setCanvasDragging}
              onSelectedElementPointerDown={handleSelectedElementPointerDown}
              onBeginEditCoalesce={beginEditCoalesce}
              onEndEditCoalesce={endEditCoalesce}
              onCancelEditCoalesce={cancelEditCoalesce}
              canUndo={canUndo}
              canRedo={canRedo}
              onUndo={handleUndo}
              undoEscapesBlock={undoEscapesBlock}
              onRedo={redo}
              blocked={mutationBlocked}
              blockedVisible={yamlBlockedVisible}
              displayPreview={displayPreview}
              pngBlobSourceRef={pngBlobSourceRef}
            />
          </div>
          <YamlPanel
            colorScheme={resolvedTheme}
            containerRef={columnRef}
            elements={elements}
            sessionName={sessionName}
            extraEntityIds={extraEntityIds}
            entityNames={hostStateCatalog?.names}
            mockContext={previewMockContext}
            hostStatesFed={hostStateCatalog != null}
            onElementsChange={handleYamlElementsChange}
            onSelectElement={selectElement}
            onStatusMessagesChange={setYamlStatusMessages}
            onYamlBlockedChange={setYamlBlocked}
            selectedIndex={selectedIndex}
            selectionSource={selectionSource}
            entityScrollRequest={entityScrollRequest}
            elementScrollRequest={elementScrollRequest}
            canvasDragging={canvasDragging}
            propertyEditing={propertyEditing}
            flushPendingRef={yamlFlushPendingRef}
            discardPendingRef={yamlDiscardPendingRef}
            armExternalReplaceRef={yamlArmExternalReplaceRef}
            docBlockedRef={yamlDocBlockedRef}
            readOnly={displayPreview.active}
          />
        </div>

        <PropertyPanel
          elements={selectedElements}
          indices={selectedIndices}
          elementCount={elements.length}
          fontKeys={fontKeys}
          onPropertyChange={handlePropertyChange}
          onUploadFont={host.assetUploadsEnabled ? handleUploadFont : undefined}
          onUploadImageForUrl={host.assetUploadsEnabled ? handleUploadImageForUrl : undefined}
          onBeginPropertyEdit={handleBeginPropertyEdit}
          onEndPropertyEdit={handleEndPropertyEdit}
          onDelete={handleDeleteSelected}
          onBringToFront={bringSelectionToFront}
          onSendToBack={sendSelectionToBack}
          onMoveUp={() => moveSelectionLayer('up')}
          onMoveDown={() => moveSelectionLayer('down')}
          blocked={mutationBlocked}
          blockedVisible={yamlBlockedVisible}
        />
      </div>
    </div>
    </FieldDraftContext.Provider>
  )
}
