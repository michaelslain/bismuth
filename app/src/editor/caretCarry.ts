// app/src/editor/caretCarry.ts
//
// The caret of a note that is renamed in Finder while the person types in it. The tab follows the note
// to its new path, which takes the old editor away and builds another; the caret, the selection and the
// keys typed in between cross over here. An editor left for any other reason (another tab, a closed
// pane) leaves nothing, so opening a note never takes the focus.

import { deleteCharBackward } from '@codemirror/commands'
import { ChangeSet, type EditorSelection } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { focusAtCaret, noteViewOf } from './columnHost'
import { columnAt, columnsIn } from './columnsDoc'
import { followMoves, moveMark, type MoveMark } from './moveTrail'
import { minimalChange } from './normalizeFrontmatter'

export interface CarriedCaret {
    /** The pane the note was typed in: the same note open in another pane does not take it. */
    pane: string | undefined
    /** The buffer the selection was made in. */
    text: string
    /** What `text` is a change from, and the file that was read from (`saver.base()`, `baseFile()`). */
    base: string | undefined
    file: string | undefined
    selection: EditorSelection
    /** Settles once the buffer's saves are over: the note read after it holds the typing. */
    saved: Promise<unknown>
}

/** Saves that take longer than this are not waited for: the note opens as any note does, without the caret. */
const WAIT_MS = 5000
/** How long after them the note's editor may still start: the pane may have gone to something else. */
const CLAIM_MS = 1000

type Waiting = Omit<CarriedCaret, 'saved'> & {
    path: string
    mark: MoveMark
    /** The keys typed meanwhile, in order. */
    keys: string[]
    /** True once the note holds the typing, false when the caret was given up. */
    ready: Promise<boolean>
    /** Its editor is being built. */
    claimed: boolean
    /** That editor went away unbuilt: given up unless another one starts soon. */
    release: () => void
    stop: () => void
}

let waiting: Waiting | null = null

/** Whether the caret is in `view` or in one of its side by side columns, the app's window in front or
 *  not (a rename in Finder puts it behind). */
export function holdsCaret(view: EditorView): boolean {
    const el = (view.root as Document | ShadowRoot).activeElement
    if (el === view.contentDOM) return true
    const inner = el instanceof HTMLElement && view.contentDOM.contains(el) ? EditorView.findFromDOM(el.closest<HTMLElement>('.cm-editor') ?? el) : null
    // a table cell's editor is not a column: the note does not know its caret
    return !!inner && inner !== view && inner.contentDOM === el && noteViewOf(inner) === view
}

/** Whether the caret is at the start of a column, where Backspace takes nothing. */
function atColumnStart({ state }: EditorView): boolean {
    const { anchor, head, empty } = state.selection.main
    return empty && columnAt(columnsIn(state.doc), { anchor, head }, true)?.anchor === 0
}

const nothingFocused = (): boolean => !document.activeElement || document.activeElement === document.body

/** The editor goes away and its note is at `path` now. */
export function leaveCaret(path: string, caret: CarriedCaret): void {
    waiting?.stop()
    const keys: string[] = []
    const onKey = (e: KeyboardEvent): void => {
        if (!nothingFocused() || e.isComposing || e.ctrlKey || e.metaKey) return
        if (e.key !== 'Enter' && e.key !== 'Backspace' && [...e.key].length !== 1) return
        e.preventDefault()
        e.stopImmediatePropagation()
        keys.push(e.key)
    }
    let settle!: (ready: boolean) => void
    const ready = new Promise<boolean>(resolve => (settle = resolve))
    const timer = setTimeout(() => mine.stop(), WAIT_MS)
    const mine: Waiting = {
        ...caret,
        path,
        claimed: false,
        release: () => {
            mine.claimed = false
            setTimeout(() => mine.claimed || mine.stop(), CLAIM_MS)
        },
        mark: moveMark(),
        keys,
        ready,
        stop: () => {
            clearTimeout(timer)
            settle(false)
            window.removeEventListener('keydown', onKey, true)
            if (waiting === mine) waiting = null
        },
    }
    window.addEventListener('keydown', onKey, true)
    waiting = mine
    const over = () => {
        settle(true)
        if (!mine.claimed) mine.release()
    }
    void caret.saved.then(over, over)
}

/** The caret on its way to `path` in `pane`, or null. Another note opened in that pane gives it up. */
export function awaitedCaret(path: string, pane: string | undefined): Waiting | null {
    const caret = waiting
    if (!caret || caret.pane !== pane) return null
    // the note may have been renamed again before its editor was built
    if (followMoves(caret.path, caret.mark) !== path) {
        caret.stop()
        return null
    }
    caret.claimed = true
    return caret
}

/** Put `caret` and what was typed meanwhile into the editor built for its note. The focus goes with
 *  them unless the person moved it elsewhere. */
export function restoreCaret(view: EditorView, caret: Waiting): void {
    if (waiting !== caret) return
    caret.stop()
    const change = ChangeSet.of(minimalChange(caret.text, view.state.doc.toString()), caret.text.length)
    view.dispatch({ selection: caret.selection.map(change, 1) })
    if (nothingFocused()) focusAtCaret(view)
    for (const key of caret.keys) {
        if (key === 'Backspace') atColumnStart(view) || deleteCharBackward(view)
        else view.dispatch(view.state.replaceSelection(key === 'Enter' ? '\n' : key), { userEvent: 'input.type', scrollIntoView: true })
    }
}
