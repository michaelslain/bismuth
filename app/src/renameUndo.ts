// app/src/renameUndo.ts
// A rename, from a tree row or a note's title, that can be taken back. The file tree holds the undo stack,
// so it is told and takes the entry. With no tree on screen, a rename that changed links says so in a toast
// whose undo works on its own.
import type { MovedLinks } from '../../core/src/linkFollow'
import { api } from './api'
import { flushBeforeMove } from './editorRegistry'
import { moveOpen } from './pendingMoves'
import { linksSaid, renameMessage, undoTarget, type TreeUndo } from './treeUndo'
import { pushFailureToast, pushToast } from './ui/toastStore'

export const RENAMED = 'bismuth-renamed'
export type Renamed = { undo: TreeUndo & { kind: 'move' }; links: MovedLinks }

/** Whether `path` still has the name a new note or folder is made under. */
export const isPlaceholderName = (path: string): boolean =>
    /^(Untitled|New Folder)( \d+)?(\.[a-z.]+)?$/.test(path.split('/').pop()!)

/** Tell the file tree of a rename that has landed. `undo` was made before the move was asked for. */
export function announceRename(undo: Renamed['undo'], links: MovedLinks): void {
    const event = new CustomEvent<Renamed>(RENAMED, { detail: { undo, links }, cancelable: true })
    // a tree that takes it cancels the event: its stack holds the undo, and it says what is to be said
    if (!window.dispatchEvent(event) || !linksSaid(links)) return
    let done = false
    pushToast(renameMessage(undo.from, undo.to, links), {
        action: {
            label: 'Undo',
            onClick: () => {
                if (done) return
                done = true
                void renameBack(undo)
            },
        },
    })
}

async function renameBack(undo: Renamed['undo']): Promise<void> {
    const from = undo.to
    const to = undoTarget(undo)
    if (from === to) return
    try {
        // a taken name is refused before the tabs are told
        if ((await api.tree()).some(e => e.path === to)) throw new Error(`${to} already exists`)
        await flushBeforeMove(from)
        let links: MovedLinks = { notes: [], left: [] }
        await moveOpen(from, to, async () => (links = await api.move(from, to)))
        pushToast(`Renamed back to ${to.split('/').pop()}${linksSaid({ notes: [], left: links.left })}`)
    } catch (e) {
        pushFailureToast(`Rename failed: ${(e as Error).message}`, e)
    }
}
