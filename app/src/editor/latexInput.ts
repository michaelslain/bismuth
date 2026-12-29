// app/src/editor/latexInput.ts
// The editor inside MathBox: LaTeX alone, with no `$` around it, carrying the same colors, `\`
// suggestions, bracket pairs and Tab stops a formula has in a `$$` block.
import { autocompletion, acceptCompletion, completionStatus, startCompletion } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { Annotation, EditorSelection, EditorState, Prec, Transaction } from '@codemirror/state'
import { Decoration, EditorView, keymap, tooltips, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import { autoCloseBrackets } from './autoCloseBrackets'
import { completionTheme } from './completionDisplay'
import { paneTooltipSpace } from './completionSpace'
import { cursor } from './cursorTheme'
import { latexHighlightTheme, latexTokenDecorations } from './latexHighlight'
import { wholeDocIsMath } from './mathAt'
import { mathCommandSource } from './mathComplete'
import { nextMathField, previousMathField } from './mathFields'
import { buildSettingsKeymap } from './settingsKeymap'
import { isConfirmBackKey, isConfirmKey } from '../ui/widgetKeys'

export type LatexInputOptions = {
    parent: HTMLElement
    tex: string
    /** A display formula, which may run over several lines. */
    multiline?: boolean
    onChange: (tex: string) => void
    /** The caret walked out of the LaTeX, or the writer said it is done. */
    onLeave: (side: 'before' | 'after') => void
    /** Focus went somewhere else. */
    onBlur: () => void
}

/** A formula holds no bare `$`, and pasted LaTeX often brings its own. An inline formula is one
 *  line; a display formula keeps the lines it was pasted with. */
export const withoutDollars = (text: string, multiline = false) => {
    const bare = text.replace(/(\\.)|\$/gs, (_, escaped?: string) => escaped ?? '')
    return multiline ? bare.replace(/^\s*\n|\n\s*$/g, '') : bare.replace(/\s*\n\s*/g, ' ')
}

const colors = ViewPlugin.fromClass(
    class {
        decorations
        constructor(view: EditorView) {
            this.decorations = colored(view.state)
        }
        update(u: ViewUpdate) {
            if (u.docChanged) this.decorations = colored(u.state)
        }
    },
    { decorations: v => v.decorations },
)
const colored = (state: EditorState) =>
    Decoration.set(latexTokenDecorations(0, state.doc.toString()), true)

const theme = EditorView.theme({
    '&': { color: 'var(--fg)' },
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': {
        fontFamily: 'var(--ui-font-stack)',
        fontSize: 'var(--code-font-size)',
        lineHeight: 'var(--prose-row)',
        // The suggestion list hangs below the box.
        overflow: 'visible',
    },
    '.cm-content, .cm-line': { padding: '0' },
    '.cm-selectionBackground, .cm-content ::selection': { backgroundColor: 'var(--selection)' },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
        backgroundColor: 'var(--selection)',
    },
})

/** Marks the line the shifted confirm key adds to a display formula. */
const addLine = Annotation.define<true>()

/** A display formula takes a line only from the shifted confirm key, a paste or undo: never from
 *  Enter or another key CodeMirror binds to a new line. */
const mayAddLine = (tr: Transaction) =>
    !!tr.annotation(addLine) || tr.isUserEvent('input.paste') || tr.isUserEvent('undo') || tr.isUserEvent('redo')

const suggesting = (view: EditorView) => completionStatus(view.state) === 'active'

