import { useCallback, useContext, useEffect, useState } from 'react'
import { hasTemplateSyntax, isTemplateStoredValue } from '../../../core'
import { FieldDraftContext } from '../../lib/fieldDrafts'

interface UseDeferredTemplateEditOptions {
  value: unknown
  onChange: (value: unknown) => void
  onBeginEdit?: () => void
  onEndEdit?: () => void
}

function shouldRevertFromTemplateMode(raw: string): boolean {
  const trimmed = raw.trim()
  return trimmed.length === 0 || !hasTemplateSyntax(trimmed)
}

/** Keep in-progress template edits local until blur — avoids crashing preview/YAML mid-typing. */
export function useDeferredTemplateEdit({
  value,
  onChange,
  onBeginEdit,
  onEndEdit,
}: UseDeferredTemplateEditOptions) {
  const storedTemplate = typeof value === 'string' && isTemplateStoredValue(value)
  const [pendingTemplate, setPendingTemplate] = useState(false)
  const [draft, setDraft] = useState<string | null>(null)
  // What the draft started as: opening the editor (a starter, the stored
  // text) is not an edit — only typing that changes it is.
  const [draftStart, setDraftStart] = useState<string | null>(null)

  const inTemplateMode = storedTemplate || pendingTemplate
  const storedText = value == null ? '' : String(value)
  const displayValue = draft ?? storedText

  // An uncommitted draft is unsaved work: tell the shell once the user has
  // typed into it, and stop telling it once it is gone.
  const reportDraft = useContext(FieldDraftContext)
  const [token] = useState(() => ({}))
  const dirty = draft !== null && draft !== draftStart
  useEffect(() => {
    if (dirty) reportDraft?.(token, 'dirty')
    else reportDraft?.(token, 'clean')
  }, [dirty, draft, reportDraft, token])
  useEffect(() => () => reportDraft?.(token, 'clean'), [reportDraft, token])

  const beginTemplate = useCallback(
    (starter: string) => {
      setPendingTemplate(true)
      setDraft(starter)
      setDraftStart(starter)
      onBeginEdit?.()
    },
    [onBeginEdit],
  )

  const focusTemplate = useCallback(() => {
    onBeginEdit?.()
    // Focusing an open draft keeps it, and keeps what it started as.
    if (draft !== null) return
    setDraft(displayValue)
    setDraftStart(displayValue)
  }, [displayValue, draft, onBeginEdit])

  const commitTemplateBlur = useCallback(
    (raw: string, commitScalar: (raw: string) => void) => {
      const trimmed = raw.trim()
      if (shouldRevertFromTemplateMode(raw)) {
        commitScalar(raw)
      } else if (hasTemplateSyntax(trimmed)) {
        onChange(trimmed)
      } else if (!trimmed) {
        onChange(undefined)
      } else {
        commitScalar(raw)
      }
      setPendingTemplate(false)
      setDraft(null)
      setDraftStart(null)
      onEndEdit?.()
    },
    [onChange, onEndEdit],
  )

  const updateTemplateDraft = useCallback((raw: string) => {
    setDraft(raw)
  }, [])

  const cancelTemplate = useCallback(() => {
    // Synchronously, before whatever the caller commits next stamps its own edit.
    reportDraft?.(token, 'discarded')
    setPendingTemplate(false)
    setDraft(null)
    setDraftStart(null)
  }, [reportDraft, token])

  return {
    storedTemplate,
    pendingTemplate,
    inTemplateMode,
    displayValue,
    draft,
    setDraft,
    beginTemplate,
    focusTemplate,
    commitTemplateBlur,
    updateTemplateDraft,
    cancelTemplate,
  }
}
