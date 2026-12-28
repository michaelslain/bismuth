// app/src/editor/livePreview/domHandlers.ts
import { EditorView } from '@codemirror/view'
import { todayISO } from '../../../../core/src/dates'
import { takesEdits } from '../columnHost'
import { repeatsAt, setTaskBox, taskBoxAt } from '../taskBox'
import { openTaskStatusMenu } from '../../taskStatusMenu'
import { findCodeBlock, setActiveCodeEffect } from './codeBlocks'

export const liveDomHandlers = EditorView.domEventHandlers({
    dblclick: (e, view) => {
        const pos = view.posAtCoords({
            x: (e as MouseEvent).clientX,
            y: (e as MouseEvent).clientY,
        })
        if (pos == null) return false
        const block = findCodeBlock(
            view.state,
            view.state.doc.lineAt(pos).number,
        )
        if (!block) return false
        view.dispatch({ effects: setActiveCodeEffect.of(block.open) })
        return false // let the default word-selection happen too
    },
    mousedown: (e, view) => {
        const target = e.target as HTMLElement
        // Left-click only for the toggle. A right-click also fires mousedown (button 2) — without
        // this guard it would toggle the task BEFORE the contextmenu handler reads its status.
        // When that right-click lands on a checkbox, also preventDefault so the browser doesn't
        // place the caret on that line (which would move the cursor + reveal the raw source);
        // the status menu then opens without disturbing the cursor.
        if ((e as MouseEvent).button !== 0) {
            if (target.closest('.cm-task-checkbox')) e.preventDefault()
            return false
        }
        // Click a rendered HTML block → drop the cursor into it so it reveals raw
        // source for editing (the field collapses the widget while the cursor is
        // inside). Ignore clicks on links inside it (let them navigate).
        const htmlBlock = target.closest('.cm-html-block') as HTMLElement | null
        if (htmlBlock && !target.closest('a')) {
            const from = Number(htmlBlock.getAttribute('data-from'))
            if (Number.isFinite(from)) {
                e.preventDefault()
                view.dispatch({ selection: { anchor: from } })
                view.focus()
                return true
            }
        }
        const mark = target.closest('.cm-task-checkbox')
        // A page that is only read (an inbox message, a chat reply) keeps its boxes as written.
        if (!mark || !takesEdits(view.state)) return false
        e.preventDefault() // keep cursor put so the line stays in preview mode
        // posAtDOM returns the replace-widget's anchor (markerStart), which is enough to identify the line.
        const pos = view.posAtDOM(mark as HTMLElement)
        const box = taskBoxAt(view.state, pos)
        if (!box) return false
        // The first click of a double click put the next occurrence under the pointer: the second
        // must not complete that one too.
        if ((e as MouseEvent).detail > 1 && repeatsAt(view.state, pos)) return true
        // Clicking only toggles done ⇄ not-done. In-progress ([/]) and cancelled ([-])
        // are set via the right-click status menu (contextmenu handler below).
        const next = box.char === 'x' || box.char === 'X' ? ' ' : 'x'
        const spec = setTaskBox(view.state, pos, next, todayISO())
        if (spec) view.dispatch(spec)
        return true
    },
    // Right-click a checkbox → status menu (To do / In progress / Done / Cancelled, current
    // omitted). Edits the box in-buffer (the editor persists it), so it round-trips every
    // status — unlike the click toggle, which only flips done ⇄ todo.
    contextmenu: (e, view) => {
        const target = e.target as HTMLElement
        const mark = target.closest('.cm-task-checkbox')
        if (!mark || !takesEdits(view.state)) return false // not a checkbox to change — let the normal (pane) context menu handle it
        const pos = view.posAtDOM(mark as HTMLElement)
        const box = taskBoxAt(view.state, pos)
        if (!box) return false
        const words = view.state.doc.lineAt(pos).text
        e.preventDefault()
        e.stopPropagation() // don't also open the pane's context menu
        openTaskStatusMenu(
            (e as MouseEvent).clientX,
            (e as MouseEvent).clientY,
            box.char,
            char => {
                // The note may have changed under the open menu: write only on the task it opened for.
                const now = mark.isConnected ? view.posAtDOM(mark as HTMLElement) : pos
                if (now > view.state.doc.length || view.state.doc.lineAt(now).text !== words) return
                const spec = setTaskBox(view.state, now, char, todayISO())
                if (spec) view.dispatch(spec)
            },
        )
        return true
    },
})
