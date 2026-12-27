// app/src/chat/ChatTranscript.tsx — ChatTranscript.module.css is the ONLY importer of its module.
// The scrollable message list: owns its own scroll container, follow-bottom tracking + the
// jump to the latest message, the vault names a message's links resolve against, the floating
// selection "Reply" button, and the bubble right-click menu (Reply/Copy). Renders each TurnItem via
// ChatUserTurn/ChatAssistantTurn/ChatSystemNote, plus the transient "awaiting reply" and per-turn
// error rows. Rendered in the chat tab and the quick-ask popover, driven by a `ChatSession`
// (subscribeAppend = session.onAppend).
import {
    children,
    createEffect,
    createMemo,
    createSignal,
    For,
    onCleanup,
    on,
    onMount,
    Show,
    type Component,
    type JSX,
    untrack,
} from 'solid-js'
import { Portal } from 'solid-js/web'
import Caret from '../ui/Caret'
import type { NoteCandidate } from '../editor/wikilink'
import type { MemoryCandidate } from '../../../core/src/memoryRef'
import { ChatVaultNamesContext } from './chatVaultNames'
import IconTextButton from '../ui/IconTextButton'
import TextButton from '../ui/TextButton'
import { ContextMenu, type MenuItem } from '../ui/ContextMenu'
import Popover from '../ui/Popover'
import DashRule from '../ui/DashRule'
import { copyText } from '../ui/copyText'
import ChatTurnColumn from './ChatTurnColumn'
import ChatTurnLabel from './ChatTurnLabel'
import ChatUserTurn from './ChatUserTurn'
import ChatAssistantTurn from './ChatAssistantTurn'
import ChatSystemNote from './ChatSystemNote'
import ChatNote from './ChatNote'
import DaemonCrystal from '../daemon/DaemonCrystal'
import type { DaemonMood } from '../daemon/daemonCrystalModel'
import { avatarIndex } from './chatAvatar'
import type { AssistantItem, TurnItem, UserItem } from './chatTranscriptLogic'
import {
    BOTTOM_SLACK,
    fromReplaySpot,
    isChatScrollSpot,
    loadChatScroll,
    saveChatScroll,
    spotAt,
    toReplaySpot,
    topFor,
    type ChatScrollSpot,
} from './chatScrollMemory'
import { loadPaneScroll, savePaneScroll } from '../paneScrollMemory'
import { usePaneChrome } from '../ui/paneChrome'
import { easeFromCss, glideMs, glideTop } from './chatJump'
import type { SlashCommandState } from './chatSlashCommands'
import styles from './ChatTranscript.module.css'
import { reducedMotion } from '../reducedMotion'

/** Input that means the person is scrolling the transcript themselves. */
const INPUT_EVENTS = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const

export type ChatTranscriptProps = {
    items: readonly TurnItem[]
    /** Label for assistant turns (the persona name). */
    persona: string
    /** The bot's crystal — the avatar on the LOWEST assistant row only
     *  (chatAvatar.ts's `avatarIndex`): earlier turns show just the name. Its mood; default
     *  `thinking` while a reply is awaited, else `idle`. */
    avatarMood?: DaemonMood
    awaitingReply: boolean
    turnError: string | null
    /** The backend is retrying a failed model call: one muted line under the working row
     *  (chatRetry.ts words it); null when no retry is in flight. */
    retryNote?: string | null
    /** Shown when items is empty; omit for nothing. */
    empty?: JSX.Element
    onAnswerPermission: (
        id: string,
        behavior: 'allow' | 'deny',
        always: boolean,
    ) => void
    onAnswerQuestion: (
        id: string,
        answers: Record<string, string> | null,
    ) => void
    onCancelQueued: (queueId: string) => void
    /** The conversation this transcript shows, and where a button's `send` goes (the session's
     *  sendText). Together they make an assistant message's ```button fences live. */
    chatId?: string
    onSend?: (text: string) => void
    /** Selection-reply button + bubble context menu "Reply". */
    onReply: (text: string) => void
    /** Subscribe to appends (pass session.onAppend). Follow-bottom + the jump to the latest live here. */
    subscribeAppend?: (
        listener: (force: boolean, history: boolean) => void,
    ) => () => void
    /** 'pane' (default): the list's own inline padding. 'flush': none, so the turn column's left
     *  edge is the host's — the column layout aligns transcript, composer and controls on one edge. */
    inset?: 'pane' | 'flush'
    /** Vault notes and memory notes that links inside messages resolve against, as in a note. */
    noteNames?: () => NoteCandidate[]
    memoryNames?: () => MemoryCandidate[]
    /** Whether a user turn's leading command names a real one (chatSlashCommands.ts's
     *  `slashCommandState`); an unknown one is drawn in the danger voice. */
    slashCommandState?: (name: string) => SlashCommandState | null
    class?: string
}

