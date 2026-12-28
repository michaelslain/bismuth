// app/src/chat/ChatComposerBar.tsx
// The ONE composer box shared by the chat tab and the quick-ask popover (Acceptance: "The same
// ChatComposerBar renders in the chat tab and the popover"). Owns everything about
// COMPOSING a turn: the outlined box (1px --border-soft, --accent on focus-within, no fill, no
// hairline above — daemon-chat plan Acceptance), attachment chips, the slash-command popover,
// prompt-history recall (ArrowUp/ArrowDown at the composer's boundary), paste → image/file intake,
// and the send/stop button, inside a max-width 680px centred column.
//
// `session` may be undefined — a host renders this for the frame BEFORE App retains a session, and
// it looks the same before and after one arrives. Typing while session is undefined goes to a local draft,
// which is handed to `session.setDraft` the moment a session arrives; send stays disabled.
import {
    children,
    createEffect,
    createMemo,
    createSignal,
    For,
    Show,
    untrack,
    type Component,
    type JSX,
} from 'solid-js'
import styles from './ChatComposerBar.module.css'
import type { ChatSession } from './chatSession'
import { ChatComposer, type ComposerHandle } from './ChatComposer'
import Text from '../ui/Text'
import PlainButton from '../ui/PlainButton'
import { openDrawnImage } from '../ui/openImage'
import IconButton from '../ui/IconButton'
import MessageBox from '../ui/MessageBox'
import PopoverList, { type PopoverRow } from '../ui/popover/PopoverList'
import { createMenuNav } from '../ui/popover/createMenuNav'
import { classifyComposerKey } from './chatComposerKeys'
import { providerCan } from './chatProvider'
import {
    CLIENT_SLASH_COMMANDS,
    keptHighlight,
    matchSlashCommands,
    slashArgHint,
    slashTokenAt,
} from './chatSlashCommands'
import { settings } from '../settings'
import {
    HISTORY_BOTTOM,
    historyUp,
    historyDown,
    type HistoryCursor,
} from './chatHistory'
import { filePathsFromTransfer, resolvePastedFiles } from '../fileIntake'
import { readClipboardPaths } from '../nativeClipboard'
import { addChatReference } from './chatContext'
import type { NoteCandidate } from '../editor/wikilink'
import type { MemoryCandidate } from '../../../core/src/memoryRef'
import CloseButton from '../ui/CloseButton'
import Collapsible from '../ui/Collapsible'

export type ChatComposerBarProps = {
    /** undefined = no session yet: identical render; typing goes to a local
     *  draft that is handed to session.setDraft the moment a session arrives; send is disabled. */
    session: ChatSession | undefined
    placeholder: string
    noteNames: () => NoteCandidate[]
    memoryNames: () => MemoryCandidate[]
    tagNames: () => string[]
    onReady?: (handle: ComposerHandle) => void
    /** Rendered directly under the composer box (ChatControls). */
    below?: JSX.Element
    class?: string
}

