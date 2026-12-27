// Visual spec for <ChatTranscript> — the scrollable message list. Covers the shapes Acceptance
// calls out (lowercase turn labels, tool-row layout, bold-not-larger prose, no dead empty band)
// plus the transient rows (awaiting reply, turn error) and narrow layout. `play()` stories prove
// the callback wiring the interface promises: cancel-queued, a permission answer, and the bubble
// context menu's Reply.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import {
    expect,
    fireEvent,
    fn,
    userEvent,
    waitFor,
    within,
} from 'storybook/test'
import { createSignal, Show, type Component } from 'solid-js'
import { createStore, produce } from 'solid-js/store'
import ChatTranscript from './ChatTranscript'
import ChatSessionBody from './ChatSessionBody'
import { makeStubChatSession } from './_stubChatSession'
import {
    applyChatFrame,
    buildTranscript,
    type TurnItem,
} from './chatTranscriptLogic'
import type { ChatFrame } from '../../../core/src/chat'
import EmptyState from '../ui/EmptyState'
import TextButton from '../ui/TextButton'
import Text from '../ui/Text'
import { foldArrows, noteProseReady } from '../ui/_noteProseReady'
import {
    COMMAND_OUTPUT_ITEMS,
    CONVERSATION_ITEMS,
    IMAGE_TURN_ITEMS,
    INLINE_PROMPT_ITEMS,
    MULTI_TURN_ITEMS,
    QUEUED_ITEMS,
    SYSTEM_NOTE_ITEMS,
    THINKING_ITEMS,
    TOOL_CALL_ITEMS,
    WIDE_CONTENT_ITEMS,
    longFrames,
    proseFrames,
} from './_transcriptFixtures'

