// app/src/editor/livePreview/domHandlers.ts
import { EditorView } from '@codemirror/view'
import { reorderAroundLine } from '../taskFold'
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
        const box = target.closest('.cm-task-checkbox')
        if (!box) return false
        e.preventDefault() // keep cursor put so the line stays in preview mode
        // posAtDOM returns the replace-widget's anchor (markerStart), which is enough to identify the line.
        const pos = view.posAtDOM(box as HTMLElement)
        const line = view.state.doc.lineAt(pos)
        const m = line.text.match(/^(\s*[-*+]\s+\[)([ xX/\\-])(\])/)
        if (!m) return false
        const innerPos = line.from + m[1].length
        // Clicking only toggles done ⇄ not-done. In-progress ([/]) and cancelled ([-])
        // are set via the right-click status menu (contextmenu handler below).
        const next = m[2] === 'x' || m[2] === 'X' ? ' ' : 'x'
        view.dispatch({
            changes: { from: innerPos, to: innerPos + 1, insert: next },
        })
        // Newly-completed tasks sink to the bottom of their list (mirrors the server's
        // /tasks/toggle reorder, which the in-editor checkbox bypasses).
        const reorder = reorderAroundLine(
            view.state,
            view.state.doc.lineAt(innerPos).number,
        )
        if (reorder) view.dispatch(reorder)
        return true
    },
    // Right-click a checkbox → status menu (To do / In progress / Done / Cancelled, current
    // omitted). Edits the box char in-buffer (the editor persists it), so it round-trips every
    // status — unlike the click toggle, which only flips done ⇄ todo.
    contextmenu: (e, view) => {
        const target = e.target as HTMLElement
        const box = target.closest('.cm-task-checkbox')
        if (!box) return false // not a checkbox — let the normal (pane) context menu handle it
        const pos = view.posAtDOM(box as HTMLElement)
        const line = view.state.doc.lineAt(pos)
        const m = line.text.match(/^(\s*[-*+]\s+\[)([ xX/\\-])(\])/)
        if (!m) return false
        const innerPos = line.from + m[1].length
        e.preventDefault()
        e.stopPropagation() // don't also open the pane's context menu
        openTaskStatusMenu(
            (e as MouseEvent).clientX,
            (e as MouseEvent).clientY,
            m[2],
            char => {
                view.dispatch({
                    changes: {
                        from: innerPos,
                        to: innerPos + 1,
                        insert: char,
                    },
                })
                const reorder = reorderAroundLine(
                    view.state,
                    view.state.doc.lineAt(innerPos).number,
                )
                if (reorder) view.dispatch(reorder)
            },
        )
        return true
    },
})
