// app/src/editor/mathBoxHost.tsx
// Shows MathBox while a formula is open (openMath.ts) and carries its edits back to the document.
import type { Extension } from '@codemirror/state'
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import { createSignal } from 'solid-js'
import { render } from 'solid-js/web'
import MathBox from './MathBox'
import { offsetAt } from './mathClick'
import { mathEntry } from './mathEntry'
import {
    closeOpenMath,
    openMath,
    openMathField,
    openTex,
    takesLines,
    writeOpenMath,
    type OpenMath,
} from './openMath'

const [NONE, SAME] = [() => {}, { equals: false as const }]

class MathBoxHost {
    private shown: number | null = null
    private dispose = NONE
    private setTex: (tex: string) => void = NONE
    private setAt: (at: number) => void = NONE

    constructor(private readonly view: EditorView) {
        // On the way down: CodeMirror leaves a press on a widget to the widget.
        view.contentDOM.addEventListener('mousedown', this.press, true)
    }

    update(u: ViewUpdate) {
        const open = openMath(u.state)
        if (open && open.id === this.shown) {
            if (u.docChanged) this.setTex(openTex(u.state, open))
            return
        }
        if (!open && this.shown === null) return
        this.hide()
        if (!open) return
        this.shown = open.id
        // After this update has drawn the formula the box hangs from.
        queueMicrotask(() => this.shown === open.id && this.show(open))
    }

    destroy() {
        this.view.contentDOM.removeEventListener('mousedown', this.press, true)
        this.hide()
    }

    private anchor = () =>
        this.view.contentDOM.querySelector<HTMLElement>('[data-open-math]') ?? undefined

    private show(open: OpenMath) {
        const { view } = this
        const [tex, setTex] = createSignal(openTex(view.state, open))
        const [at, setAt] = createSignal(open.at, SAME)
        this.setTex = setTex
        this.setAt = setAt
        this.dispose = render(
            () => (
                <MathBox
                    anchor={this.anchor}
                    tex={tex()}
                    multiline={takesLines(view.state, open)}
                    at={at()}
                    typed={open.typed}
                    onChange={next => writeOpenMath(view, open.id, next)}
                    onLeave={side => closeOpenMath(view, open.id, side)}
                    onBlur={() => this.away(open.id)}
                />
            ),
            document.createElement('div'),
        )
    }

    private hide() {
        this.shown = null
        const dispose = this.dispose
        this.dispose = this.setTex = this.setAt = NONE
        // The box may be what is calling: let its event finish first.
        queueMicrotask(dispose)
    }

    /** The box held the focus for the editor, so the editor's own hosts (a table cell, which saves
     *  when focus leaves it) have yet to hear that it went. */
    private away(id: number) {
        if (openMath(this.view.state)?.id !== id) return
        closeOpenMath(this.view, id, 'away')
        const { contentDOM } = this.view
        const relatedTarget = contentDOM.ownerDocument.activeElement
        if (relatedTarget === contentDOM) return
        contentDOM.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget }))
    }

    /** A click on the open formula moves the box's caret to that symbol. */
    private press = (event: MouseEvent) => {
        const dom = (event.target as Element | null)?.closest?.('[data-open-math]')
        const open = openMath(this.view.state)
        if (!dom || !open || event.button !== 0) return
        event.preventDefault()
        event.stopPropagation()
        const at = offsetAt(dom, openTex(this.view.state, open), event.clientX, event.clientY)
        if (at !== null) this.setAt(at)
    }
}

const host = ViewPlugin.fromClass(MathBoxHost)

const theme = EditorView.theme({
    '.cm-math-open': {
        'border-radius': 'var(--r-0)',
        'background-color': 'var(--state-selected-bg)',
        'box-decoration-break': 'clone',
        '-webkit-box-decoration-break': 'clone',
    },
    '.cm-math-open, .cm-math-open > *': { display: 'inline' },
    // An open display formula sits where it does closed: a full-width box at the left, with the same
    // margin, `inline-block` for the reason `.cm-math-display` gives (no empty row above it).
    '.cm-math-open.cm-math-open-display': {
        display: 'inline-block',
        'vertical-align': 'top',
        width: '100%',
        'box-sizing': 'border-box',
        padding: '0.15em 0',
    },
    '.cm-math-open .katex-display': { 'text-align': 'left', margin: '0.25em 0' },
    '.cm-math-open .katex-display > .katex': { 'text-align': 'left' },
    // The box says why; the sentence only dims.
    '.cm-math-open .cm-math-result-note': { display: 'none' },
    '.cm-math-open[data-empty]::before': { content: '"…"', color: 'var(--text-muted)' },
})

/** Inline math edited in a box under the typeset formula. */
export const mathBox: Extension = [openMathField, mathEntry, host, theme]
