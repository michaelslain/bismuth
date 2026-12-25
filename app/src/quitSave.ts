// What a window does when the app is about to quit or the window to close: save everything, then let the
// desktop shell go on (app/src-tauri/src/quit.rs). The page's own unload events cannot do this: a quit on
// macOS ends the process without firing any.
import { flushAll } from './editorRegistry'
import { isTauri } from './platform'
import { recordError } from './recordError'
import { writesLanded, writesSent } from './writesUnderWay'

const SAVE = 'save-before-quit'

// What is typed while a save runs needs a round of its own; a save that keeps failing must not go on forever.
const ROUNDS = 5

/** Resolves once every note, sheet, drawing and tag edit is on disk, or could not be saved. */
export async function saveEverything(): Promise<void> {
    for (let round = 0; round < ROUNDS; round++) {
        const before = writesSent()
        commitTyping()
        await flushAll()
        await writesLanded()
        if (writesSent() === before) return
    }
}

/** Hand text and ink a view has not passed on yet to the document it belongs to. */
function commitTyping(): void {
    // a table cell, a card or a book page keeps its text until it loses focus; an input or a
    // note's title is left alone, since a name renames its file when it loses focus
    const at = document.activeElement
    if (at instanceof HTMLElement && at !== document.body && !at.matches('input, [data-name-field]')) at.blur()
    // ink drawn in a note joins it when the window loses focus
    window.dispatchEvent(new Event('blur'))
}

/** Have the shell ask this window to save before it goes. Resolves to a function that stops it. */
export async function answerQuits(): Promise<() => void> {
    if (!isTauri()) return () => {}
    try {
        const { invoke } = await import('@tauri-apps/api/core')
        const { getCurrentWindow } = await import('@tauri-apps/api/window')
        const stop = await getCurrentWindow().listen<number>(SAVE, async e => {
            await saveEverything().catch(err => recordError('save before quit failed', err))
            await invoke('saved_before_quit', { id: e.payload })
        })
        await invoke('answers_quits')
        return stop
    } catch (e) {
        recordError('answering quits failed', e)
        return () => {}
    }
}
