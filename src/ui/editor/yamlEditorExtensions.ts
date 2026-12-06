import { flushSync } from 'react-dom'
import { acceptCompletion, closeBracketsKeymap, completionKeymap, completionStatus } from '@codemirror/autocomplete'
import { defaultKeymap, historyKeymap, indentLess, indentMore } from '@codemirror/commands'
import { foldKeymap, indentUnit } from '@codemirror/language'
import { lintKeymap } from '@codemirror/lint'
import { searchKeymap } from '@codemirror/search'
import { Compartment, EditorState, Transaction } from '@codemirror/state'
import { EditorView, keymap, tooltips, type ViewUpdate } from '@codemirror/view'
import { basicSetup } from '@uiw/codemirror-extensions-basic-setup'
import type { ResolvedTheme } from '../preferences/theme'
import { jinjaBraceInputHandler, yamlCloseBrackets } from './jinjaBracketHandling'
import { highlightActiveLineWhenCollapsed } from './yamlActiveLine'
import { highlightLinkedElement, linkedElementIndexFacet, yamlLinkedElementCompartment } from './yamlLinkedElement'
import {
  templatePreviewFacet,
  yamlTemplatePreviewCompartment,
  showTemplatePreview,
  type TemplatePreviewConfig,
} from './yamlTemplatePreview'
import { yamlEditorAutocompletion } from './yamlCompletionSource'
import { YAML_EDITOR_BASIC_SETUP } from './yamlEditorSetup'
import {
  yamlEntityIdsCompartment,
  yamlEntityIdsFacet,
  type EntityCompletionEntry,
} from './yamlEntityIds'
import { yamlWithJinja } from './yamlLanguage'
import { yamlPayloadLinter } from './yamlLint'
import { yamlScalarHighlight } from './yamlScalarHighlight'
import { createYamlEditorTheme } from './yamlTheme'
import { shouldReportLinkedYamlCursor, shouldReportYamlDocChange } from './yamlEditorSelection'
import type { StoredEditorSelection } from './yamlEditorScroll'
import { yamlScrollContainment } from './yamlScrollContainment'

/** Tab accepts an open completion, otherwise inserts indent at the cursor (or indents a selection). */
export function runYamlEditorTab(view: EditorView): boolean {
  if (completionStatus(view.state) === 'active') {
    return acceptCompletion(view)
  }

  const { state, dispatch } = view
  if (state.selection.ranges.some((range) => !range.empty)) {
    return indentMore(view)
  }

  const unit = state.facet(indentUnit)
  dispatch(
    state.update(state.replaceSelection(unit), {
      scrollIntoView: true,
      userEvent: 'input.type',
    }),
  )
  return true
}

export const yamlEditorTabBinding = { key: 'Tab', run: runYamlEditorTab, shift: indentLess }

export const yamlThemeCompartment = new Compartment()

export const yamlReadOnlyCompartment = new Compartment()

/**
 * The editor shows the document but refuses edits (issue #109 — the host
 * display preview is on).
 *
 * Both facets, deliberately: `readOnly` rejects edit commands and
 * `editable: false` drops the caret and the `contenteditable` surface, so the
 * pane reads as a document rather than as a text field the user's keystrokes
 * vanish into. Selection, scrolling and copy keep working, and neither facet
 * touches programmatic dispatch — the elements -> editor external sync
 * (ADR-009) still lands while read-only.
 */
export function yamlReadOnlyExtension(readOnly: boolean) {
  return [EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]
}

export function reconfigureYamlReadOnly(readOnly: boolean) {
  return yamlReadOnlyCompartment.reconfigure(yamlReadOnlyExtension(readOnly))
}

export function yamlEditorKeymap() {
  return keymap.of([
    yamlEditorTabBinding,
    ...closeBracketsKeymap,
    ...defaultKeymap,
    ...searchKeymap,
    ...historyKeymap,
    ...foldKeymap,
    ...completionKeymap,
    ...lintKeymap,
  ])
}

/**
 * Tooltips (autocomplete, lint) render `position: fixed` to escape the YAML
 * pane's overflow clipping. Their DOM parent must live in the same root as
 * the editor: inside a shadow root (issue #21) a document.body portal would
 * put them outside the injected stylesheet — unstyled and unthemed. In the
 * document, the topmost designer element is equivalent to the old
 * document.body parent.
 */