const ChatComposerBar: Component<ChatComposerBarProps> = props => {
    // `children()` resolves the getter ONCE into a memo — a bare `<Show when={props.below}>
    // {props.below}</Show>` re-reads the `below` prop getter on every render (Show evaluates
    // `when` in its own memo), which instantiates whatever JSX it holds a SECOND time. T6 passes
    // <ChatControls/> here, so the bare form would mount two control trees: two authOpen signals,
    // two history panels each with their own document pointerdown/keydown listener.
    const below = children(() => props.below)
    const [localDraft, setLocalDraft] = createSignal('')
    let composerHandle: ComposerHandle | undefined
    let historyCursor: HistoryCursor = HISTORY_BOTTOM
    // Set just before a history recall writes the draft, so the very next onInput (the feedback
    // from that write reflecting back through ChatComposer's doc→signal listener) doesn't reset the
    // cursor it was just given — mirrors ChatView's pendingHistoryText guard.
    let skipHistoryReset = false

    const draftValue = () =>
        props.session ? props.session.draft() : localDraft()
    const setDraft = (value: string) => {
        if (props.session) props.session.setDraft(value)
        else setLocalDraft(value)
    }
    // Hand the local draft over the instant a session arrives.
    createEffect(() => {
        const session = props.session
        const pending = localDraft()
        if (session && pending) {
            session.setDraft(pending)
            setLocalDraft('')
        }
    })

    const streaming = () => props.session?.streaming() ?? false
    const attachments = () => props.session?.attachments() ?? []

    const onComposerInput = (value: string) => {
        if (!skipHistoryReset) historyCursor = HISTORY_BOTTOM
        skipHistoryReset = false
        setDraft(value)
    }

    // ── Slash-command popover ──────────────────────────────────────────────────────────────
    const [slashOpen, setSlashOpen] = createSignal(false)
    // The caret, reported by the composer on every edit and caret move: the popover reads the
    // `/command` token under it, so a `/` typed mid-message opens it too.
    const [caret, setCaret] = createSignal(0)
    const textBeforeCaret = () => draftValue().slice(0, caret())
    // Single-token only: once a space follows the command it's an argument, not a command pick.
    const slashToken = createMemo(() => slashTokenAt(textBeforeCaret()))
    const slashMatches = createMemo<string[]>(() => {
        const token = slashToken()
        const session = props.session
        if (!token || !session) return []
        // `/rename` and `/color` act only as the whole message, so mid-message they are not offered.
        const commands =
            token.from === 0
                ? session.slashCommands()
                : session
                      .slashCommands()
                      .filter(
                          c => !CLIENT_SLASH_COMMANDS.some(cc => cc.name === c),
                      )
        // Commands sent often and lately rank first inside each relevance group.
        return matchSlashCommands(
            commands,
            token.query,
            50,
            session.slashCommandUse(),
        )
    })
    const slashRows = createMemo<PopoverRow[]>(() =>
        slashMatches().map(c => ({
            label: `/${c}`,
            hint: props.session?.slashCommandHint(c),
            detail: props.session?.slashCommandDetail(c),
        })),
    )
    // The picked command's argument hint, greyed after the caret until an argument is typed.
    const argHint = () => {
        const session = props.session
        if (!session) return undefined
        return slashArgHint(
            textBeforeCaret(),
            name => session.slashCommandHint(name),
            draftValue().slice(caret()),
        )
    }
    // What the menu last showed, so a list that changes under the same `/word` keeps its highlight.
    let shown: { token: string; names: string[] } | undefined
    const closeSlash = () => {
        shown = undefined
        setSlashOpen(false)
    }
    const chooseSlash = (i: number) => {
        const cmd = slashMatches()[i]
        const token = slashToken()
        if (!cmd || !token) return
        const insert = `/${cmd} `
        if (composerHandle) composerHandle.replaceRange(token.from, caret(), insert)
        else {
            const d = draftValue()
            setDraft(d.slice(0, token.from) + insert + d.slice(caret()))
        }
        closeSlash()
        composerHandle?.focus()
    }
    const slashNav = createMenuNav({
        count: () => slashMatches().length,
        onSelect: i => chooseSlash(i),
        onEscape: () => closeSlash(),
    })
    createEffect(() => {
        const token = slashToken()
        const names = slashMatches()
        if (!token || !names.length) return closeSlash()
        const was = shown
        shown = { token: `${token.from} ${token.query}`, names }
        setSlashOpen(true)
        slashNav.setActive(
            was?.token === shown.token
                ? keptHighlight(was.names, names, untrack(slashNav.active), token.query)
                : 0,
        )
    })

    // ── Prompt-history recall ──────────────────────────────────────────────────────────────
    const applyHistoryMove = (move: { cursor: HistoryCursor; text: string }) => {
        historyCursor = move.cursor
        skipHistoryReset = true
        setDraft(move.text)
    }

    const doSend = () => props.session?.send()

    const onComposerKey = (
        e: KeyboardEvent,
        boundary: { atTop: boolean; atBottom: boolean; canOutdent: boolean },
    ): boolean => {
        switch (
            classifyComposerKey(
                e,
                {
                    slashOpen: slashOpen(),
                    streaming: streaming(),
                    canCycleAgent:
                        !!props.session &&
                        providerCan(props.session.provider(), 'agents') &&
                        props.session.agents().length > 1,
                    ...boundary,
                },
                {
                    'chat-send': settings.keybindings['chat-send'],
                    'chat-stop': settings.keybindings['chat-stop'],
                    'chat-history-prev':
                        settings.keybindings['chat-history-prev'],
                    'chat-history-next':
                        settings.keybindings['chat-history-next'],
                    'chat-cycle-agent': settings.keybindings['chat-cycle-agent'],
                    outdent: settings.keybindings.outdent,
                },
            )
        ) {
            case 'slash-nav':
                slashNav.onKeyDown(e)
                return true
            case 'slash-select':
                e.preventDefault()
                chooseSlash(slashNav.active())
                return true
            case 'stop':
                e.preventDefault()
                props.session?.stop()
                return true
            case 'cycle-agent':
                e.preventDefault()
                props.session?.cycleAgent()
                return true
            case 'send':
                e.preventDefault()
                doSend()
                return true
            case 'history-up': {
                const move = historyUp(
                    historyCursor,
                    props.session?.historyEntries() ?? [],
                    draftValue(),
                )
                if (!move) return false
                e.preventDefault()
                applyHistoryMove(move)
                return true
            }
            case 'history-down': {
                const move = historyDown(
                    historyCursor,
                    props.session?.historyEntries() ?? [],
                )
                if (!move) return false
                e.preventDefault()
                applyHistoryMove(move)
                return true
            }
            case 'pass':
                return false
        }
    }

    // ── Paste → image/file intake, delegated to the session ───────────────────────────────
    const onPaste = (e: ClipboardEvent) => {
        const session = props.session
        if (!session) return
        const paths = filePathsFromTransfer(e.clipboardData)
        if (paths.length) {
            e.preventDefault()
            void session.addDroppedPaths(paths)
            return
        }
        const items = e.clipboardData?.items
        if (!items) return
        const files: File[] = []
        for (const it of items) {
            if (it.kind === 'file') {
                const f = it.getAsFile()
                if (f) files.push(f)
            }
        }
        if (!files.length) return
        e.preventDefault()
        // In the app a Finder-copied file arrives here as bytes with no path; the native pasteboard
        // still has the path, so the file is referenced in place instead of staged as a copy.
        void resolvePastedFiles(files, readClipboardPaths).then(r =>
            r.kind === 'paths'
                ? session.addDroppedPaths(r.paths)
                : session.addDroppedFiles(r.files),
        )
    }

    // A press on `.box`'s own padding, or on the send control with nothing to send (`.send` takes it
    // for the disabled button), reaches this handler — but neither lands inside the CodeMirror
    // content, so neither would otherwise focus the editor. `.cm-content` is CodeMirror's own generated class (never hashed — a plain-DOM
    // library, not a project component; see CLAUDE.md's `closest()` exception for exactly this
    // case), so `closest` here is reaching OUT of this component's tree into a third-party editor's
    // markup, not reading a sibling project component's class name.
    // It is `mousedown`, whose default moves focus to what was pressed: left alone, that takes the
    // focus straight back out of the editor.
    const onBoxMouseDown = (e: MouseEvent) => {
        if (!(e.target as HTMLElement).closest('.cm-content')) {
            e.preventDefault()
            composerHandle?.focus()
        }
    }

    return (
        <div class={`${styles.bar} ${props.class ?? ''}`}>
            <MessageBox
                class={styles.box}
                onMouseDown={onBoxMouseDown}
                action={
                    <Show
                        when={streaming()}
                        fallback={
                            // Holds the button's hover name too: with nothing to send, a press and the
                            // pointer land here instead of on the button (see `.send`).
                            <Text
                                as="span"
                                inherit
                                class={styles.send}
                                data-tooltip="Send message"
                                data-tooltip-keybinding="chat-send"
                            >
                                <IconButton
                                    icon="Send"
                                    label="Send message"
                                    keybinding="chat-send"
                                    onClick={doSend}
                                    disabled={
                                        !props.session ||
                                        (!draftValue().trim() &&
                                            attachments().length === 0)
                                    }
                                />
                            </Text>
                        }
                    >
                        <IconButton
                            // design-system-ignore shapeSource: the stop-generating mark (a media stop square), not a task checkbox
                            icon="Square"
                            label="Stop generating"
                            keybinding="chat-stop"
                            danger
                            onClick={() => props.session?.stop()}
                        />
                    </Show>
                }
            >
                <Show when={slashOpen()}>
                    <div
                        class={styles['slash-popover']}
                        onMouseDown={e => e.preventDefault() /* keep composer focus */}
                    >
                        <PopoverList
                            columns
                            items={slashRows()}
                            active={slashNav.active()}
                            onActivate={i => chooseSlash(i)}
                            onHover={i => slashNav.setActive(i)}
                        />
                    </div>
                </Show>
                <div class={styles.main}>
                    <Collapsible open={attachments().length > 0}>
                        <div class={styles.attachments}>
                            <For each={attachments()}>
                                {(att, i) => (
                                    <div class={styles.attachment}>
                                        <PlainButton
                                            class={styles['attachment-open']}
                                            aria-label={`Open ${att.name}`}
                                            onClick={e =>
                                                openDrawnImage(e.currentTarget.querySelector('img')!)
                                            }
                                        >
                                            <img
                                                class={styles['attachment-img']}
                                                src={`data:${att.mediaType};base64,${att.data}`}
                                                alt={att.name}
                                                title={att.name}
                                            />
                                        </PlainButton>
                                        <CloseButton
                                            label="Remove attachment"
                                            class={styles['attachment-remove']}
                                            onClick={() =>
                                                props.session?.removeAttachment(
                                                    i(),
                                                )
                                            }
                                        />
                                    </div>
                                )}
                            </For>
                        </div>
                    </Collapsible>
                    <div class={styles.input}>
                        <ChatComposer
                            value={draftValue}
                            argHint={argHint}
                            commands={() => props.session?.slashCommands() ?? []}
                            onCaret={setCaret}
                            onInput={onComposerInput}
                            onKeyDown={onComposerKey}
                            onPaste={onPaste}
                            onReady={h => {
                                composerHandle = h
                                props.onReady?.(h)
                            }}
                            getNotes={props.noteNames}
                            getMemories={props.memoryNames}
                            getTags={props.tagNames}
                            getFiles={() => props.session?.fileCandidates() ?? []}
                            onFileMention={p => {
                                const session = props.session
                                if (session) addChatReference(session.chatId, p)
                            }}
                            placeholder={() => props.placeholder}
                        />
                    </div>
                </div>
            </MessageBox>
            <Show when={below()}>
                <div class={styles.below}>{below()}</div>
            </Show>
        </div>
    )
}

export default ChatComposerBar