const meta = {
    title: 'Chat/ChatTranscript',
    component: ChatTranscript,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof ChatTranscript>

export default meta
type Story = StoryObj<typeof meta>

const noop = {
    onAnswerPermission: fn(),
    onAnswerQuestion: fn(),
    onCancelQueued: fn(),
    onReply: fn(),
}

// CONVERSATION_ITEMS[1] is the assistant turn's sole text part — the exact string a bubble
// right-click "Reply" must quote.
const conversationAssistantText =
    CONVERSATION_ITEMS[1].role === 'assistant' &&
    CONVERSATION_ITEMS[1].parts[0].kind === 'text'
        ? CONVERSATION_ITEMS[1].parts[0].text
        : ''

/** A prose conversation, including a bulleted list with a bold run. */
export const Conversation: Story = {
    render: () => (
        <div style={{ width: '760px', height: '520px', display: 'flex' }}>
            <ChatTranscript
                items={CONVERSATION_ITEMS}
                persona="bismuth"
                awaitingReply={false}
                turnError={null}
                {...noop}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await noteProseReady(canvasElement)
        const canvas = within(canvasElement)
        // Right-click the assistant's prose bubble → Reply, and confirm onReply fires with its
        // exact text (not just "was called"). The menu renders through <Portal> into
        // document.body, outside the canvas, so it is found from the body.
        const bubble = canvas.getByText(/A few things landed/)
        await fireEvent.contextMenu(bubble)
        const replyRow = await within(document.body).findByText('Reply')
        await userEvent.click(replyRow)
        await expect(noop.onReply).toHaveBeenCalledWith(
            conversationAssistantText,
        )
    },
}

/** Collapse a message: the chevron beside a turn's label folds the whole turn to its label row and
 *  the first line of what it said; clicking again opens it. */
export const CollapsedTurn: Story = {
    render: () => (
        <div style={{ width: '760px', height: '520px', display: 'flex' }}>
            <ChatTranscript
                items={CONVERSATION_ITEMS}
                persona="bismuth"
                awaitingReply={false}
                turnError={null}
                {...noop}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await noteProseReady(canvasElement)
        const canvas = within(canvasElement)
        const [, assistant] = canvas.getAllByRole('button', {
            name: 'Collapse message',
        })
        await userEvent.click(assistant!)
        await waitFor(() =>
            expect(canvas.queryByText(/Fixed a bug/)).not.toBeInTheDocument(),
        )
        // The folded row keeps the first line, and the turns around it are untouched.
        await expect(
            canvas.getAllByText('A few things landed:').length,
        ).toBeGreaterThan(0)
        await expect(canvas.getByText('Nice, thanks.')).toBeVisible()
        await expect(
            canvas.getByRole('button', { name: 'Expand message' }),
        ).toHaveAttribute('aria-expanded', 'false')
    },
}

const SECTIONED_ITEMS: TurnItem[] = [
    { role: 'user', text: 'How do I run it locally?' },
    {
        role: 'assistant',
        parts: [
            {
                kind: 'text',
                text: [
                    '## Setup',
                    '',
                    '- **Install**',
                    '    - `bun install` at the repo root',
                    '        - once per clone',
                    '        - again after a lockfile change',
                    '    - `bun run hooks:install` on a fresh clone',
                    '- Run `bun run dev:browser`',
                    '',
                    '## Troubleshooting',
                    '',
                    'A second dev server dies with `EADDRINUSE`.',
                ].join('\n'),
            },
        ],
        footer: null,
    },
]

/** Headings and bullets fold inside a transcript turn exactly as in a note (the message IS the note
 *  view), and every triangle — a section's, a sub-bullet's, the message's own — is the one fold
 *  glyph, hanging on one column in the gutter. Folding the turn takes its folds with it. */
export const FoldsInTurn: Story = {
    render: () => (
        <div style={{ width: '760px', height: '520px', display: 'flex' }}>
            <ChatTranscript
                items={SECTIONED_ITEMS}
                persona="bismuth"
                awaitingReply={false}
                turnError={null}
                {...noop}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await noteProseReady(canvasElement)
        const canvas = within(canvasElement)
        await noteProseReady(canvasElement, 2)
        const arrows = foldArrows(canvasElement)
        const section = arrows.get('h|2|Troubleshooting|0')!
        await expect(arrows.has('l|`bun install` at the repo root|0')).toBe(true)
        const message = canvas.getAllByRole('button', {
            name: 'Collapse message',
        })[1]!
        // Not clipped by the turn's own fold box: the section triangle paints where it sits.
        const r = section.getBoundingClientRect()
        const hit = document.elementFromPoint(
            r.left + r.width / 2,
            r.top + r.height / 2,
        )
        await expect(section.contains(hit)).toBe(true)
        // The message's triangle and a heading's sit on one column, left of the text.
        const centre = (el: Element) => {
            const g = el.querySelector('[data-fold-glyph]')!.getBoundingClientRect()
            return g.left + g.width / 2
        }
        await expect(Math.abs(centre(message) - centre(section))).toBeLessThan(1)
        const text = canvas.getByText('Troubleshooting').getBoundingClientRect()
        await expect(message.getBoundingClientRect().right).toBeLessThanOrEqual(
            text.left,
        )
        await userEvent.click(section)
        await waitFor(() =>
            expect(canvas.queryByText(/EADDRINUSE/)).not.toBeInTheDocument(),
        )
    },
}

/** Select a phrase mid-bubble: the floating `[reply]` sits over the line of prose above it, so its
 *  own opaque surface is what keeps the label legible against the text behind. */
export const SelectionReply: Story = {
    render: () => (
        <div style={{ width: '760px', height: '520px', display: 'flex' }}>
            <ChatTranscript
                items={CONVERSATION_ITEMS}
                persona="bismuth"
                awaitingReply={false}
                turnError={null}
                {...noop}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await noteProseReady(canvasElement)
        const item = within(canvasElement).getByText(
            /queued messages could double-send/,
        )
        const textNode = [...item.childNodes].find(
            n => n.nodeType === 3 && n.textContent?.includes('queued'),
        ) as Text
        const start = textNode.data.indexOf('queued messages')
        const range = document.createRange()
        range.setStart(textNode, start)
        range.setEnd(textNode, start + 'queued messages'.length)
        const sel = window.getSelection()
        sel?.removeAllRanges()
        sel?.addRange(range)
        await fireEvent.mouseUp(item)
        // Portalled to <body>: a pane is `contain: strict`, so a fixed element left inside it would
        // be placed relative to the pane, not the viewport.
        const reply = await within(document.body).findByRole('button', {
            name: 'reply',
        })
        await expect(canvasElement.contains(reply)).toBe(false)
        // The surface behind the label is opaque, not the transparent bracket register.
        const surface = reply.closest('[data-popover]')
        await expect(surface).not.toBeNull()
        // It sits centred over the selection, just above it.
        const sr = range.getBoundingClientRect()
        const pr = (surface as Element).getBoundingClientRect()
        await expect(
            Math.abs(pr.left + pr.width / 2 - (sr.left + sr.width / 2)),
        ).toBeLessThan(2)
        await expect(pr.bottom).toBeLessThanOrEqual(sr.top)
        await expect(sr.top - pr.bottom).toBeLessThan(16)
        const bg = getComputedStyle(surface as Element).backgroundColor
        await expect(bg).not.toBe('rgba(0, 0, 0, 0)')
        await expect(bg).not.toBe('transparent')
    },
}

/** Every crystal in the canvas, and every label reading `name`, top to bottom. */
function crystalsAndLabels(canvasElement: HTMLElement, name: string) {
    const crystals = [
        ...canvasElement.querySelectorAll<HTMLElement>(
            '[data-testid="daemon-crystal"]',
        ),
    ]
    const labels = within(canvasElement)
        .getAllByText(name)
        .map(el => el.getBoundingClientRect())
        .sort((a, b) => a.top - b.top)
    return { crystals, labels }
}

/** The one crystal sits on the row of the LAST `name` label, to its left. */
async function expectCrystalOnLastLabel(canvasElement: HTMLElement, name: string) {
    const { crystals, labels } = crystalsAndLabels(canvasElement, name)
    await expect(crystals.length).toBe(1)
    const f = crystals[0].getBoundingClientRect()
    const last = labels[labels.length - 1]
    await expect(
        Math.abs(f.top + f.height / 2 - (last.top + last.height / 2)),
    ).toBeLessThan(4)
    await expect(f.right).toBeLessThan(last.left)
    return { crystal: crystals[0], labels }
}

/** Several exchanges: the bot's crystal is the avatar of the LOWEST assistant turn only, with the name
 *  to its right; every earlier assistant turn shows just the name. */
export const LowestTurnAvatar: Story = {
    render: () => (
        <div style={{ width: '760px', height: '620px', display: 'flex' }}>
            <ChatTranscript
                items={MULTI_TURN_ITEMS}
                persona="Sage"
                awaitingReply={false}
                turnError={null}
                {...noop}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await noteProseReady(canvasElement)
        const { crystal, labels } = await expectCrystalOnLastLabel(
            canvasElement,
            'sage',
        )
        await expect(labels.length).toBe(3)
        await expect(crystal.getAttribute('aria-label')).toBe('sage: ready')
    },
}

/** Tool calls in every state: settled ok, settled error, still pending. */
export const ToolCalls: Story = {
    render: () => (
        <div style={{ width: '760px', height: '520px', display: 'flex' }}>
            <ChatTranscript
                items={TOOL_CALL_ITEMS}
                persona="bismuth"
                awaitingReply={false}
                turnError={null}
                {...noop}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await noteProseReady(canvasElement)
        const canvas = within(canvasElement)
        await expect(canvas.getByText('Grep')).toBeInTheDocument()
        await expect(canvas.getByText('Bash')).toBeInTheDocument()
        await expect(canvas.getByText('Read')).toBeInTheDocument()
    },
}

/** An unanswered permission, an already-answered one, and an AskUserQuestion card. */
export const InlinePrompts: Story = {
    render: args => (
        <div style={{ width: '760px', height: '520px', display: 'flex' }}>
            <ChatTranscript
                items={INLINE_PROMPT_ITEMS}
                persona="bismuth"
                awaitingReply={false}
                turnError={null}
                onAnswerPermission={args.onAnswerPermission}
                onAnswerQuestion={noop.onAnswerQuestion}
                onCancelQueued={noop.onCancelQueued}
                onReply={noop.onReply}
            />
        </div>
    ),
    args: { onAnswerPermission: fn() },
    play: async ({ canvasElement, args }) => {
        await noteProseReady(canvasElement)
        const canvas = within(canvasElement)
        await userEvent.click(
            canvas.getAllByRole('button', { name: 'allow' })[0],
        )
        await expect(args.onAnswerPermission).toHaveBeenCalledWith(
            'perm-1',
            'allow',
            false,
        )
    },
}

/** A slash-command result renders as ordinary chat prose — no command-output box. */
export const SlashCommandReply: Story = {
    render: () => (
        <div style={{ width: '760px', height: '520px', display: 'flex' }}>
            <ChatTranscript
                items={COMMAND_OUTPUT_ITEMS}
                persona="bismuth"
                awaitingReply={false}
                turnError={null}
                {...noop}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await noteProseReady(canvasElement)
        const canvas = within(canvasElement)
        await expect(canvas.getByText('/context')).toBeInTheDocument()
        // the note's table widget draws its cells after the view mounts
        await expect(await canvas.findByText('tokens')).toBeInTheDocument()
    },
}

/** No items — the caller's `empty` JSX centred, no dead band below it. */
export const Empty: Story = {
    render: () => (
        <div style={{ width: '760px', height: '520px', display: 'flex' }}>
            <ChatTranscript
                items={[]}
                persona="bismuth"
                awaitingReply={false}
                turnError={null}
                empty={<EmptyState>Ask bismuth anything.</EmptyState>}
                {...noop}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await noteProseReady(canvasElement)
        const canvas = within(canvasElement)
        await expect(
            canvas.getByText('Ask bismuth anything.'),
        ).toBeInTheDocument()
    },
}

/** Pre-first-delta — the "working" indicator under the persona's label, which carries the crystal
 *  while it waits. */
export const AwaitingReply: Story = {
    render: () => (
        <div style={{ width: '760px', height: '520px', display: 'flex' }}>
            <ChatTranscript
                items={[
                    ...CONVERSATION_ITEMS,
                    { role: 'user', text: 'Summarize the vault.' },
                ]}
                persona="bismuth"
                awaitingReply
                turnError={null}
                {...noop}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await noteProseReady(canvasElement)
        const canvas = within(canvasElement)
        await expect(canvas.getByText(/working/)).toBeInTheDocument()
        // The working row is the lowest assistant row, so it takes the crystal (thinking) and the
        // finished turn above it goes back to just the name.
        const { crystal } = await expectCrystalOnLastLabel(canvasElement, 'bismuth')
        await expect(crystal.dataset.mood).toBe('thinking')
    },
}

/** The backend is retrying a failed model call: a muted line under the working row. */
export const Retrying: Story = {
    render: () => (
        <div style={{ width: '760px', height: '520px', display: 'flex' }}>
            <ChatTranscript
                items={[
                    ...CONVERSATION_ITEMS,
                    { role: 'user', text: 'Summarize the vault.' },
                ]}
                persona="bismuth"
                awaitingReply
                turnError={null}
                retryNote="retrying // attempt 2 of 3"
                {...noop}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await noteProseReady(canvasElement)
        const canvas = within(canvasElement)
        await expect(canvas.getByText(/working/)).toBeInTheDocument()
        const note = canvas.getByText('retrying // attempt 2 of 3')
        await expect(note).toBeInTheDocument()
        await expect(note.closest('[role="alert"]')).toBeNull()
    },
}

/** A recoverable per-turn error, shown after the last turn. */
export const TurnError: Story = {
    render: () => (
        <div style={{ width: '760px', height: '520px', display: 'flex' }}>
            <ChatTranscript
                items={CONVERSATION_ITEMS}
                persona="bismuth"
                awaitingReply={false}
                turnError="Lost connection to the daemon — retrying…"
                {...noop}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await noteProseReady(canvasElement)
        const canvas = within(canvasElement)
        await expect(
            canvas.getByText('Lost connection to the daemon — retrying…'),
        ).toBeInTheDocument()
    },
}

/** A refused attach or send in a chat with no messages yet: the notice sits under the greeting,
 *  inside the transcript's visible area, not below the greeting's full-height slot. */
export const EmptyWithNotice: Story = {
    render: () => (
        <div style={{ width: '760px', height: '520px', display: 'flex' }}>
            <ChatTranscript
                items={[]}
                persona="bismuth"
                awaitingReply={false}
                turnError="No room for another image in this message — send these first, then attach it."
                empty={<EmptyState>Ask bismuth anything.</EmptyState>}
                {...noop}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await noteProseReady(canvasElement)
        const canvas = within(canvasElement)
        const notice = canvas.getByText(/No room for another image/)
        const list = canvasElement.querySelector('[data-chat-list]')!
        const n = notice.getBoundingClientRect()
        const l = list.getBoundingClientRect()
        await expect(n.top).toBeGreaterThanOrEqual(l.top)
        await expect(n.bottom).toBeLessThanOrEqual(l.bottom)
    },
}

/** A queued (staged) user turn, dimmed, with a cancel button. */
export const Queued: Story = {
    render: args => (
        <div style={{ width: '760px', height: '520px', display: 'flex' }}>
            <ChatTranscript
                items={QUEUED_ITEMS}
                persona="bismuth"
                awaitingReply={false}
                turnError={null}
                onAnswerPermission={noop.onAnswerPermission}
                onAnswerQuestion={noop.onAnswerQuestion}
                onCancelQueued={args.onCancelQueued}
                onReply={noop.onReply}
            />
        </div>
    ),
    args: { onCancelQueued: fn() },
    play: async ({ canvasElement, args }) => {
        await noteProseReady(canvasElement)
        const canvas = within(canvasElement)
        await userEvent.click(
            canvas.getByRole('button', { name: 'Cancel queued message' }),
        )
        await expect(args.onCancelQueued).toHaveBeenCalledWith('q-abc')
    },
}

/** A narrow (360px) viewport — proves the reading column still reads at phone width. */
export const Narrow360: Story = {
    render: () => (
        <div style={{ width: '360px', height: '520px', display: 'flex' }}>
            <ChatTranscript
                items={CONVERSATION_ITEMS}
                persona="bismuth"
                awaitingReply={false}
                turnError={null}
                {...noop}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await noteProseReady(canvasElement)
        const canvas = within(canvasElement)
        await expect(
            canvas.getByText(/A few things landed/),
        ).toBeInTheDocument()
    },
}

/** Content wider than the reading column: the table wraps into it, the math scrolls inside itself,
 *  and the transcript has no sideways range at all. */
export const WideContent: Story = {
    render: () => (
        <div style={{ width: '760px', height: '620px', display: 'flex' }}>
            <ChatTranscript
                items={WIDE_CONTENT_ITEMS}
                persona="bismuth"
                awaitingReply={false}
                turnError={`A failure about ${'unbroken'.repeat(40)}`}
                {...noop}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await noteProseReady(canvasElement)
        const block = (selector: string) =>
            canvasElement.querySelector<HTMLElement>(selector)
        await waitFor(() => expect(block('.cm-math-block')).not.toBeNull())
        // The table wraps into the column; the unbreakable math scrolls inside itself.
        const table = block('.cm-table-scroll')!
        await expect(table.clientWidth).toBeLessThanOrEqual(680)
        await waitFor(() => {
            const math = block('.cm-math-block')!
            return expect(math.scrollWidth).toBeGreaterThan(math.clientWidth)
        })
        const list = block('[data-note-prose]')!.closest<HTMLElement>(
            '[data-chat-list]',
        )!
        await expect(list.scrollWidth).toBe(list.clientWidth)
    },
}

/** A turn that reasoned before answering (ChatThinkingBlock, collapsed by default) followed by a
 *  non-error system notice (ChatSystemNote, BUG #87) — neither part kind had a story before. */
export const ThinkingAndSystemNote: Story = {
    render: () => (
        <div style={{ width: '760px', height: '520px', display: 'flex' }}>
            <ChatTranscript
                items={[...THINKING_ITEMS, ...SYSTEM_NOTE_ITEMS]}
                persona="bismuth"
                awaitingReply={false}
                turnError={null}
                {...noop}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await noteProseReady(canvasElement)
        const canvas = within(canvasElement)
        await expect(canvas.getByText('Thinking')).toBeInTheDocument()
        await expect(
            canvas.getByText('Browser control enabled for this turn.'),
        ).toBeInTheDocument()
    },
}

/** `inset="flush"` (the column layout's usage): zero inline padding on the scroll list, so the turn
 *  column's left edge lands flush with the host's own left edge — no gap most other callers get
 *  from the default `inset="pane"`. */
export const Flush: Story = {
    render: () => (
        <div style={{ width: '520px', height: '400px', display: 'flex' }}>
            <ChatTranscript
                items={CONVERSATION_ITEMS}
                persona="bismuth"
                awaitingReply={false}
                turnError={null}
                inset="flush"
                {...noop}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await noteProseReady(canvasElement)
        const canvas = within(canvasElement)
        const wrap = canvasElement.querySelector(
            '[class*="chat-list-wrap"]',
        ) as HTMLElement
        const line = canvas.getAllByText(/A few things landed/)[0]!
        // The text's first glyph sits at the wrap's own left edge — no inline padding. (A note
        // line's box starts at CodeMirror's 6px line inset, left of its text, so the text is what
        // is measured.)
        const range = document.createRange()
        range.selectNodeContents(line)
        await expect(Math.round(range.getClientRects()[0]!.left)).toBe(
            Math.round(wrap.getBoundingClientRect().left),
        )
    },
}

/** A user turn that arrives with sent images attached, no text. */
export const Images: Story = {
    render: () => (
        <div style={{ width: '760px', height: '520px', display: 'flex' }}>
            <ChatTranscript
                items={IMAGE_TURN_ITEMS}
                persona="bismuth"
                awaitingReply={false}
                turnError={null}
                {...noop}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await noteProseReady(canvasElement)
        const canvas = within(canvasElement)
        await expect(canvas.getByAltText('attachment')).toBeInTheDocument()
        await expect(
            canvas.getByText('Got the screenshot — looking now.'),
        ).toBeInTheDocument()
    },
}

/** A long conversation (`turns` exchanges, each with prose, a list, code and a tool call) held in
 *  a Solid store and grown through `applyChatFrame` exactly as chatSession.ts does, so streaming
 *  into it costs what it costs in the app. `window.__chatStream(text)` appends one assistant delta
 *  and pings the append seam; bench/chatStreamPerf.ts drives it to time a token at length. */

const LongStream: Component<{ turns: number }> = props => {
    const [items, setItems] = createStore<TurnItem[]>(
        buildTranscript(longFrames(props.turns)),
    )
    const listeners = new Set<(force: boolean, history: boolean) => void>()
    ;(
        window as unknown as { __chatStream?: (text: string) => void }
    ).__chatStream = text => {
        let touched = false
        // The same write chatSession.ts's applyFrameToTranscript makes, so the bench times it.
        setItems(raw => {
            produce<TurnItem[]>(
                m =>
                    void (touched = applyChatFrame(m, {
                        type: 'assistant-text',
                        text,
                    })),
            )(raw)
            return items as TurnItem[]
        })
        if (touched) for (const l of listeners) l(false, false)
    }
    return (
        <div style={{ width: '760px', height: '720px', display: 'flex' }}>
            <ChatTranscript
                items={items}
                persona="bismuth"
                awaitingReply={false}
                turnError={null}
                subscribeAppend={l => {
                    listeners.add(l)
                    return () => listeners.delete(l)
                }}
                {...noop}
            />
        </div>
    )
}

/** 400 exchanges — the long chat a streamed token has to stay cheap in. */
export const LongConversation: Story = {
    render: () => <LongStream turns={400} />,
    play: async ({ canvasElement }) => {
        await noteProseReady(canvasElement, 1)
        // Streaming into the tail keeps a following list pinned to the bottom, and the new prose
        // renders: the block-flow list and the store write chatStreamPerf.ts times still behave.
        const list = canvasElement
            .querySelector<HTMLElement>('[data-chat-bubble]')!
            .closest<HTMLElement>('[data-chat-list]')!
        list.scrollTop = list.scrollHeight
        const stream = (
            window as unknown as { __chatStream: (t: string) => void }
        ).__chatStream
        for (let i = 0; i < 20; i++) {
            stream(`streamed token ${i} `)
            await new Promise(r => requestAnimationFrame(r))
        }
        await expect(
            list.scrollHeight - list.scrollTop - list.clientHeight,
        ).toBeLessThan(40)
        await expect(
            within(canvasElement).getByText(/streamed token 19/),
        ).toBeTruthy()
    },
}

/** The same shape at 10 exchanges, the short baseline bench/chatStreamPerf.ts compares against. */
export const ShortConversation: Story = {
    render: () => <LongStream turns={10} />,
    play: LongConversation.play,
}

/** A chat of long paragraphs over the real composer, scrolled up. */
const ProseChat: Component<{ width: string; inset?: 'flush' }> = props => {
    const items = buildTranscript(proseFrames(8))
    const session = makeStubChatSession({ transcript: items })
    return (
        <div
            style={{
                width: props.width,
                height: '540px',
                display: 'flex',
                'flex-direction': 'column',
            }}
        >
            <ChatSessionBody
                variant={props.inset === 'flush' ? 'column' : 'pane'}
                session={session}
                placeholder="Message bismuth"
                persona="bismuth"
                noteNames={() => []}
                memoryNames={() => []}
                tagNames={() => []}
            />
        </div>
    )
}

/** Scroll up as a person does, then check the line: it spans the composer box, and the text is
 *  masked off before it reaches the button. */
const scrolledUp: Story['play'] = async ({ canvasElement }) => {
    await noteProseReady(canvasElement, 1)
    const list = listIn(canvasElement)
    // A wheel is what ends the mount-time restore when a person scrolls.
    await fireEvent.wheel(list)
    list.scrollTop = 560
    list.dispatchEvent(new Event('scroll'))
    const button = await within(canvasElement).findByRole('button', {
        name: 'latest',
    })
    const row = button.closest<HTMLElement>('[data-chat-latest]')!
    await expect(getComputedStyle(list).maskImage).toContain('linear-gradient')
    const rules = [...row.querySelectorAll('[data-dash-rule]')].map(r =>
        r.getBoundingClientRect(),
    )
    const box = row.getBoundingClientRect()
    await expect(rules).toHaveLength(2)
    await expect(Math.abs(rules[0].left - box.left)).toBeLessThan(1)
    await expect(Math.abs(rules[1].right - box.right)).toBeLessThan(1)
}

/** Scrolled up in a chat of long paragraphs: the text ends above a dashed line that carries
 *  `[↓ latest]`. Scroll to see lines pass under it, or press it to go down. */
export const LatestOverProse: Story = {
    render: () => <ProseChat width="760px" />,
    play: scrolledUp,
}

/** The same in a narrow pane. */
export const LatestNarrow: Story = {
    render: () => <ProseChat width="360px" />,
    play: scrolledUp,
}

/** The same in a pane wider than the reading column: the line stops at the column. */
export const LatestWide: Story = {
    render: () => <ProseChat width="1100px" />,
    play: scrolledUp,
}

/** The same in the column layout, whose transcript has no side gutter. */
export const LatestFlush: Story = {
    render: () => <ProseChat width="640px" inset="flush" />,
    play: scrolledUp,
}

/** Scroll a long chat up and press `[↓ latest]`: the list glides down to the live
 *  tail rather than jumping, and lands on it even while a reply keeps streaming in. Scroll up and
 *  press it again to watch. */
export const JumpToLatest: Story = {
    render: () => <LongStream turns={60} />,
    play: async ({ canvasElement }) => {
        await noteProseReady(canvasElement, 1)
        await frames(60) // the mount-time restore lets go
        const list = listIn(canvasElement)
        list.scrollTop = 0
        list.dispatchEvent(new Event('scroll'))
        const pill = await within(canvasElement).findByText('latest')
        const stream = (
            window as unknown as { __chatStream: (t: string) => void }
        ).__chatStream
        const start = list.scrollTop
        await userEvent.click(pill)
        const seen: number[] = []
        for (let i = 0; i < 40; i++) {
            if (i % 3 === 0) stream(`glide token ${i} `)
            await frames(1)
            seen.push(list.scrollTop)
        }
        const end = list.scrollHeight - list.clientHeight
        // Several frames sat strictly between where it started and the bottom: a glide, not a jump.
        const between = seen.filter(t => t > start + 1 && t < end - 1)
        await expect(between.length).toBeGreaterThan(3)
        await expect(end - list.scrollTop).toBeLessThan(2)
        await waitFor(() =>
            expect(within(canvasElement).queryByText('latest')).toBeNull(),
        )
    },
}

/** The same press under prefers-reduced-motion: the list is at the bottom on the next frame. */
export const JumpToLatestReducedMotion: Story = {
    render: () => <LongStream turns={60} />,
    play: async ({ canvasElement }) => {
        await noteProseReady(canvasElement, 1)
        await frames(60)
        const list = listIn(canvasElement)
        list.scrollTop = 0
        list.dispatchEvent(new Event('scroll'))
        const pill = await within(canvasElement).findByText('latest')
        const real = window.matchMedia.bind(window)
        window.matchMedia = (q: string) =>
            q.includes('prefers-reduced-motion')
                ? ({ ...real(q), matches: true } as MediaQueryList)
                : real(q)
        try {
            await userEvent.click(pill)
            await frames(1)
            await expect(
                list.scrollHeight - list.scrollTop - list.clientHeight,
            ).toBeLessThan(2)
        } finally {
            window.matchMedia = real
        }
    },
}

/** A long chat shown and hidden by a toggle, as a tab switch unmounts the transcript and mounts a
 *  fresh one on return. `chatId` is what keys the remembered spot. */
const LeaveAndReturn: Component<{ chatId: string }> = props => {
    const items = buildTranscript(longFrames(120))
    const [shown, setShown] = createSignal(true)
    ;(window as unknown as { __chatShown?: (v: boolean) => void }).__chatShown =
        setShown
    return (
        <div style={{ width: '760px', height: '720px', display: 'flex' }}>
            <Show when={shown()}>
                <ChatTranscript
                    chatId={props.chatId}
                    items={items}
                    persona="bismuth"
                    awaitingReply={false}
                    turnError={null}
                    {...noop}
                />
            </Show>
        </div>
    )
}

const frames = (n: number) =>
    new Promise<void>(async r => {
        for (let i = 0; i < n; i++)
            await new Promise(f => requestAnimationFrame(f))
        r()
    })

const listIn = (root: HTMLElement) =>
    root.querySelector<HTMLElement>('[data-chat-list]')!

/** Leave a chat scrolled up in it and come back: the same message is at the top of the list,
 *  at the same offset, after every message near it has swapped in its note view. */
export const ScrollKeptOnReturn: Story = {
    render: () => <LeaveAndReturn chatId="story-scroll-kept" />,
    play: async ({ canvasElement }) => {
        const show = (window as unknown as { __chatShown: (v: boolean) => void })
            .__chatShown
        await noteProseReady(canvasElement, 1)
        await frames(60) // the mount-time restore lets go
        let list = listIn(canvasElement)
        // counted from the end: earlier messages are drawn as the reader nears them
        const fromEnd = (l: HTMLElement) =>
            l.children[l.children.length - 40] as HTMLElement
        const target = fromEnd(list)
        list.scrollTop = target.offsetTop - list.offsetTop + 20
        list.dispatchEvent(new Event('scroll'))
        await frames(60) // the rows around it mount their note views
        // read the spot as it stands after the views mounted, the way a person left it
        const before = target.offsetTop - list.offsetTop - list.scrollTop
        list.dispatchEvent(new Event('scroll'))
        show(false)
        await frames(2)
        show(true)
        await waitFor(
            () => {
                list = listIn(canvasElement)
                const row = fromEnd(list)
                const after = row.offsetTop - list.offsetTop - list.scrollTop
                expect(Math.abs(after - before)).toBeLessThanOrEqual(2)
            },
            { timeout: 4000 },
        )
        await frames(60) // still there once every view near it has settled
        const row = fromEnd(list)
        await expect(
            Math.abs(row.offsetTop - list.offsetTop - list.scrollTop - before),
        ).toBeLessThanOrEqual(2)
    },
}

/** A chat of 120 exchanges draws its end at once, and earlier messages as you scroll up to them: the
 *  message you are reading stays where it is as they come in, and the first one can be reached. */
export const EarlierOnScroll: Story = {
    render: () => {
        // one array, as a chat holds it: a call in the JSX would rebuild it on every read
        const items = buildTranscript(longFrames(120))
        return (
            <div style={{ width: '760px', height: '720px', display: 'flex' }}>
                <ChatTranscript
                    items={items}
                    persona="bismuth"
                    awaitingReply={false}
                    turnError={null}
                    {...noop}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const total = buildTranscript(longFrames(120)).length
        await noteProseReady(canvasElement, 1)
        await frames(60)
        const list = listIn(canvasElement)
        await expect(list.children.length).toBeLessThan(total / 4)
        await expect(
            list.scrollHeight - list.scrollTop - list.clientHeight,
        ).toBeLessThan(2)
        const first = list.children[0] as HTMLElement
        const drawn = list.children.length
        // a wheel ends the mount-time restore, as a person's own scroll does
        list.dispatchEvent(new WheelEvent('wheel'))
        list.scrollTop = 100
        const at = first.getBoundingClientRect().top
        list.dispatchEvent(new Event('scroll'))
        await expect(list.children.length).toBeGreaterThan(drawn)
        await expect(
            Math.abs(first.getBoundingClientRect().top - at),
        ).toBeLessThanOrEqual(1)
        for (let i = 0; i < 100 && list.children.length < total; i++) {
            list.scrollTop = 0
            await frames(1)
        }
        await expect(list.children.length).toBe(total)
    },
}

/** Leave a long chat on its last message and come back: it is on its last message, not short of
 *  it, once the messages at the end have swapped in their note views. */
export const BottomKeptOnReturn: Story = {
    render: () => <LeaveAndReturn chatId="story-bottom-kept" />,
    play: async ({ canvasElement }) => {
        const show = (window as unknown as { __chatShown: (v: boolean) => void })
            .__chatShown
        await noteProseReady(canvasElement, 1)
        show(false)
        await frames(2)
        show(true)
        await frames(90)
        const list = listIn(canvasElement)
        await expect(
            list.scrollHeight - list.scrollTop - list.clientHeight,
        ).toBeLessThan(2)
    },
}

/** A pane whose chat gives way to a split while the transcript is still restoring its scroll — what
 *  closing a chat tab does when the tab that becomes active is split. The transcript's chat id reads
 *  through the pane, as in the app (PaneLeaf → PaneContent → ChatView), and a split has no content,
 *  so a teardown that reads it throws mid-update: the chat stays on screen and the pane never
 *  switches. Click `[ show split ]` within a second of the story loading to try it by hand. */
export const UnmountWhileRestoring: Story = {
    render: () => {
        type Node = { kind: 'leaf'; content: string } | { kind: 'split' }
        const [node, setNode] = createSignal<Node>({
            kind: 'leaf',
            content: '::chat:story-unmount',
        })
        const content = () => (node() as { content: string }).content
        return (
            <div style={{ width: '760px', height: '520px', display: 'flex', 'flex-direction': 'column' }}>
                <TextButton onClick={() => setNode({ kind: 'split' })}>show split</TextButton>
                <Show
                    when={node().kind === 'leaf'}
                    fallback={<Text data-testid="split-pane">the split tab is showing</Text>}
                >
                    <div data-testid="chat-pane" style={{ flex: '1', display: 'flex', 'min-height': '0' }}>
                        <ChatTranscript
                            items={CONVERSATION_ITEMS}
                            persona="bismuth"
                            awaitingReply={false}
                            turnError={null}
                            chatId={content().slice('::chat:'.length)}
                            {...noop}
                        />
                    </div>
                </Show>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await userEvent.click(canvas.getByRole('button', { name: 'show split' }))
        await expect(await canvas.findByTestId('split-pane')).toBeTruthy()
        await expect(canvas.queryByTestId('chat-pane')).toBeNull()
    },
}

type ResumeHooks = {
    __chatResume: () => void
    __chatReply: (item: TurnItem) => void
    __chatShown: (shown: boolean) => void
}
const hooks = () => window as unknown as ResumeHooks

/** A past chat opening: the transcript is empty until its history arrives, all at once. */
const ResumedChat: Component<{
    items: TurnItem[]
    chatId?: string
}> = props => {
    const [shown, setShown] = createSignal(true)
    const [items, setItems] = createSignal<readonly TurnItem[]>([])
    let appended: (force: boolean, history: boolean) => void = () => {}
    const w = window as unknown as ResumeHooks
    w.__chatResume = () => {
        setItems(props.items)
        appended(true, true)
    }
    w.__chatReply = item => {
        setItems(all => [...all, item])
        appended(false, false)
    }
    w.__chatShown = setShown
    return (
        <div style={{ width: '760px', height: '720px', display: 'flex' }}>
            <Show when={shown()}>
                <ChatTranscript
                    items={items()}
                    chatId={props.chatId}
                    persona="bismuth"
                    awaitingReply={false}
                    turnError={null}
                    subscribeAppend={l => {
                        appended = l
                        return () => {}
                    }}
                    {...noop}
                />
            </Show>
        </div>
    )
}
const resumeChat = async (root: HTMLElement) => {
    await waitFor(() => expect(listIn(root)).toBeTruthy())
    await frames(60) // the empty transcript's own hold lets go
    hooks().__chatResume()
    return listIn(root)
}
const fromTheEnd = (list: HTMLElement) =>
    list.scrollHeight - list.scrollTop - list.clientHeight

/** Prose whose note view is another height than its plain text: headings, lists and tables. */
const writeUp = (parts: number) =>
    Array.from(
        { length: parts },
        (_, i) =>
            `## Part ${i}\n\nThe watcher sees two events for a rename and pairs them, so a note that moves keeps its links and its history.\n\n- the old path\n- the new path\n\n| a | b |\n|---|---|\n| ${i} | two |\n`,
    ).join('\n')
const LONG_REPLY = buildTranscript([
    { type: 'user-message', text: 'Write it all up.' },
    { type: 'assistant-text', text: writeUp(24) },
])
const MANY_REPLIES = buildTranscript(
    Array.from({ length: 60 }, (_, i): ChatFrame[] => [
        { type: 'user-message', text: `Question ${i}` },
        { type: 'assistant-text', text: writeUp((i % 3) + 1) },
        { type: 'done' },
    ]).flat(),
)
const tall = (px: number) => {
    const more = document.createElement('div')
    more.style.height = `${px}px`
    return more
}
/** Make the reply taller by hand, with no new text. */
const growReply = (list: HTMLElement, by = 300) =>
    list.children[1].append(tall(by))

/** A past chat that is one long reply opens at the end of that reply, and stays there while its note
 *  view draws, and when something in it grows later. */
export const OpensAtEndLongReply: Story = {
    render: () => <ResumedChat items={LONG_REPLY} />,
    play: async ({ canvasElement }) => {
        const list = await resumeChat(canvasElement)
        await noteProseReady(canvasElement, 1)
        await frames(90)
        await expect(list.scrollHeight).toBeGreaterThan(list.clientHeight * 3)
        await expect(fromTheEnd(list)).toBeLessThan(2)
        // diagrams and pictures drawn late, close enough together to outrun a scroll event
        for (let i = 0; i < 12; i++) {
            growReply(list, 150)
            await new Promise(r => setTimeout(r, 5))
        }
        await frames(6)
        await expect(fromTheEnd(list)).toBeLessThan(2)
        await expect(within(canvasElement).queryByText('latest')).toBeNull()
        // and a reply that arrives whole
        hooks().__chatReply(LONG_REPLY[1])
        await frames(60)
        await expect(fromTheEnd(list)).toBeLessThan(2)
    },
}

/** Leave a past chat a moment after opening it: it still comes back at its end. */
export const LeaveWhileOpening: Story = {
    render: () => (
        <ResumedChat items={MANY_REPLIES} chatId="story-leave-opening" />
    ),
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(listIn(canvasElement)).toBeTruthy())
        await frames(4) // the history lands while the empty transcript's own hold runs
        hooks().__chatResume()
        await frames(10)
        hooks().__chatShown(false)
        await frames(2)
        hooks().__chatShown(true)
        await frames(90)
        await expect(fromTheEnd(listIn(canvasElement))).toBeLessThan(2)
    },
}

/** A past chat of many messages opens at its last one. */
export const OpensAtEndManyRows: Story = {
    render: () => <ResumedChat items={MANY_REPLIES} />,
    play: async ({ canvasElement }) => {
        const list = await resumeChat(canvasElement)
        await noteProseReady(canvasElement, 1)
        await frames(90)
        await expect(fromTheEnd(list)).toBeLessThan(2)
    },
}

/** Scroll up as a wheel does: the event, then the move. */
const wheelUp = (list: HTMLElement, by: number) => {
    list.dispatchEvent(new WheelEvent('wheel'))
    list.scrollTop -= by
}
/** The list stays where it is, off the end, when something below grows and when a reply arrives. */
const expectLeftAlone = async (root: HTMLElement, list: HTMLElement) => {
    await within(root).findByText('latest')
    const at = list.scrollTop
    list.children[list.children.length - 1].append(tall(300))
    hooks().__chatReply(LONG_REPLY[1])
    await frames(30)
    await expect(Math.abs(list.scrollTop - at)).toBeLessThanOrEqual(1)
}

/** Someone who scrolls up while a past chat is still drawing is left where they went. */
export const ScrollUpWhileOpening: Story = {
    render: () => <ResumedChat items={LONG_REPLY} />,
    play: async ({ canvasElement }) => {
        const list = await resumeChat(canvasElement)
        await frames(4)
        growReply(list, 900)
        await frames(2)
        wheelUp(list, 600)
        await frames(90)
        await expect(fromTheEnd(list)).toBeGreaterThan(300)
        await expectLeftAlone(canvasElement, list)
    },
}

/** Someone at the end opens something tall and reads up in it: the next reply leaves them there. */
export const ReadingAboveEnd: Story = {
    render: () => <ResumedChat items={LONG_REPLY} />,
    play: async ({ canvasElement }) => {
        const list = await resumeChat(canvasElement)
        await frames(90)
        list.dispatchEvent(new PointerEvent('pointerdown'))
        growReply(list, 1500)
        await frames(3)
        list.dispatchEvent(new WheelEvent('wheel'))
        list.scrollTop += 300
        await frames(3)
        wheelUp(list, 100)
        await frames(3)
        await expectLeftAlone(canvasElement, list)
    },
}

/** A wheel up during the `latest` glide stops it there, however far the chat grew meanwhile. */
export const WheelStopsGlide: Story = {
    render: () => <ResumedChat items={MANY_REPLIES} />,
    play: async ({ canvasElement }) => {
        const list = await resumeChat(canvasElement)
        await frames(90)
        wheelUp(list, 900)
        await frames(3)
        const pill = await within(canvasElement).findByText('latest')
        list.children[list.children.length - 1].append(tall(3000))
        await userEvent.click(pill)
        await waitFor(() => expect(fromTheEnd(list)).toBeLessThan(1500))
        wheelUp(list, 200)
        await frames(3)
        await expectLeftAlone(canvasElement, list)
    },
}