export function createLatexInput(opts: LatexInputOptions): EditorView {
    const leave = (side: 'before' | 'after') => {
        opts.onLeave(side)
        return true
    }
    const atEdge = (view: EditorView, dir: 1 | -1) => {
        const { empty, head } = view.state.selection.main
        return empty && head === (dir > 0 ? view.state.doc.length : 0)
    }
    const input = new EditorView({
        parent: opts.parent,
        state: EditorState.create({
            doc: opts.tex,
            extensions: [
                wholeDocIsMath.of(true),
                history(),
                cursor,
                colors,
                latexHighlightTheme,
                theme,
                autoCloseBrackets,
                autocompletion({ override: [mathCommandSource()], icons: false, selectOnOpen: true }),
                completionTheme,
                tooltips({ position: 'fixed' }),
                paneTooltipSpace,
                EditorView.lineWrapping,
                EditorView.contentAttributes.of({ 'aria-label': 'LaTeX' }),
                EditorView.clipboardInputFilter.of(text => withoutDollars(text, opts.multiline)),
                // A `$…$` span can already run over lines; typing never adds one. A display
                // formula takes a new line on the shifted confirm key.
                EditorState.transactionFilter.of(tr =>
                    tr.newDoc.lines > tr.startState.doc.lines && !(opts.multiline && mayAddLine(tr))
                        ? []
                        : tr,
                ),
                EditorView.inputHandler.of((view, from, _to, text) => {
                    if (text !== '$') return false
                    const escaped = /\\*$/.exec(view.state.sliceDoc(0, from))![0].length % 2 === 1
                    return !escaped && leave('after')
                }),
                Prec.highest(
                    buildSettingsKeymap([
                        { id: 'accept-completion', run: acceptCompletion },
                        {
                            id: 'math-next-field',
                            run: v => (!atEdge(v, 1) && nextMathField(v)) || leave('after'),
                        },
                        {
                            id: 'math-previous-field',
                            run: v => (!atEdge(v, -1) && previousMathField(v)) || leave('before'),
                        },
                    ]),
                ),
                Prec.highest(
                    keymap.of([
                        { key: 'ArrowRight', run: v => atEdge(v, 1) && leave('after') },
                        { key: 'ArrowLeft', run: v => atEdge(v, -1) && leave('before') },
                        { key: 'Backspace', run: v => !v.state.doc.length && leave('after') },
                    ]),
                ),
                // The dismiss key is the popover's own (MathBox.tsx).
                Prec.highest(
                    EditorView.domEventHandlers({
                        keydown: (e, v) => {
                            if (suggesting(v)) return false
                            if (opts.multiline && isConfirmBackKey(e)) {
                                e.preventDefault()
                                v.dispatch(v.state.replaceSelection('\n'), {
                                    annotations: addLine.of(true),
                                    userEvent: 'input.type',
                                    scrollIntoView: true,
                                })
                                return true
                            }
                            if (!isConfirmKey(e)) return false
                            e.preventDefault()
                            return leave('after')
                        },
                    }),
                ),
                keymap.of([...defaultKeymap, ...historyKeymap]),
                EditorView.updateListener.of(u => {
                    if (u.docChanged) opts.onChange(u.state.doc.toString())
                }),
                EditorView.domEventHandlers({
                    // Switching windows keeps the element focused, and the box open.
                    blur: () => {
                        queueMicrotask(() => {
                            const root = input.root as Document | ShadowRoot
                            if (root.activeElement !== input.contentDOM) opts.onBlur()
                        })
                    },
                }),
            ],
        }),
    })
    return input
}

/** Focuses the input with the caret `at`, typing `typed` there as a person would, so a `{` gets its
 *  pair and a `\` its suggestions. */
export function enterLatexInput(input: EditorView, at: number, typed?: string): void {
    input.focus()
    input.dispatch({ selection: EditorSelection.cursor(Math.min(at, input.state.doc.length)) })
    if (!typed) return
    const { head } = input.state.selection.main
    const plain = () => input.state.update(input.state.replaceSelection(typed), { userEvent: 'input.type' })
    const handled = input.state
        .facet(EditorView.inputHandler)
        .some(h => h(input, head, head, typed, plain))
    if (!handled) input.dispatch(plain())
    if (typed === '\\') startCompletion(input)
}

/** Takes LaTeX that changed outside the box (an undo in another pane), keeping the caret. */
export function syncLatexInput(input: EditorView, tex: string): void {
    if (input.state.doc.toString() === tex) return
    const head = Math.min(input.state.selection.main.head, tex.length)
    input.dispatch({
        changes: { from: 0, to: input.state.doc.length, insert: tex },
        selection: { anchor: head },
        annotations: Transaction.addToHistory.of(false),
        filter: false,
    })
}
