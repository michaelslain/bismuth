// app/src/chat/ChatComposer.tsx
//
// The visual Claude chat COMPOSER — a single-purpose CodeMirror editor that live-previews the draft
// message exactly the way the note editor does (bold/italic/lists/`code`/```fences```/[[wikilinks]]
// render as-you-type), while still behaving as a plain text input: Enter sends, Shift+Enter inserts a
// newline or a list's next item, paste + drop-to-mention keep working, and the value round-trips as raw MARKDOWN SOURCE
// (never rendered HTML) so the backend receives what the user typed (Row 77).
//
// It reuses the SAME shared markdown stack the note editor and table cells run
// (`markdownEditingExtensions` — livePreview + markdown + math + wikilink/tag/emoji autocomplete +
// bold/italic toggles), so live preview is permanent parity with the editor, not a re-implementation.
// The composer adds only: a submit-on-Enter key handler (delegated back to ChatView so slash-command
// nav / stop-on-Escape stay owned there), two-way binding to a `value`/`onInput` signal pair, and an
// imperative `{ focus, scrollIntoView }` handle for the reply / mention / slash-pick flows.
import { batch, onMount, onCleanup, createEffect } from 'solid-js'
import styles from './ChatComposer.module.css'
import { setSkillNames, skillMarks } from '../editor/skillMarks'
import {
    Decoration,
    EditorView,
    WidgetType,
    keymap,
    placeholder as cmPlaceholder,
} from '@codemirror/view'
import {
    EditorState,
    Prec,
    Compartment,
    StateEffect,
    StateField,
} from '@codemirror/state'
import { history, historyKeymap, defaultKeymap } from '@codemirror/commands'
import { indentUnit } from '@codemirror/language'
import {
    acceptCompletion,
    startCompletion,
    closeBracketsKeymap,
} from '@codemirror/autocomplete'
import { markdownEditingExtensions } from '../editor/cellEditorExtensions'
import { completionShown, releaseHeldKeys } from '../editor/completionDisplay'
import { enterLine } from '../editor/enterKeymap'
import { wrapSelection } from '../editor/wrapSelection'
import { settingsKeymapCompartment } from '../editor/settingsKeymap'
import { settings } from '../settings'
import type { NoteCandidate } from '../editor/wikilink'
import type { MemoryCandidate } from '../../../core/src/memoryRef'
import type { FileCandidate } from '../editor/atMention'
import { autoCloseBrackets } from '../editor/autoCloseBrackets'
import { canOutdentList, indentListItem, outdentListItem } from '../editor/listIndent'
import { MATH_FIELD_KEYBINDINGS } from '../editor/mathFields'
import { cursor, cursorRoom } from '../editor/cursorTheme'
import { editorContextMenu, emojiAtSelection } from '../editor/contextMenu'
import { fieldSpellcheck } from '../editor/harper'
import { readNoteCached } from '../noteCache'

/** Imperative handle ChatView drives the composer through — mirrors the old `ta?.focus()` /
 *  `ta?.scrollIntoView()` calls it made against the raw textarea. */
export interface ComposerHandle {
    focus: () => void
    scrollIntoView: () => void
    /** Replace `from..to` with `insert` and park the caret just after it (a mid-message slash pick). */
    replaceRange: (from: number, to: number, insert: string) => void
}

