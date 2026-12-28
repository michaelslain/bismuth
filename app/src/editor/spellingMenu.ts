// app/src/editor/spellingMenu.ts
// The right-click menu of a mark in a field that is not CodeMirror (a plain input, the rich-text
// field): the note's fix rows, then Copy, Cut and Paste, which the menu it replaces had. Off a mark
// the field keeps its own menu.
import type { TextMark } from './harper'
import type { EditorMenuEvent, EditorMenuItem } from './contextMenu'
import { markFieldMenu } from './fieldMenu'

export type SpellingMenuHost = {
    /** Put `text` in place of the marked words, if they still stand there. */
    fix: (text: string) => void
    /** The selected text, '' for none. */
    selected: () => string
    /** Put `text` in place of the selection. */
    insert: (text: string) => void
    focus: () => void
}

/** The rows. Exported for the test. */
export function spellingMenuItems(mark: TextMark, host: SpellingMenuHost): EditorMenuItem[] {
    const copy = () => void navigator.clipboard?.writeText(host.selected())
    const rows: EditorMenuItem[] = mark.fixes.map(fix => ({
        label: fix.name,
        icon: 'Wrench',
        onSelect: () => {
            host.focus()
            if (fix.replacement === undefined) fix.run()
            else host.fix(fix.replacement)
        },
    }))
    const empty = host.selected() === ''
    return [
        ...rows,
        {
            label: 'Copy',
            keybinding: 'copy',
            icon: 'Copy',
            separatorBefore: true,
            disabled: empty,
            onSelect: () => {
                copy()
                host.focus()
            },
        },
        {
            label: 'Cut',
            keybinding: 'cut',
            icon: 'Scissors',
            disabled: empty,
            onSelect: () => {
                copy()
                host.focus()
                host.insert('')
            },
        },
        {
            label: 'Paste',
            keybinding: 'paste',
            icon: 'Clipboard',
            onSelect: () => {
                host.focus()
                void navigator.clipboard
                    ?.readText()
                    .then(text => text && host.insert(text))
                    .catch(() => {
                        /* clipboard blocked — no-op */
                    })
            },
        },
    ]
}

export function openSpellingMenu(e: MouseEvent, mark: TextMark, host: SpellingMenuHost): void {
    e.preventDefault()
    e.stopPropagation() // don't also pop the pane's own menu
    markFieldMenu()
    window.dispatchEvent(
        new CustomEvent<EditorMenuEvent>('bismuth-context-menu', {
            detail: { x: e.clientX, y: e.clientY, items: spellingMenuItems(mark, host) },
        }),
    )
}
