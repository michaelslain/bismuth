import { Show, createEffect, onCleanup, onMount } from 'solid-js'
import {
    EditorView,
    keymap,
    placeholder,
} from '@codemirror/view'
import { EditorState, Prec, type Extension } from '@codemirror/state'
import {
    acceptCompletion,
    completionStatus,
    startCompletion,
} from '@codemirror/autocomplete'
import {
    defaultKeymap,
    history,
    historyKeymap,
    indentMore,
    indentLess,
} from '@codemirror/commands'
import { indentUnit } from '@codemirror/language'
import { notePathFacet } from '../editor/tableState'
import { markdownEditingExtensions } from '../editor/cellEditorExtensions'
import { followingSettingsKeymap, type SettingsBinding } from '../editor/settingsKeymap'
import { editorContextMenu } from '../editor/contextMenu'
import { dictationSpot } from '../editor/dictationSpot'
import { markFieldMenu, watchFieldLeave } from '../editor/fieldMenu'
import { hasActiveMenu } from '../activeMenu'
import { MATH_FIELD_KEYBINDINGS } from '../editor/mathFields'
import type { NoteCandidate } from '../editor/wikilink'
import { settings } from '../settings'
import { cursor } from '../editor/cursorTheme'
import FormControl from './FormControl'
import { isConfirmKey, isDismissKey } from './widgetKeys'
import styles from './MarkdownField.module.css'
import { readNoteCached } from '../noteCache'

// Theme: transparent, gutterless, prose-flow — so the field reads as rendered-yet-editable
// markdown (like the note editor's live-preview), not a boxed code editor. The host element owns
// the visible box: `<FormControl as="div">` (MarkdownField.module.css), the same underline field as
// every other value control. Font is
// `--prose-font`/`--prose-font-size` (like CardEditor and Editor.tsx) so it looks identical to
// the note editor's markdown; selection/caret tints mirror Editor.tsx so highlighting matches too.
const fieldTheme = EditorView.theme({
    '&': { backgroundColor: 'transparent', color: 'var(--fg)' },
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': {
        fontFamily: 'var(--prose-font)',
        fontSize: 'var(--prose-font-size)',
        lineHeight: '1.55',
        overflow: 'visible',
    },
    '.cm-line': { padding: '0' },
    // The UI font stack (not the prose font the typed value uses) so the hint reads distinctly from real content.
    '.cm-placeholder': {
        color: 'var(--text-muted)',
        fontStyle: 'italic',
        fontFamily: 'var(--ui-font-stack)',
        fontSize: 'var(--fs-body)',
    },
    '.cm-selectionBackground, .cm-content ::selection': {
        backgroundColor: 'var(--selection)',
    },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground':
        {
            backgroundColor:
                'var(--selection)',
        },
})

// Order matters: an open completion list and a formula's fields each take Tab before indent does.
const FIELD_KEYBINDINGS: SettingsBinding[] = [
    { id: 'open-completion', run: startCompletion },
    { id: 'accept-completion', run: acceptCompletion },
    ...MATH_FIELD_KEYBINDINGS,
    { id: 'indent', run: indentMore },
    { id: 'outdent', run: indentLess },
]

/** A picked emoji goes to the field or column that was right-clicked. */
function insertEmoji(view: EditorView, char: string): boolean {
    if (!view.dom.isConnected) return false
    const { from, to } = view.state.selection.main
    view.dispatch({
        changes: { from, to, insert: char },
        selection: { anchor: from + char.length },
        userEvent: 'input',
    })
    view.focus()
    return true
}

