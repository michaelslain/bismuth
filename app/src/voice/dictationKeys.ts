import { focusedNoteEditor } from '../editorRegistry'
import { matchesKeybinding } from '../keybindings'
import { settings } from '../settings'
import { modalOpen } from '../ui/modalStack'
import { isDismissKey } from '../ui/widgetKeys'
import { dictating, dropLastWords, stopDictation, toggleDictation } from './dictation'

/** The dismiss key while dictation is on: stops it, or gives up on last words that take long. False when
 *  there is nothing to stop. */
export function stopOnDismiss(): boolean {
    // An open modal owns the dismiss key, even while the note still has focus.
    if (modalOpen()) return false
    if (!dictating()) return dropLastWords()
    void stopDictation()
    return true
}

/** The window's dictation keys: `dictate` starts and stops it, and the dismiss key stops it unless
 *  something on top (a menu, a modal, a completion list) has that key first. True when the key was used.
 *  Anywhere else a person types keeps its keys, except to stop. */
export function handleDictationKey(e: KeyboardEvent): boolean {
    let used = false
    if (matchesKeybinding(e, settings.keybindings.dictate)) {
        used = dictating() || !typingElsewhere(e.target)
        if (used) void toggleDictation()
    } else if (isDismissKey(e) && !e.defaultPrevented && !modalOpen()) used = stopOnDismiss()
    if (used) e.preventDefault()
    return used
}

/** In a form field, or in an editor that is not the note's (the chat's composer). */
function typingElsewhere(target: EventTarget | null): boolean {
    const el = target as Partial<Element> | null
    if (/^(INPUT|TEXTAREA)$/.test(el?.tagName ?? '')) return true
    const editor = el?.closest?.('.cm-editor')
    return !!editor && !focusedNoteEditor()?.view.dom.contains(editor)
}