// Composer chrome: transparent (the .chat-composer-inner wrapper is the visible surface), inheriting
// the editor prose font so live-preview tokens read exactly like the note body, capped at 200px with
// its own scroll (replacing the textarea's max-height + autoGrow). Not nested inside a note editor's
// DOM, so — unlike cellEditorTheme — no high-specificity reset of leaked `.cm-…` rules is needed.
const composerTheme = EditorView.theme({
    '&': { backgroundColor: 'transparent', color: 'var(--fg)' },
    '&.cm-editor.cm-focused': { outline: 'none' },
    '.cm-scroller': {
        // --prose-font, NOT --editor-font. What you type here becomes a chat message body, and
        // chat/ChatTextBubble.module.css already renders those in the proportional face — so the
        // composer was the one place in the round trip where a message changed typeface between
        // writing it and reading it back. Same optical-size compensation as every other prose
        // surface (see --prose-scale in the tokens section of global.css); at the mono size the serif reads
        // noticeably smaller.
        fontFamily: "var(--prose-font, 'Libron', Georgia, serif)",
        fontSize: 'var(--prose-font-size, 14px)',
        // --prose-row, the bubble's own (ChatTextBubble.module.css) and a note's, so a message does
        // not reflow the moment it is sent. Inline runs inside a line are held to line-height 1 by
        // global.css's CodeMirror section, so the row stays exactly this length.
        lineHeight: 'var(--prose-row)',
        overflowY: 'auto',
        maxHeight: '200px',
    },
    // The vertical padding is published as --chat-composer-line-pad (chat/ChatComposerBar.module.css,
    // on `.box`) because the send
    // button has to cancel exactly this value to sit level with the text: the button is bottom-aligned
    // to the row, which is the CONTENT box's bottom edge, while the text stops one padding-step above
    // it. Two hardcoded 5s would drift apart the first time either is tuned.
    '.cm-content': {
        padding: 'var(--chat-composer-line-pad) 0',
        minHeight: '28px',
        caretColor: 'var(--accent)',
        maxWidth: 'none',
        // Lets one-line ghost text sit inside a narrow pane instead of widening the content to its
        // own length.
        minWidth: '0',
    },
    '.cm-line': { padding: '0' },
    // Ghost text never adds a row: the box height follows what was typed, so the placeholder and the
    // argument hint each hold one line and end in an ellipsis when the pane is too narrow for them.
    '.cm-placeholder': {
        color: 'var(--text-muted)',
        fontStyle: 'normal',
        maxWidth: '100%',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
    },
    // A flex line gives the hint exactly the width the typed command leaves (flex-basis 0, never
    // shrinking the command itself). The row's own line-height keeps it on the typed text's baseline.
    '.cm-line:has(.cm-arg-hint)': { display: 'flex', alignItems: 'baseline' },
    '.cm-arg-hint': {
        color: 'var(--text-muted)',
        pointerEvents: 'none',
        flex: '1 1 0',
        minWidth: '0',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
        lineHeight: 'var(--prose-row)',
    },
    // A known slash command reads as a skill (editor/skillMarks.ts paints it). On the flex hint
    // line a mark is its own flex item: baseline alignment keeps it from stretching
    // to the row's height, and since flex drops the spaces between items, the mark carries its own
    // gap on each side that has a neighbour.
    '.cm-line:has(.cm-arg-hint) .cm-skill': { marginRight: '0.5ch' },
    '.cm-line:has(.cm-arg-hint) .cm-skill:not(:first-child)': {
        marginLeft: '0.5ch',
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

// A slash command's argument hint, drawn greyed after the end of the draft (`/bust ` →
// `[deep] [K] <goal>`). The parent decides when one applies; it is never part of the doc, so it is
// never sent, copied or selected.
const setArgHint = StateEffect.define<string | undefined>()
class ArgHintWidget extends WidgetType {
    constructor(readonly text: string) {
        super()
    }
    eq(other: ArgHintWidget) {
        return other.text === this.text
    }
    toDOM() {
        const el = document.createElement('span')
        el.className = 'cm-arg-hint'
        el.setAttribute('aria-hidden', 'true')
        el.setAttribute('data-arg-hint', '')
        el.textContent = this.text
        return el
    }
    ignoreEvent() {
        return true
    }
}
const argHintField = StateField.define<string | undefined>({
    create: () => undefined,
    update(value, tr) {
        for (const e of tr.effects) if (e.is(setArgHint)) value = e.value
        return value
    },
})
const argHintDecorations = EditorView.decorations.compute(
    ['doc', 'selection', argHintField],
    state => {
        const hint = state.field(argHintField)
        if (!hint) return Decoration.none
        return Decoration.set([
            Decoration.widget({
                widget: new ArgHintWidget(hint),
                side: 1,
            }).range(state.selection.main.head),
        ])
    },
)

export interface ChatComposerProps {
    /** Reactive draft (the ChatView `draft()` signal) — the raw markdown SOURCE. */
    value: () => string
    /** Called on every document change with the new raw source (ChatView `setDraft`). */
    onInput: (value: string) => void
    placeholder: () => string
    /** A slash command's argument hint to draw greyed at the caret, or undefined for none. */
    argHint?: () => string | undefined
    /** The slash commands this chat knows; each one the draft names is drawn as a skill. */
    commands?: () => readonly string[]
    /** Called with the caret offset whenever the document or the selection changes. */
    onCaret?: (pos: number) => void
    getNotes: () => NoteCandidate[]
    getMemories: () => MemoryCandidate[]
    getTags: () => string[]
    /** Row 79a: every vault file, powering the `@file` mention switcher, and a callback fired with the
     *  picked file's PATH so ChatView wires it into the chat context. Composer-only. */
    getFiles: () => FileCandidate[]
    onFileMention: (path: string) => void
    /** Clipboard paste (image intake) — ChatView's `onComposerPaste`. Returns nothing; never consumes
     *  text paste, so pasting markdown lands in the doc normally. */
    onPaste: (e: ClipboardEvent) => void
    /** Delegated keydown for the composer's OWN keys (defaults: Enter=send, Shift+Enter=newline,
     *  Escape=stop, ArrowUp/Down=prompt-history recall at a boundary — chat-send/chat-stop/
     *  chat-history-prev/chat-history-next are `.settings.keybindings` combos, not hardcoded literals;
     *  slash-popover nav stays hardcoded). Returns true when it fully
     *  handled the event so CodeMirror stops — false to let CodeMirror handle it (a plain newline,
     *  ordinary typing/caret movement). NOT called for keys the vault autocomplete popup owns while it's
     *  open (those go straight to CodeMirror). `boundary` reports whether the caret sits on the
     *  composer's first/last VISUAL line (computed here via CodeMirror's own line-wrap-aware
     *  `moveVertically`, since ChatView has no view instance to ask) — only meaningful for the
     *  corresponding Arrow key; see `classifyComposerKey`. `canOutdent`: the caret is on a nested list
     *  item, which Shift+Tab moves out before it switches agents. */
    onKeyDown: (
        e: KeyboardEvent,
        boundary: { atTop: boolean; atBottom: boolean; canOutdent: boolean },
    ) => boolean
    /** Receives the imperative handle once the view is mounted. */
    onReady: (handle: ComposerHandle) => void
}

export function ChatComposer(props: ChatComposerProps) {
    let host!: HTMLDivElement
    let view: EditorView | undefined
    const placeholderComp = new Compartment()
    // `open-completion` (default 'Ctrl+Space, Alt+Space, Mod+Shift+Space') is a plain CodeMirror binding with no
    // external state to consult — unlike chat-send/chat-stop/chat-history-*, which classifyComposerKey
    // decides from the parent's own state and so aren't wired here — so it goes straight into a live
    // settings-driven keymap. Fallback alternatives because macOS steals Ctrl+Space for the
    // input-source switcher whenever more than one input source is enabled; all must keep working
    // after a rebind, which `settingsKeymapCompartment` gives for free (one CM binding per
    // comma-separated alternative, reconfigured in place — no view rebuild — on every settings change).
    const composerKeymap = settingsKeymapCompartment([
        { id: 'open-completion', run: startCompletion },
        { id: 'accept-completion', run: acceptCompletion },
        ...MATH_FIELD_KEYBINDINGS,
        // Only on a list item: elsewhere Tab does nothing here.
        { id: 'indent', run: indentListItem },
        { id: 'outdent', run: outdentListItem },
    ])

    onMount(() => {
        view = new EditorView({
            parent: host,
            state: EditorState.create({
                doc: props.value(),
                // A draft already in the box (a restored chat) starts with the caret at its end, as
                // every external draft change below parks it.
                selection: { anchor: props.value().length },
                extensions: [
                    history(),
                    cursor,
                    cursorRoom,
                    // 4-space Tab so list nesting clears the `1. ` marker uniformly — matches the note editor.
                    indentUnit.of('    '),
                    EditorState.tabSize.of(4),
                    autoCloseBrackets,
                    ...(settings.editor.wrapSelection
                        ? [
                              wrapSelection(
                                  () => settings.editor.wrapSelectionChars,
                              ),
                          ]
                        : []),
                    // Ahead of the keys below: an open menu's keys neither send the draft nor recall another.
                    editorContextMenu({
                        insertEmoji: emojiAtSelection,
                        pageRows: false,
                        marksOnly: true,
                    }),
                    // Highest-precedence input handlers so the composer's own keys (Enter=send, etc.) win
                    // BEFORE CodeMirror's keymaps — EXCEPT when the vault autocomplete popup is open, where we
                    // defer so its keymap owns Arrow/Enter/Escape/Tab (accept + navigate the [[wikilink]] menu).
                    Prec.highest(
                        EditorView.domEventHandlers({
                            keydown: (e, v) => {
                                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) releaseHeldKeys(v)
                                if (
                                    completionShown(v) &&
                                    // Mod+Enter takes no row: it sends.
                                    !(e.key === 'Enter' && (e.metaKey || e.ctrlKey)) &&
                                    [
                                        'Enter',
                                        'ArrowDown',
                                        'ArrowUp',
                                        'Escape',
                                        'Tab',
                                    ].includes(e.key)
                                ) {
                                    return false
                                }
                                // Boundary check for prompt-history recall (Row 84): only meaningful for a collapsed
                                // caret on a plain ArrowUp/ArrowDown press. `moveVertically` is CodeMirror's own
                                // wrap-aware vertical-motion primitive — it returns the SAME position when there's no
                                // visual line above/below to move into, which is exactly "top"/"bottom" of the composer
                                // even inside a soft-wrapped multi-line draft.
                                let atTop = false
                                let atBottom = false
                                const sel = v.state.selection.main
                                if (
                                    sel.empty &&
                                    (e.key === 'ArrowUp' ||
                                        e.key === 'ArrowDown')
                                ) {
                                    if (e.key === 'ArrowUp')
                                        atTop =
                                            v.moveVertically(sel, false)
                                                .head === sel.head
                                    else
                                        atBottom =
                                            v.moveVertically(sel, true).head ===
                                            sel.head
                                }
                                return props.onKeyDown(e, {
                                    atTop,
                                    atBottom,
                                    canOutdent: canOutdentList(v.state),
                                })
                            },
                            paste: e => {
                                props.onPaste(e)
                                return false // never consume — text paste still lands in the doc
                            },
                        }),
                    ),
                    // The SAME shared stack the note editor + table cells run: live preview, markdown, math,
                    // wikilink/tag/emoji autocomplete, bold/italic toggles (#15/#49). A composer has no
                    // frontmatter, so the frontmatter-gated completion sources get inert inputs. The `/`
                    // block-insert menu is omitted (`slashMenu: false`) — the chat composer owns `/` for
                    // its own slash-command popover (ChatComposerBar's `.slash-popover`), and the two
                    // menus racing the same keystroke was a real bug (storyAudit clip-x lead).
                    ...markdownEditingExtensions({
                        completion: {
                            getNotes: props.getNotes,
                            getMemories: props.getMemories,
                            getTags: props.getTags,
                            getSchema: () => ({}),
                            getIconNames: () => [],
                            inFrontmatter: () => false,
                            readNote: async p => readNoteCached(p),
                            // Composer-only `@file` mention (Row 79a) over EVERY vault file.
                            getFiles: props.getFiles,
                            onFileMention: props.onFileMention,
                            slashMenu: false,
                        },
                        livePreview: settings.editor.livePreview,
                        columns: false,
                    }),
                    // Basic editing + history at default precedence (enterKeymap in the shared stack owns Enter
                    // for list continuation; the domEventHandler above owns plain-Enter=send). Shift+Enter is
                    // the box's Enter, so it continues a list as Enter does in a note.
                    keymap.of([
                        { key: 'Shift-Enter', run: enterLine },
                        ...closeBracketsKeymap,
                        ...defaultKeymap,
                        ...historyKeymap,
                    ]),
                    // open- and accept-completion, the math fields and list indent, settings-driven (see the compartment built above).
                    composerKeymap.extension,
                    EditorView.lineWrapping,
                    // Where Tab lands from outside the pane (tabRouter.ts).
                    EditorView.contentAttributes.of({ 'data-tab-home': '' }),
                    // Tab never leaves the editor: QuickAsk hosts it in a TabScope.
                    Prec.lowest(
                        keymap.of([{ key: 'Tab', run: () => true, shift: () => true }]),
                    ),
                    composerTheme,
                    fieldSpellcheck(),
                    argHintField,
                    argHintDecorations,
                    ...skillMarks(),
                    placeholderComp.of(cmPlaceholder(props.placeholder())),
                    // Doc → signal. The external-sync effect below no-ops when value already equals the doc,
                    // so this can't loop.
                    EditorView.updateListener.of(u => {
                        if (!u.docChanged && !u.selectionSet) return
                        // One batch, so the parent sees the new text and its caret together.
                        batch(() => {
                            if (u.docChanged) props.onInput(u.state.doc.toString())
                            props.onCaret?.(u.state.selection.main.head)
                        })
                    }),
                ],
            }),
        })
        composerKeymap.attach(view)
        props.onCaret?.(view.state.selection.main.head)
        props.onReady({
            focus: () => view?.contentDOM.focus(),
            scrollIntoView: () => host?.scrollIntoView({ block: 'nearest' }),
            replaceRange: (from, to, insert) =>
                view?.dispatch({
                    changes: { from, to, insert },
                    selection: { anchor: from + insert.length },
                    userEvent: 'input.complete',
                }),
        })
    })

    // Signal → doc: reflect EXTERNAL draft changes (send-clear, slash pick, reply quote, drop-mention)
    // into the editor, parking the caret at the end. When the change originated from typing, value
    // already equals the doc, so this is a no-op (no feedback loop).
    createEffect(() => {
        const next = props.value()
        if (!view) return
        const cur = view.state.doc.toString()
        if (next === cur) return
        view.dispatch({
            changes: { from: 0, to: cur.length, insert: next },
            selection: { anchor: next.length },
        })
    })

    // The argument hint follows the parent's draft-derived hint. Runs after the value effect above,
    // so the hint lands at the caret of the doc that value just wrote.
    createEffect(() => {
        const hint = props.argHint?.()
        if (view && view.state.field(argHintField) !== hint)
            view.dispatch({ effects: setArgHint.of(hint) })
    })

    // The known commands follow the session's list (it fills in once the backend's manifest lands).
    createEffect(() => {
        const names = props.commands?.() ?? []
        if (view) view.dispatch({ effects: setSkillNames.of(names) })
    })

    // Reactive placeholder (persona name can change when the daemon toggles).
    createEffect(() => {
        const text = props.placeholder()
        if (view)
            view.dispatch({
                effects: placeholderComp.reconfigure(cmPlaceholder(text)),
            })
    })

    onCleanup(() => view?.destroy())

    return <div class={styles['chat-input-cm']} ref={host} />
}