export type MarkdownFieldProps = {
    value: string
    onInput: (value: string) => void
    placeholder?: string
    autofocus?: boolean
    class?: string
    /** Chromeless: no underline, no resting height — just the editor, for text that sits directly
     *  on a surface it does not own (ScratchBlock's note pinned on a page). Default false: the
     *  field draws its own FormControl underline box. */
    bare?: boolean
    /** One row at rest instead of three, growing as the text does: a reply line that sits in a
     *  run of text rows (a comment thread), not a notes box. */
    oneRow?: boolean
    /** `false` for text that cannot hold side by side columns: a comment is one line, and properties
     *  are not markdown. */
    columns?: false
    /** The confirm key (Enter by default) calls this instead of breaking the line, for a one-line
     *  field that sends what it holds (a comment reply). An open completion popup still takes it. */
    onEnter?: () => void
    /** The dismiss key (Escape by default) calls this (a field that cancels: a new comment left
     *  empty). */
    onEscape?: () => void
    onBlur?: () => void
    /** Hands the caller a function that focuses the field and puts the caret at its end. */
    focusRef?: (focus: () => void) => void
    /** The field's accessible name. */
    'aria-label'?: string
    /** Vault notes for `[[wikilink]]` completion — the SAME `NoteCandidate[]` shape
     *  (`{ label, path, folder? }`, `app/src/editor/wikilink.ts`) that `App.tsx`'s
     *  `noteCandidates` memo already produces for the note editor. Absent = no note candidates. */
    noteNames?: () => NoteCandidate[]
    /** Vault tag names for `#tag` completion (plain strings, as `App.tsx`'s `tagCandidates`).
     *  Absent = no tag candidates. */
    tagNames?: () => string[]
    /** The note path this field's text belongs to, for link resolution. Absent = null. */
    notePath?: string | null
}

/**
 * A standalone, always-live inline markdown editor bound to a plain string (`value` + `onInput`) —
 * runs the SAME shared markdown editing stack (`markdownEditingExtensions`,
 * `editor/cellEditorExtensions.ts`) as the note editor and the in-cell table editor: per-token
 * live preview, math, and vault `[[wikilink]]`/`#tag`/`:emoji:` autocomplete — with zero
 * vault/file coupling of its own. Unlike CardEditor it never touches the API for its own value:
 * the caller owns the value and persists it however it likes (`readNote` is wired to `readNoteCached`
 * only because the shared heading-completion source needs it). Use for small markdown fields
 * (e.g. a calendar event's description) that should edit exactly like the rest of the app's
 * markdown, instead of a render-on-blur textarea.
 *
 * Side by side columns in the text run the same keys, menu and dictation as the field around them.
 * The right-click menu is the note's (editor/contextMenu.ts) without the rows for notes, parts and
 * comments.
 *
 * Deliberately lighter than the full note Editor in what it still omits: Harper spell/grammar,
 * `![[…]]` embeds, and click-to-navigate links. `noteNames`/`tagNames`/`notePath` are optional —
 * a caller that passes none simply gets empty candidate lists, so no wikilink/tag popup opens.
 * NOTE this is NOT otherwise the pre-shared-stack behaviour: every caller now also gets the `/`
 * insert menu, `:emoji:` completion, task-signifier completion, Enter list continuation, and
 * markdown with `IndentedCode` removed — and loses live preview + math when
 * `settings.editor.livePreview` is off, which this field used to ignore.
 */
