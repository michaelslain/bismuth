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
    type Completion,
} from '@codemirror/autocomplete'
import { Prec, type Extension } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { completionIcon } from '../ui/popover/iconMap'
import { createPopoverIcon } from '../ui/popover/rowDom'

/** A completion that overrides its row glyph with a specific icon NAME
 *  (instead of deriving it from `type`). Used for icon-name suggestions (each row
 *  shows its own icon) and path suggestions (Folder vs File). `iconName` is read
 *  by the render hook below; CM ignores unknown fields. */
export type IconedCompletion = Completion & { iconName?: string }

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
export const completionNavKeymap: Extension = Prec.highest(
    keymap.of([
        { key: 'Escape', run: closeCompletion },
        { key: 'ArrowDown', run: moveCompletionSelection(true) },
        { key: 'ArrowUp', run: moveCompletionSelection(false) },
        { key: 'PageDown', run: moveCompletionSelection(true, 'page') },
        { key: 'PageUp', run: moveCompletionSelection(false, 'page') },
        { key: 'Enter', run: acceptCompletion },
    ]),
)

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
    '.cm-completionLabel': { flex: '1 1 auto', textBox: 'trim-both cap alphabetic' },
    '.cm-completionDetail': {
        textBox: 'trim-both cap alphabetic',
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