export function yamlEditorTooltipParent(editorContainer: HTMLElement): HTMLElement {
  if (editorContainer.getRootNode() instanceof ShadowRoot) {
    let top = editorContainer
    while (top.parentElement) {
      top = top.parentElement
    }
    return top
  }
  return editorContainer.ownerDocument.body
}

export function yamlEditorTooltipExtension(parent: HTMLElement) {
  return tooltips({
    parent,
    position: 'fixed',
  })
}

export function createYamlEditorState(
  doc: string,
  colorScheme: ResolvedTheme,
  fontSizePx: number,
  entityEntries: readonly EntityCompletionEntry[],
  onDocChange: (value: string, update: ViewUpdate) => void,
  pointerActiveRef: { current: boolean },
  onCursorPositionChangeRef: {
    current: ((position: number, doc: string) => void) | undefined
  },
  suppressCursorReportRef: { current: boolean },
  yamlSelectionRef?: { current: StoredEditorSelection },
  templatePreview: TemplatePreviewConfig = { enabled: true, context: { states: {} } },
  onEditorBlurRef?: { current: (() => void) | undefined },
  tooltipParent?: HTMLElement,
): EditorState {
  return EditorState.create({
    doc,
    extensions: [
      indentUnit.of('  '),
      EditorState.tabSize.of(2),
      yamlScrollContainment(),
      jinjaBraceInputHandler(),
      ...basicSetup(YAML_EDITOR_BASIC_SETUP),
      yamlCloseBrackets(),
      yamlEditorKeymap(),
      yamlWithJinja(),
      yamlScalarHighlight(),
      yamlEditorAutocompletion(),
      yamlPayloadLinter(),
      yamlEditorTooltipExtension(tooltipParent ?? document.body),
      EditorView.domEventHandlers({
        mousedown: () => {
          pointerActiveRef.current = true
        },
        mouseup: () => {
          pointerActiveRef.current = false
        },
        blur: () => {
          pointerActiveRef.current = false
          // Rendered now, as React renders a discrete event's update: inside a
          // shadow root `window.event` is unset, so React would otherwise give
          // the flushed parse default priority and render it in a later task —
          // after the queued click that caused this blur, which may unmount
          // the designer (a host navigating away) and drop it unrendered.
          flushSync(() => onEditorBlurRef?.current?.())
        },
      }),
      highlightActiveLineWhenCollapsed(),
      yamlLinkedElementCompartment.of([
        linkedElementIndexFacet.of(null),
        highlightLinkedElement(),
      ]),
      yamlTemplatePreviewCompartment.of([
        templatePreviewFacet.of(templatePreview),
        showTemplatePreview(),
      ]),
      EditorView.updateListener.of((update) => {
        if (update.selectionSet && yamlSelectionRef) {
          const { anchor, head } = update.state.selection.main
          yamlSelectionRef.current = { anchor, head }
        }

        if (
          shouldReportYamlDocChange(update.docChanged, update.transactions)
        ) {
          onDocChange(update.state.doc.toString(), update)
        }

        const onCursorPositionChange = onCursorPositionChangeRef.current
        if (!onCursorPositionChange || suppressCursorReportRef.current) {
          return
        }

        const userInitiated = update.transactions.some(
          (transaction) => transaction.annotation(Transaction.userEvent) != null,
        )
        const { main } = update.state.selection

        if (
          !shouldReportLinkedYamlCursor({
            selectionSet: update.selectionSet,
            docChanged: update.docChanged,
            viewHasFocus: update.view.hasFocus,
            pointerActive: pointerActiveRef.current,
            selectionEmpty: main.empty,
            userInitiated,
          })
        ) {
          return
        }

        onCursorPositionChange(main.head, update.state.doc.toString())
      }),
      yamlThemeCompartment.of(createYamlEditorTheme(colorScheme, fontSizePx)),
      yamlEntityIdsCompartment.of(yamlEntityIdsFacet.of(entityEntries)),
      // Editable at birth; YamlEditor's own effect reconfigures this on every
      // change of its `readOnly` prop, including the first commit.
      yamlReadOnlyCompartment.of(yamlReadOnlyExtension(false)),
    ],
  })
}