function MarkdownField(props: MarkdownFieldProps) {
    let host!: HTMLDivElement
    let view: EditorView | undefined
    // True only while applying an external value→doc sync, so the updateListener doesn't echo that
    // programmatic change straight back out through onInput.
    let syncing = false

    // What the field and each side by side column in it run beside the shared markdown stack.
    const fieldExtras = (): Extension[] => [
        followingSettingsKeymap(FIELD_KEYBINDINGS),
        // The confirm and dismiss keys (ui-confirm / ui-dismiss, rebindable) reach a caller's
        // onEnter / onEscape before the shared stack's Enter list continuation; an open
        // completion popup still takes them.
        Prec.highest(
            EditorView.domEventHandlers({
                keydown: (e, v) => {
                    if (completionStatus(v.state) === 'active') return false
                    // An open menu picks its row with the confirm key, which must not also type.
                    if (hasActiveMenu() && isConfirmKey(e)) {
                        e.preventDefault()
                        return true
                    }
                    if (props.onEnter && isConfirmKey(e)) {
                        e.preventDefault()
                        props.onEnter()
                        return true
                    }
                    if (props.onEscape && isDismissKey(e)) {
                        e.preventDefault()
                        props.onEscape()
                        return true
                    }
                    return false
                },
            }),
        ),
        dictationSpot,
        // A field draws no embeds or parts, so its menu offers none.
        editorContextMenu({ insertEmoji, pageRows: false }),
    ]

    onMount(() => {
        view = new EditorView({
            parent: host,
            state: EditorState.create({
                doc: props.value,
                extensions: [
                    history(),
                    cursor,
                    indentUnit.of('  '),
                    EditorState.tabSize.of(2),
                    ...fieldExtras(),
                    keymap.of([...defaultKeymap, ...historyKeymap]),
                    // livePreview (inside the shared stack) reads this facet for table/embed path
                    // resolution; props.notePath is the note this field's text belongs to, "" = none.
                    notePathFacet.of(props.notePath ?? ''),
                    // The SAME shared stack the note editor + table cells run (#15/#49): markdown
                    // language + code highlighting, Enter list continuation, vault wikilink/tag/emoji
                    // autocomplete + its popup, and — gated by settings.editor.livePreview — live
                    // preview + math. A caller that passes none of noteNames/tagNames/notePath gets
                    // empty candidate lists, i.e. today's behaviour with no completion popup.
                    ...markdownEditingExtensions({
                        completion: {
                            getNotes: () => props.noteNames?.() ?? [],
                            getTags: () => props.tagNames?.() ?? [],
                            getMemories: () => [],
                            getSchema: () => ({}),
                            getIconNames: () => [],
                            inFrontmatter: () => false,
                            readNote: async p => readNoteCached(p),
                        },
                        livePreview: settings.editor.livePreview,
                        columns: props.columns ?? { extras: fieldExtras },
                    }),
                    EditorView.lineWrapping,
                    fieldTheme,
                    ...(props.placeholder
                        ? [placeholder(props.placeholder)]
                        : []),
                    EditorView.updateListener.of(u => {
                        if (u.docChanged && !syncing)
                            props.onInput(u.state.doc.toString())
                    }),
                    ...(props['aria-label']
                        ? [EditorView.contentAttributes.of({ 'aria-label': props['aria-label'] })]
                        : []),
                ],
            }),
        })
        view.dom.addEventListener('contextmenu', markFieldMenu, true)
        watchFieldLeave(view.dom, () => props.onBlur?.())
        props.focusRef?.(() => {
            if (!view) return
            view.focus()
            view.dispatch({ selection: { anchor: view.state.doc.length } })
        })
        if (props.autofocus) view.focus()
    })

    // Reflect an out-of-band `value` change (caller reset / swapped record) into the doc. Typing
    // flows value back through onInput, so this no-ops on self-originated edits (next === doc).
    createEffect(() => {
        const next = props.value
        if (!view || next === view.state.doc.toString()) return
        const sel = view.state.selection.main
        const len = next.length
        syncing = true
        view.dispatch({
            changes: { from: 0, to: view.state.doc.length, insert: next },
            selection: {
                anchor: Math.min(sel.anchor, len),
                head: Math.min(sel.head, len),
            },
        })
        syncing = false
    })

    onCleanup(() => view?.destroy())

    return (
        <Show
            when={!props.bare}
            fallback={<div ref={host} class={props.class} />}
        >
            <FormControl
                as="div"
                ref={host}
                class={`${styles.field} ${props.oneRow ? styles.oneRow : ''} ${props.class ?? ''}`.trim()}
            />
        </Show>
    )
}

export default MarkdownField
