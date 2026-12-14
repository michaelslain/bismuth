// app/src/editor/mathResult.ts
// The typeset result of a formula while its source is being edited: in the sentence for inline
// math (openMath.ts), under the source for an open `$$` block (mathBlock.ts). Plain DOM, because CodeMirror owns
// both places.
//
// Half-written LaTeX fails to parse on most keystrokes, so a failure keeps the last good result
// as it was. Once the typing has paused it dims and says what is wrong.
import { EditorView } from '@codemirror/view'
import { onMathReady, tryRenderMath } from './katexLoader'
import { mathErrorText } from './mathError'

/** How long the source stays broken before the reason shows. */
export const MATH_ERROR_DELAY_MS = 900

export class MathResult {
    readonly dom = document.createElement('div')
    private readonly math = document.createElement('div')
    private readonly note = document.createElement('div')
    private readonly displayMode: boolean
    private readonly onResize: () => void
    private timer?: ReturnType<typeof setTimeout>
    private unsub?: () => void
    private expr = ''

    /** `onResize` runs when the result changes size outside a `show` call (KaTeX landing, the
     *  reason appearing). */
    constructor(displayMode: boolean, onResize: () => void = () => {}) {
        this.displayMode = displayMode
        this.onResize = onResize
        this.dom.className = 'cm-math-result'
        this.dom.dataset.mathResult = ''
        this.math.className = 'cm-math-result-math'
        this.note.className = 'cm-math-result-note'
        this.dom.append(this.math)
        // The source keeps focus: a click here never moves the caret.
        this.dom.addEventListener('mousedown', e => e.preventDefault())
    }

    show(expr: string): void {
        if (expr === this.expr) return
        this.expr = expr
        this.render()
    }

    private render(): void {
        clearTimeout(this.timer)
        this.unsub?.()
        const out = tryRenderMath(this.expr, this.displayMode)
        if (!out) {
            this.unsub = onMathReady(() => {
                this.render()
                this.onResize()
            })
            return
        }
        this.note.remove()
        if ('html' in out) {
            this.dom.removeAttribute('data-broken')
            this.math.innerHTML = out.html
            return
        }
        this.timer = setTimeout(() => {
            this.dom.setAttribute('data-broken', '')
            this.note.textContent = mathErrorText(out.error)
            this.dom.append(this.note)
            this.onResize()
        }, MATH_ERROR_DELAY_MS)
    }

    destroy(): void {
        clearTimeout(this.timer)
        this.unsub?.()
    }
}

export const mathResultTheme = EditorView.theme({
    '.cm-math-result[data-broken] .cm-math-result-math': { opacity: '0.45' },
    '.cm-math-result-note': {
        'font-family': 'var(--ui-font-stack)',
        'font-size': 'var(--fs-ui)',
        'line-height': 'var(--row-h)',
        color: 'var(--text-muted)',
    },
})