/** The current text selection IF it lies within `container` (a message bubble), else "". */
function selectionWithin(container: HTMLElement | null): string {
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return ''
    const text = sel.toString().trim()
    if (!text) return ''
    if (
        container &&
        !container.contains(sel.getRangeAt(0).commonAncestorContainer)
    )
        return ''
    return text
}

const ChatTranscript: Component<ChatTranscriptProps> = props => {
    // The pane this transcript sits in, whose scroll spot is kept per pane (paneScrollMemory.ts).
    // Read untracked, and never once the pane tree has disposed it: the id resolves through the
    // tree's split accessors, which throw on a read after a closed split tore them down.
    const paneLeaf = usePaneChrome()?.leafId
    const paneLeafId = (): string | undefined => {
        try {
            return untrack(() => paneLeaf?.())
        } catch {
            return undefined
        }
    }
    let list!: HTMLDivElement

    // `children()` resolves the `empty` JSX prop ONCE and memoizes it — reading `props.empty`
    // directly in both the Show `when` and its body would run the getter twice, instantiating the
    // caller's EmptyState tree a second time on every read (and rebuilding it on every
    // empty↔non-empty flip).
    const empty = children(() => props.empty)

    // Which item carries the crystal — -1 while the awaiting row below the list holds it instead.
    const crystalAt = createMemo(() =>
        avatarIndex(props.items, props.awaitingReply),
    )
    const crystal = () => (
        <DaemonCrystal
            mood={
                props.avatarMood ?? (props.awaitingReply ? 'thinking' : 'idle')
            }
            size="avatar"
            label={props.persona.toLowerCase()}
        />
    )

    const [following, setFollowing] = createSignal(true)
    /** Scrolled up off the live tail, with something to go back to. */
    const away = () => !following() && props.items.length > 0
    const [selReply, setSelReply] = createSignal<{
        x: number
        y: number
        text: string
    } | null>(null)
    const [menu, setMenu] = createSignal<{
        x: number
        y: number
        items: MenuItem[]
    } | null>(null)

    // The "latest" glide: nonzero while the list animates down to the live tail. Its frames move
    // the list, so scroll events during it do not judge `following`; an append during it is left to
    // the glide, which re-reads the bottom every frame.
    let glide = 0
    const endGlide = () => {
        if (!glide) return false
        cancelAnimationFrame(glide)
        glide = 0
        for (const ev of INPUT_EVENTS) list.removeEventListener(ev, takeOver)
        return true
    }
    // The person scrolls mid-glide: stop, and let where they leave it decide `following`.
    const takeOver = () => {
        if (endGlide()) onListScroll()
    }
    onCleanup(endGlide)

    /** Animate the list down to the live tail (the `latest` button). Instant under reduced motion. */
    const glideToBottom = () => {
        endGlide()
        const cs = getComputedStyle(list)
        const duration = glideMs(
            cs.getPropertyValue('--dur-pop'),
            reducedMotion(),
        )
        const bottom = () => list.scrollHeight - list.clientHeight
        if (duration <= 0) {
            list.scrollTop = list.scrollHeight
            return
        }
        const ease = easeFromCss(cs.getPropertyValue('--ease'))
        const from = list.scrollTop
        const start = performance.now()
        for (const ev of INPUT_EVENTS)
            list.addEventListener(ev, takeOver, { passive: true })
        const tick = (now: number) => {
            const step = glideTop(from, bottom(), now - start, duration, ease)
            list.scrollTop = step.top
            if (!step.done) glide = requestAnimationFrame(tick)
            else if (endGlide()) onListScroll()
        }
        glide = requestAnimationFrame(tick)
    }

    const scrollToBottom = (force = false, smooth = false) => {
        // A forced jump (the button, a sent message) wins over a restore still holding its spot.
        if (force) {
            endRestore()
            setFollowing(true)
            // The person chose the bottom: a later resume must not send them back up.
            restoredSpot = undefined
        }
        if (!following()) return
        if (smooth) return glideToBottom()
        // New text mid-glide: the glide already lands on the moving tail. A sent message or a
        // notice still jumps at once.
        if (glide && !force) return
        endGlide()
        queueMicrotask(() => {
            if (list) list.scrollTop = list.scrollHeight
        })
    }

    // Each message's top in the list's content. Rows are the list's first `items.length` children
    // (the empty slot renders only with no items). offsetTop ignores the list's own scroll.
    const rowTops = () => {
        const rows = Array.from(list.children).slice(0, props.items.length)
        return rows.map(r => (r as HTMLElement).offsetTop - list.offsetTop)
    }

    // Restoring: true from mount until the rows stop changing height or the person scrolls. While
    // it runs, the saved spot is re-applied every frame and scroll events do not overwrite it.
    let restoring = false
    let endRestore = () => {}
    // Ends the hold without saving where the list sits at that moment.
    let dropRestore = () => {}
    // The spot this mount put back, counted in replayed rows (`toReplaySpot`), kept until the
    // person scrolls away from it. A resumed session (after a restart) sends its whole transcript
    // a moment later, and that rebuild returns here instead of jumping to the bottom.
    let restoredSpot: ChatScrollSpot | undefined
    // One cleanup for every hold: a hold started by a later history frame adds none of its own.
    // Unmounting only tears down; it never saves the spot. A cleanup runs while the pane's props
    // already describe whatever replaced this chat (a closed tab's pane now reads the new active
    // tab, a split with no content), so reading `props.chatId` here threw mid-update and froze
    // the tab switch with the chat left on screen. The spot is unchanged while restoring anyway.
    onCleanup(() => dropRestore())

    /** Hold `spot` while the transcript settles: a remount shows every message as plain text and
     *  swaps in its note view as it nears the viewport (NoteProse `lazy`), and CodeMirror measures
     *  after that, so the rows keep changing height for a while after the first frame. Ends once
     *  the content height has been still for SETTLE_MS, after MAX_MS, or at the first wheel, touch,
     *  pointer or key in the list. */
    const SETTLE_MS = 600
    const MAX_MS = 5000
    const holdSpot = (spot: ChatScrollSpot) => {
        restoring = true
        const start = performance.now()
        let stillSince = start
        let lastHeight = -1
        let frame = 0
        const teardown = () => {
            if (!restoring) return false
            restoring = false
            cancelAnimationFrame(frame)
            for (const ev of INPUT_EVENTS) list.removeEventListener(ev, stop)
            return true
        }
        const stop = () => {
            if (teardown()) onListScroll()
        }
        for (const ev of INPUT_EVENTS)
            list.addEventListener(ev, stop, { passive: true })
        endRestore = stop
        dropRestore = teardown
        const tick = (now: number) => {
            if (!restoring) return
            if (list.clientHeight > 0) {
                const top = topFor(spot, rowTops(), list)
                if (Math.abs(list.scrollTop - top) > 1) list.scrollTop = top
                if (list.scrollHeight !== lastHeight) {
                    lastHeight = list.scrollHeight
                    stillSince = now
                }
            } else stillSince = now
            if (now - stillSince >= SETTLE_MS || now - start >= MAX_MS)
                return stop()
            frame = requestAnimationFrame(tick)
        }
        frame = requestAnimationFrame(tick)
    }

    onMount(() => {
        // This pane's own spot (kept per pane, across a restart) first, then the chat's last spot.
        const leaf = paneLeafId()
        const own =
            leaf && props.chatId
                ? loadPaneScroll(leaf, 'chat', props.chatId)
                : undefined
        const saved = isChatScrollSpot(own)
            ? fromReplaySpot(own, props.items)
            : props.chatId
              ? loadChatScroll(props.chatId)
              : undefined
        const spot = saved ?? { bottom: true as const }
        setFollowing(spot.bottom || spot.row >= props.items.length)
        holdSpot(spot)
        if (!spot.bottom) {
            // A pane spot is already replay-counted, and the transcript may still be empty (a
            // resumed session before its history lands), which would clamp it to row 0.
            restoredSpot = isChatScrollSpot(own)
                ? own
                : toReplaySpot(spot, props.items)
            const forget = () => {
                restoredSpot = undefined
                for (const ev of INPUT_EVENTS) list.removeEventListener(ev, forget)
            }
            for (const ev of INPUT_EVENTS)
                list.addEventListener(ev, forget, { passive: true })
            onCleanup(forget)
        }
        const unsub = props.subscribeAppend?.((force, history) => {
            const kept = restoredSpot
            if (history && kept && !kept.bottom) {
                // The rebuilt rows render at the top for a moment: no spot is saved from that.
                dropRestore()
                const back = fromReplaySpot(kept, props.items)
                setFollowing(!back.bottom && back.row >= props.items.length)
                holdSpot(back)
                return
            }
            scrollToBottom(force)
        })
        if (unsub) onCleanup(unsub)
    })

    // The list gets shorter when something over the composer grows (the running agents unfold, a draft
    // wraps). A list that sat on the live tail stays on it instead of losing its last lines. Judged
    // from where the list sat at its last height, not from `following`: that is only re-judged on a
    // scroll, so it still holds for someone who opened a tool row at the tail and is reading above the
    // end, and its slack would swallow a small scroll up made while the list is still shrinking. A new
    // width rewraps the rows, so the old height says nothing and `following` decides.
    onMount(() => {
        let height = list.clientHeight
        let width = list.clientWidth
        const observer = new ResizeObserver(() => {
            if (list.clientHeight === 0) return
            const gap = list.scrollHeight - list.scrollTop - height
            const onTail =
                list.clientWidth === width ? Math.abs(gap) <= 2 : following()
            height = list.clientHeight
            width = list.clientWidth
            if (onTail && !restoring && !glide)
                list.scrollTop = list.scrollHeight
        })
        observer.observe(list)
        onCleanup(() => observer.disconnect())
    })

    // A new notice (a refused send or attach, a lost connection) is brought into view: it answers
    // what the person just did, so it must not sit below the fold where they scrolled away from it.
    createEffect(
        on(
            () => props.turnError,
            msg => {
                if (msg) scrollToBottom(true)
            },
            { defer: true },
        ),
    )

    const turnNotice = () => (
        <Show when={props.turnError}>
            {msg => (
                <ChatTurnColumn>
                    <ChatNote icon="TriangleAlert" tone="danger">
                        {msg()}
                    </ChatNote>
                </ChatTurnColumn>
            )}
        </Show>
    )

    const onListScroll = () => {
        if (!list || restoring || glide || list.clientHeight === 0) return
        setFollowing(
            list.scrollHeight - list.scrollTop - list.clientHeight <
                BOTTOM_SLACK,
        )
        // An empty transcript (a resumed session before its history lands) has no spot to keep.
        if (props.chatId && props.items.length) {
            const spot = spotAt(rowTops(), list)
            saveChatScroll(props.chatId, spot)
            const replay = toReplaySpot(spot, props.items)
            // Moved away from the spot this mount put back, by any means: a later resume keeps
            // the reader where they are now.
            if (
                restoredSpot &&
                (replay.bottom || restoredSpot.bottom || replay.row !== restoredSpot.row)
            )
                restoredSpot = undefined
            const leaf = paneLeafId()
            if (leaf) savePaneScroll(leaf, 'chat', props.chatId, replay)
        }
        // The floating selection-reply button is anchored to a viewport position that scrolling
        // invalidates — drop it (a fresh selection re-shows it).
        if (selReply()) setSelReply(null)
    }

    /** Right-click a prose bubble → Reply/Copy. Reply always quotes the WHOLE message (the floating
     *  "Reply" button anchored above a selection is the sole selection-reply path); Copy prefers a
     *  live selection, else the whole message. */
    const onBubbleContextMenu = (e: MouseEvent, text: string) => {
        if (!text.trim()) return // nothing to quote/copy (e.g. an image-only bubble)
        e.preventDefault()
        const selected = selectionWithin(e.currentTarget as HTMLElement)
        const items: MenuItem[] = [
            {
                label: 'Reply',
                icon: 'Reply',
                onSelect: () => props.onReply(text),
            },
            {
                label: 'Copy',
                icon: 'Copy',
                onSelect: () => copyText(selected || text),
            },
        ]
        setMenu({ x: e.clientX, y: e.clientY, items })
    }

    /** On mouse-up, if there's a non-empty text selection inside a message bubble, float a "Reply"
     *  button just above it. Deferred a microtask so the browser has finalized the selection. */
    const onListMouseUp = () => {
        queueMicrotask(() => {
            const sel = window.getSelection()
            if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
                setSelReply(null)
                return
            }
            const text = sel.toString().trim()
            const range = sel.getRangeAt(0)
            const node = range.commonAncestorContainer
            const el = (
                node.nodeType === 1 ? (node as Element) : node.parentElement
            )?.closest?.('[data-chat-bubble]')
            if (!text || !el) {
                setSelReply(null)
                return
            }
            const rect = range.getBoundingClientRect()
            setSelReply({ x: rect.left + rect.width / 2, y: rect.top, text })
        })
    }

    return (
        <ChatVaultNamesContext.Provider
            value={{
                noteNames: () => props.noteNames?.() ?? [],
                memoryNames: () => props.memoryNames?.() ?? [],
            }}
        >
            <div class={`${styles['chat-list-wrap']} ${props.class ?? ''}`}>
                <div
                    class={styles['chat-list']}
                    classList={{
                        [styles['chat-list--flush']]: props.inset === 'flush',
                        [styles['chat-list--away']]: away(),
                    }}
                    ref={list!}
                    data-chat-list
                    onScroll={onListScroll}
                    onMouseDown={() => setSelReply(null) /* it would sit over the next selection */}
                    onMouseUp={onListMouseUp}
                >
                    <Show when={props.items.length === 0 && empty()}>
                        <div class={styles['chat-empty']}>
                            {/* The notice shares the greeting's full-height slot, or it lands below
                                the fold. */}
                            <div class={styles['chat-empty-stack']}>
                                {empty()}
                                {turnNotice()}
                            </div>
                        </div>
                    </Show>
                    <For each={props.items}>
                        {(item, i) => {
                            if (item.role === 'system')
                                return <ChatSystemNote text={item.text} />
                            if (item.role === 'assistant')
                                return (
                                    <ChatAssistantTurn
                                        item={item as AssistantItem}
                                        persona={props.persona}
                                        avatar={
                                            i() === crystalAt()
                                                ? crystal()
                                                : undefined
                                        }
                                        onAnswerPermission={
                                            props.onAnswerPermission
                                        }
                                        onAnswerQuestion={
                                            props.onAnswerQuestion
                                        }
                                        onBubbleContextMenu={
                                            onBubbleContextMenu
                                        }
                                        chatId={props.chatId}
                                        onSend={props.onSend}
                                    />
                                )
                            return (
                                <ChatUserTurn
                                    item={item as UserItem}
                                    onCancelQueued={props.onCancelQueued}
                                    onBubbleContextMenu={onBubbleContextMenu}
                                    commandState={props.slashCommandState}
                                />
                            )
                        }}
                    </For>
                    <Show when={props.awaitingReply}>
                        <ChatTurnColumn class={styles['chat-row']}>
                            <ChatTurnLabel
                                label={props.persona}
                                avatar={crystal()}
                            />
                            <ChatNote>
                                working
                                <Caret />
                            </ChatNote>
                            <Show when={props.retryNote}>
                                {note => <ChatNote>{note()}</ChatNote>}
                            </Show>
                        </ChatTurnColumn>
                    </Show>
                    <Show when={!(props.items.length === 0 && empty())}>
                        {turnNotice()}
                    </Show>
                </div>
                {/* The way back to the live tail while the user has scrolled up off it: the app's dashed
                    line with the button in it, on ground the list's mask keeps clear of text. */}
                <Show when={away()}>
                    <div
                        class={styles.latest}
                        classList={{
                            [styles['latest--flush']]: props.inset === 'flush',
                        }}
                        data-chat-latest=""
                    >
                        <div class={styles['latest-side']}>
                            <DashRule />
                        </div>
                        <IconTextButton
                            icon="ArrowDown"
                            class={styles['latest-button']}
                            onClick={() => scrollToBottom(true, true)}
                        >
                            latest
                        </IconTextButton>
                        <div class={styles['latest-side']}>
                            <DashRule />
                        </div>
                    </div>
                </Show>
                {/* Floating "Reply" on an active text selection inside a bubble. onMouseDown +
                    preventDefault keeps the selection alive so onReply quotes it before it collapses.
                    The Popover is its surface: the bracket register paints no fill, and this floats
                    over the prose above the selection. It is portalled to <body>: every pane is
                    `contain: strict` (PaneLeaf.module.css), which makes the pane the containing block
                    of a `position: fixed` descendant, so viewport coordinates placed inside the pane
                    would land offset by the pane's own position. */}
                <Show when={selReply()}>
                    {s => (
                        <Portal>
                            <Popover
                                class={styles['chat-sel-reply']}
                                style={{ left: `${s().x}px`, top: `${s().y}px` }}
                            >
                                <TextButton
                                    onMouseDown={e => {
                                        e.preventDefault()
                                        props.onReply(s().text)
                                        window.getSelection()?.removeAllRanges()
                                        setSelReply(null)
                                    }}
                                >
                                    reply
                                </TextButton>
                            </Popover>
                        </Portal>
                    )}
                </Show>
                <Show when={menu()}>
                    {m => (
                        <ContextMenu
                            x={m().x}
                            y={m().y}
                            items={m().items}
                            onClose={() => setMenu(null)}
                        />
                    )}
                </Show>
            </div>
        </ChatVaultNamesContext.Provider>
    )
}

export default ChatTranscript
