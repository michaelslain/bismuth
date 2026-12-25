// What a window does when the app is about to quit or the window to close: save everything, then let the
// desktop shell go on (app/src-tauri/src/quit.rs), or keep the window when something could not be saved.
// The page's own unload events cannot do this: a quit on macOS ends the process without firing any.
import { basename } from './fileIntake'
import { allSaves, NotSaved } from './editorRegistry'
import { isTauri } from './platform'
import { recordError } from './recordError'
import { dismissToast, pushToast, toasts } from './ui/toastStore'
import { writesLanded, writesLost, writesSent } from './writesUnderWay'

const SAVE = 'save-before-quit'
const STAYS = 'stays-open'

// What is typed while a save runs needs a round of its own; a save that keeps failing must not go on forever.
const ROUNDS = 5

/** What is not on disk after this long counts as not saved. Under the four seconds the shell waits for an
 *  answer (`LIMIT` in quit.rs), after which it goes on without one: a hidden page's timer may run a second late. */
const LIMIT = 2500

/** Save every note, sheet, drawing, tag edit and typed value. Resolves to the files that are not on disk
 *  after it: none when all is saved, '' for an edit whose file is not known. */
export async function saveEverything(): Promise<string[]> {
    const lost = writesLost()
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<'late'>(resolve => (timer = setTimeout(resolve, LIMIT, 'late')))
    try {
        for (let round = 0; round < ROUNDS; round++) {
            const before = writesSent()
            commitTyping()
            const saves = allSaves()
            const left = new Map(saves.map(s => [s, [s.path]]))
            const flushed = Promise.all(
                saves.map(async save => {
                    try {
                        await save.run()
                        left.delete(save)
                    } catch (e) {
                        if (e instanceof NotSaved) left.set(save, e.paths)
                    }
                }),
            )
            const ended = await Promise.race([flushed.then(writesLanded), late])
            const typed = writesLost() > lost ? [''] : []
            if (left.size) return [...new Set([...[...left.values()].flat(), ...typed])]
            if (ended === 'late') return ['']
            if (writesSent() === before) break
        }
        return writesLost() > lost ? [''] : []
    } finally {
        clearTimeout(timer)
    }
}

/** Hand text and ink a view has not passed on yet to the document it belongs to. */
function commitTyping(): void {
    // a table cell, a card or a book page keeps its text until it loses focus, and so does an input that
    // holds a value; any other input or a note's title is left alone, since a name renames its file then
    const at = document.activeElement
    // an empty value may be half of a change ('-' on the way to '-3' reads as empty): what is stored stays
    const kept = at instanceof HTMLInputElement ? !at.matches('[data-value-field]') || at.value === '' : at?.matches('[data-name-field]')
    if (at instanceof HTMLElement && at !== document.body && !kept) at.blur()
    // ink drawn in a note joins it when the window loses focus
    window.dispatchEvent(new Event('blur'))
}

let warning: number | undefined
// what the warning on screen names
let warnedOf: string[] = []

/** Save everything before the window goes. False when something could not be saved: the window stays and
 *  says what. Asked again while it says so, the answer is true unless something else could not be saved. */
export async function mayLeave(how: 'Quit' | 'Close' = 'Quit'): Promise<boolean> {
    const told = toasts().some(t => t.id === warning) ? warnedOf : []
    const lost = writesLost()
    const unsaved = await saveEverything().catch(e => {
        recordError('save before quit failed', e)
        return ['']
    })
    // a typed value lost just now is never the one the warning was about
    if (writesLost() === lost && unsaved.every(p => told.includes(p))) {
        if (unsaved.length === 0 && warning !== undefined) dismissToast(warning)
        return true
    }
    if (warning !== undefined) dismissToast(warning)
    const names = unsaved.filter(Boolean).map(p => basename(p))
    const what = names.length === 0 ? 'your last edit' : names.join(', ') + (names.length < unsaved.length ? ' and another edit' : '')
    const it = unsaved.length > 1 ? 'them' : 'it'
    const message = `Couldn't save ${what}. ${how} again to leave without ${it}.`
    recordError('save before quit failed', message)
    warnedOf = [...told, ...unsaved]
    warning = pushToast(message, { ttl: 0, tone: 'danger' })
    return false
}

/** Have the shell ask this window to save before it goes. Resolves to a function that stops it. */
export async function answerQuits(): Promise<() => void> {
    if (!isTauri()) return () => {}
    try {
        const { invoke } = await import('@tauri-apps/api/core')
        const { getCurrentWindow } = await import('@tauri-apps/api/window')
        const stop = await getCurrentWindow().listen<{ id: number; closing: boolean }>(SAVE, async e => {
            const { id, closing } = e.payload
            await invoke('saved_before_quit', { id, go: await mayLeave(closing ? 'Close' : 'Quit') })
        })
        // another window's page may be the one that could not save
        const stopStays = await getCurrentWindow().listen(STAYS, () => window.dispatchEvent(new Event('bismuth-stays-open')))
        await invoke('answers_quits')
        return () => (stop(), stopStays())
    } catch (e) {
        recordError('answering quits failed', e)
        return () => {}
    }
}
