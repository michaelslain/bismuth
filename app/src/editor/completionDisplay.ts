// app/src/editor/completionDisplay.ts
// PARENT 2 of the unified popover. CodeMirror owns the autocomplete LIST,
// filtering, and selection — we only restyle it to match the context menu:
//  - icons:false        → drop CM's default glyphs (the stray "∪"/"u" for enums)
//  - addToOptions       → prepend OUR icon (from the shared kind→icon map)
// Spread this object into each autocompletion({...}) call. It carries NO sources,
// so merging it alongside the real source configs does not conflict.
//
// The icon span comes from the shared rowDom helper (createPopoverIcon), the same
// builder the yaml-fix hover uses, so the autocomplete's icon DOM matches the menu's.
import {
    closeCompletion,
    moveCompletionSelection,
    acceptCompletion,
    completionStatus,
    type Completion,
} from '@codemirror/autocomplete'
import { Prec, type Extension } from '@codemirror/state'
import { EditorView, keymap, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import { paneTooltipSpace } from './completionSpace'
import { completionIcon } from '../ui/popover/iconMap'
import { createPopoverIcon } from '../ui/popover/rowDom'
import { matchesKeybinding } from '../keybindings'
import { settings } from '../settings'

/** A completion that overrides its row glyph with a specific icon NAME
 *  (instead of deriving it from `type`). Used for icon-name suggestions (each row
 *  shows its own icon) and path suggestions (Folder vs File). `iconName` is read
 *  by the render hook below; CM ignores unknown fields. */
export type IconedCompletion = Completion & { iconName?: string }

/** Whether the completion popup is on screen, the moment after a key in which its list is still
 *  updating included. `completionStatus` says "pending" then, and also after any typing that opens
 *  none. The popup is what sets this attribute (@codemirror/autocomplete, `makeAttrs`). */
export const completionShown = (view: EditorView): boolean =>
    completionStatus(view.state) !== null &&
    view.contentDOM.getAttribute('aria-haspopup') === 'listbox'

const completionUpdating = (view: EditorView): boolean =>
    completionShown(view) && completionStatus(view.state) === 'pending'

const MODIFIERS = ['Shift', 'Control', 'Alt', 'Meta', 'CapsLock']
const MOVES = ['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp']

/** The keys of a popup whose list is updating (100 ms after a letter, longer when a note has to be
 *  read). The one that takes a row waits for the new list and takes its highlighted row; when that list is
 *  empty the popup closes, and the key does what it does without one. Characters typed meanwhile are
 *  put in after that. Any other key or edit ends the wait. A key that moves through the rows does
 *  nothing until they are there. */
const updatingPopupKeys = ViewPlugin.fromClass(
    class {
        waiting: KeyboardEvent | null = null
        /** What was pressed during the wait, and where the caret was. */
        held: (string | KeyboardEvent)[] = []
        at = 0
        gone = false
        constructor(readonly view: EditorView) {}

        update(u: ViewUpdate) {
            const key = this.waiting
            if (!key) return
            this.at = u.changes.mapPos(this.at, 1)
            const over = u.docChanged || u.selectionSet
            if (!over && completionStatus(u.state) === 'pending') return
            this.waiting = null
            // An update cannot start another.
            queueMicrotask(() => {
                if (this.gone) return
                if (over) return this.putHeld(this.at)
                if (completionShown(this.view)) acceptCompletion(this.view)
                else if (this.view.hasFocus) this.view.contentDOM.dispatchEvent(again(key))
                this.putHeld(this.view.state.selection.main.head)
            })
        }

        /** Ends the wait and leaves what was typed in it. */
        stop() {
            if (!this.waiting) return
            this.waiting = null
            this.putHeld(this.view.state.selection.main.head)
        }

        /** Text goes in at `at`, and takes the caret along when that is where it stands. */
        putHeld(at: number) {
            // A held Enter can start a wait of its own: what follows it stays held.
            while (this.held.length && !this.waiting) {
                const next = this.held.shift()!
                const { main } = this.view.state.selection
                if (typeof next !== 'string') {
                    if (this.view.hasFocus) this.view.contentDOM.dispatchEvent(again(next))
                    at = this.view.state.selection.main.head
                    continue
                }
                const here = main.empty && main.head === at
                this.view.dispatch({
                    changes: { from: at, insert: next },
                    selection: here ? { anchor: at + next.length } : undefined,
                    userEvent: 'input.type',
                    scrollIntoView: here,
                })
                at += next.length
            }
        }

        destroy() {
            this.gone = true
            this.waiting = null
        }
    },
    {
        eventHandlers: {
            keydown(e, view) {
                const plain = !e.altKey && !e.ctrlKey && !e.metaKey
                if (this.waiting) {
                    if (MODIFIERS.includes(e.key)) return false
                    // The key once more, or a finger that stayed on it.
                    if (e.key === this.waiting.key && (e.repeat || (!this.held.length && plain && !e.shiftKey)))
                        return true
                    if (plain && !e.isComposing && (e.key.length === 1 || e.key === 'Enter')) {
                        this.held.push(e.key === 'Enter' ? e : e.key)
                        return true
                    }
                    this.stop()
                }
                if (e.shiftKey || !plain) return false
                if (!completionUpdating(view)) return false
                if (MOVES.includes(e.key)) return true
                if (e.key !== 'Enter' && !matchesKeybinding(e, settings.keybindings['accept-completion']))
                    return false
                this.waiting = e
                this.at = view.state.selection.main.head
                return true
            },
        },
    },
)

/** For a key that acts on the whole text while a popup may be holding keys: puts those in first. */
export const releaseHeldKeys = (view: EditorView): void => view.plugin(updatingPopupKeys)?.stop()

const again = (e: KeyboardEvent) =>
    new KeyboardEvent('keydown', {
        key: e.key,
        code: e.code,
        keyCode: e.keyCode,
        shiftKey: e.shiftKey,
        bubbles: true,
        cancelable: true,
    })

// The completion popup's SPATIAL navigation contract — Escape/ArrowUp/ArrowDown/PageUp/PageDown/
// Enter — reproduced here because every `autocompletion({...})` call site now passes
// `defaultKeymap: false`. CodeMirror bundles that navigation keymap together with the keys that
// OPEN the popup (Ctrl-Space, plus the undocumented macOS Alt-`/Alt-i) as one all-or-nothing flag,
// and opening the popup must be `open-completion`'s job alone (settings.keybindings) — so the
// bundle has to be turned off entirely and only the navigation half rebuilt by hand. These bindings
// stay HARDCODED on purpose: they are the popup's menu navigation, not a named/rebindable command,
// exactly like arrow-key navigation in any other menu. At `Prec.highest` to sit where CodeMirror's
// own (now-disabled) completionKeymap used to. Spread into every `autocompletion()` call site
// alongside `completionDisplayConfig`.
export const completionNavKeymap: Extension = [
    // Here because every autocompletion() call site spreads this: each list stays inside its pane.
    paneTooltipSpace,
    // Ahead of the keymap, which finds no row to move to or take while the list is updating.
    Prec.highest(updatingPopupKeys),
    Prec.highest(
        keymap.of([
            { key: 'Escape', run: closeCompletion },
            { key: 'ArrowDown', run: moveCompletionSelection(true) },
            { key: 'ArrowUp', run: moveCompletionSelection(false) },
            { key: 'PageDown', run: moveCompletionSelection(true, 'page') },
            { key: 'PageUp', run: moveCompletionSelection(false, 'page') },
            { key: 'Enter', run: acceptCompletion },
        ]),
    ),
]

export const completionDisplayConfig = {
    icons: false as const,
    addToOptions: [
        {
            position: 20, // before the label (CM label block is at 50)
            render(completion: Completion): Node | null {
                // A per-row icon override (iconName) wins over the kind→icon map — that's
                // how an icon-name row shows its OWN icon and a path row shows Folder/File.
                // Resolve the icon NAME synchronously (pure, no DOM). A null name means the
                // kind gets no icon (e.g. enum) — return null so there's no empty slot/gap.
                const name =
                    (completion as IconedCompletion).iconName ??
                    completionIcon(completion.type)
                if (!name) return null
                // Returns immediately; the glyph fills in once the lazy chunk resolves.
                return createPopoverIcon(name)
            },
        },
    ],
}

// The autocomplete popup's look — popover container, list rows, selected row, label/detail,
// and the info tooltip — keyed off the same `--popover-*` tokens the context menu uses. This
// is the SINGLE source of truth for completion styling: both the note editor (Editor.tsx) and
// the card editor (CardEditor.tsx) include it, so any editor that wires up `autocompletion()`
// gets the identical, themed popup rather than CodeMirror's bare default.
export const completionTheme = EditorView.theme({
    // Match .bismuth-popover exactly: same radius, padding, shadow, and UI font tokens —
    // CodeMirror owns this <ul><li> DOM, so we can't share the component, only the tokens.
    '.cm-tooltip.cm-tooltip-autocomplete': {
        border: 'var(--rule-soft)',
        borderRadius: 'var(--popover-radius)',
        backgroundColor: 'var(--clear-menu, var(--menu-bg))',
        backdropFilter: 'var(--clear-blur, none)',
        boxShadow: 'var(--popover-shadow)',
        fontFamily: 'var(--popover-font)',
        minWidth: 'var(--popover-min-width)',
        overflow: 'hidden',
        padding: 'var(--popover-pad) 0',
        // Its own width, not what is left of a narrow editor it hangs from.
        width: 'max-content',
    },
    '.cm-tooltip.cm-tooltip-autocomplete > ul': {
        // A pane narrower than the list: the list takes the pane's width, its rows ellipsize.
        maxWidth: 'min(700px, calc(var(--completion-room, 95vw) - 2px))',
        minWidth: 'min(250px, calc(var(--completion-room, 95vw) - 2px))',
        // The list ends on a whole row: twelve at most (every task field), and rounded down to
        // whole rows when CodeMirror shortens it to fit the pane.
        maxHeight: 'calc(var(--row-h, 18px) * 12)',
        height: 'round(down, 100%, var(--row-h, 18px))',
    },
    // NOTE: two classes (.cm-tooltip.cm-tooltip-autocomplete) so these match CM's
    // own default li rule specificity and win — a single-class selector loses to it.
    // CM owns this <ul><li> DOM (no .bismuth-popover-row class), so it gets the same cell as every
    // other menu row by the same means: one --row-h tall, its text trimmed to cap top and
    // baseline (the label and detail below) and centred.
    '.cm-tooltip.cm-tooltip-autocomplete > ul > li': {
        display: 'flex',
        alignItems: 'center',
        gap: 'var(--popover-row-gap)',
        height: 'var(--row-h, 18px)',
        padding: 'var(--popover-row-pad-y) var(--popover-row-pad-x)',
        borderRadius: 'var(--popover-row-radius)',
        fontSize: 'var(--popover-font-size)',
    },
    '.cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]': {
        backgroundColor: 'var(--popover-selected-bg)',
        color: 'var(--fg)',
    },
    // `clip` on one axis only: `hidden` would cut the descenders the trimmed box leaves outside.
    '.cm-completionLabel': {
        flex: '1 1 auto',
        minWidth: '0',
        overflowX: 'clip',
        textOverflow: 'ellipsis',
        textBox: 'trim-both cap alphabetic',
    },
    '.cm-completionDetail': {
        textBox: 'trim-both cap alphabetic',
        // The detail gives way first, so names that differ at the end stay whole, down to enough
        // of it to read a folder by.
        flex: '0 1000 auto',
        minWidth: '10ch',
        // A short folder is narrower than that floor: it still ends where the others do.
        textAlign: 'right',
        overflowX: 'clip',
        textOverflow: 'ellipsis',
        marginLeft: 'auto',
        paddingLeft: '12px',
        opacity: 'var(--popover-detail-opacity)',
        fontStyle: 'normal',
    },
    '.cm-tooltip.cm-completionInfo': {
        border: '1px solid var(--border)',
        borderRadius: 'var(--popover-radius)',
        backgroundColor: 'var(--clear-menu, var(--bg))',
        backdropFilter: 'var(--clear-blur, none)',
        color: 'var(--fg)',
        boxShadow: 'var(--popover-shadow)',
        padding: '8px 10px',
        maxWidth: '320px',
        fontSize: '12px',
        lineHeight: '1.5',
    },
})
