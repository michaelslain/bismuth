// Visual spec for <ChatSessionBody> — the body ChatView (variant "pane") and QuickAsk (variant
// "column") share. Each story hosts it in the same kind of flex column its real host provides,
// over a stub session (chat/_stubChatSession.ts).
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, userEvent, within } from 'storybook/test'
import ChatSessionBody from './ChatSessionBody'
import { makeStubChatSession } from './_stubChatSession'
import { CONVERSATION_ITEMS, QUEUED_ITEMS, TOOL_CALL_ITEMS } from './_transcriptFixtures'
import ChatTurnColumn from './ChatTurnColumn'
import EmptyState from '../ui/EmptyState'
import TextButton from '../ui/TextButton'
import type { ChatSubagent } from '../../../core/src/chatSubagentTypes'

const meta = {
    title: 'Chat/ChatSessionBody',
    component: ChatSessionBody,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof ChatSessionBody>

export default meta
type Story = StoryObj<typeof meta>

const noNames = () => []

/** A host column like ChatView's tab host (pane) or QuickAsk's column (column). */
function Host(props: { gap?: boolean; children: unknown }) {
    return (
        <div
            style={{
                display: 'flex',
                'flex-direction': 'column',
                height: '520px',
                width: '100%',
                'max-width': '720px',
                'box-sizing': 'border-box',
                gap: props.gap ? 'var(--sp-3)' : undefined,
                background: 'var(--bg)',
                color: 'var(--fg)',
            }}
        >
            {props.children as never}
        </div>
    )
}

const greeting = () => (
    <ChatTurnColumn>
        <EmptyState>Ask anything about your vault.</EmptyState>
    </ChatTurnColumn>
)

export const PaneConversation: Story = {
    render: () => (
        <Host>
            <ChatSessionBody
                variant="pane"
                session={makeStubChatSession({ transcript: [...CONVERSATION_ITEMS] })}
                placeholder="Message Claude"
                persona="Claude"
                empty={greeting()}
                noteNames={noNames}
                memoryNames={noNames}
                tagNames={noNames}
            />
        </Host>
    ),
}

/** At a narrow pane width (both columns below their `--chat-column` cap, so neither centres) the
 *  composer's outlined box starts exactly where the transcript's turn text does — they share
 *  `--note-gutter`, not two literals that can drift 16px apart. */
export const PaneGutterAligned: Story = {
    render: () => (
        <div style={{ width: '560px' }}>
            <Host>
                <ChatSessionBody
                    variant="pane"
                    session={makeStubChatSession({ transcript: [...CONVERSATION_ITEMS] })}
                    placeholder="Message Claude"
                    persona="Claude"
                    empty={greeting()}
                    noteNames={noNames}
                    memoryNames={noNames}
                    tagNames={noNames}
                    composerTestId="pane-composer"
                />
            </Host>
        </div>
    ),
    play: async ({ canvasElement }) => {
        const wrapper = within(canvasElement).getByTestId('pane-composer')
        const box = wrapper.firstElementChild as HTMLElement
        const turn = within(canvasElement).getAllByText('you')[0]
        const boxLeft = box.getBoundingClientRect().left
        const turnLeft = turn.getBoundingClientRect().left
        await expect(Math.abs(boxLeft - turnLeft)).toBeLessThan(1)
        // ...and that left edge IS the shared gutter, not both having drifted to zero
        const probe = document.createElement('span')
        probe.style.display = 'block'
        probe.style.width = 'var(--note-gutter)'
        canvasElement.appendChild(probe)
        const gutter = probe.getBoundingClientRect().width
        probe.remove()
        await expect(boxLeft - canvasElement.getBoundingClientRect().left).toBeGreaterThanOrEqual(gutter)
        // The controls row's last icon sits under the composer's send icon.
        const centre = (b: HTMLElement) => {
            const r = b.querySelector('svg')!.getBoundingClientRect()
            return (r.left + r.right) / 2
        }
        const send = within(canvasElement).getByRole('button', { name: /send/i })
        const newChat = within(canvasElement).getByTestId('chat-new')
        await expect(Math.abs(centre(send) - centre(newChat))).toBeLessThan(1)
    },
}

export const PaneEmpty: Story = {
    render: () => (
        <Host>
            <ChatSessionBody
                variant="pane"
                session={makeStubChatSession()}
                placeholder="Message Claude"
                persona="Claude"
                empty={greeting()}
                noteNames={noNames}
                memoryNames={noNames}
                tagNames={noNames}
            />
        </Host>
    ),
}

export const PaneNoSession: Story = {
    render: () => (
        <Host>
            <ChatSessionBody
                variant="pane"
                session={undefined}
                placeholder="Message Claude"
                persona="Claude"
                empty={greeting()}
                noteNames={noNames}
                memoryNames={noNames}
                tagNames={noNames}
            />
        </Host>
    ),
}

export const PaneHistoryOpen: Story = {
    render: () => (
        <Host>
            <ChatSessionBody
                variant="pane"
                session={makeStubChatSession({ historyOpen: true })}
                placeholder="Message Claude"
                persona="Claude"
                noteNames={noNames}
                memoryNames={noNames}
                tagNames={noNames}
            />
        </Host>
    ),
}

export const ColumnConversation: Story = {
    render: () => (
        <Host gap>
            <ChatSessionBody
                variant="column"
                session={makeStubChatSession({ transcript: [...CONVERSATION_ITEMS] })}
                placeholder="Message daemon"
                persona="daemon"
                noteNames={noNames}
                memoryNames={noNames}
                tagNames={noNames}
            />
        </Host>
    ),
}

export const ColumnResting: Story = {
    render: () => (
        <Host gap>
            <ChatSessionBody
                variant="column"
                session={undefined}
                placeholder="Message daemon"
                persona="daemon"
                noteNames={noNames}
                memoryNames={noNames}
                tagNames={noNames}
            />
        </Host>
    ),
}

export const ColumnSetupBlocked: Story = {
    render: () => (
        <Host gap>
            <ChatSessionBody
                variant="column"
                session={makeStubChatSession({ setupError: 'opencode' })}
                placeholder="Message daemon"
                persona="daemon"
                noteNames={noNames}
                memoryNames={noNames}
                tagNames={noNames}
            />
        </Host>
    ),
}

const SUBAGENTS = [
    {
        id: 'a1',
        agentType: 'Explore',
        description: 'map the chat transcript pipeline',
        status: 'running' as const,
    },
    {
        id: 'a2',
        agentType: 'general-purpose',
        description: 'find every caller of deliver',
        status: 'running' as const,
    },
]

/** Unfold the running subagents over the composer. */
const openAgents = async (canvasElement: HTMLElement) => {
    const c = within(canvasElement)
    await userEvent.click(c.getByRole('button', { name: /\d+ agents?$/ }))
    return c.findByRole('list', { name: 'subagents' })
}

/** The running subagents over the composer: the crystal starts on the box's left edge. */
export const PaneWithSubagents: Story = {
    render: () => {
        const session = makeStubChatSession({
            transcript: [...CONVERSATION_ITEMS],
            subagents: SUBAGENTS,
        })
        return (
            <Host>
                <ChatSessionBody
                    variant="pane"
                    session={session}
                    placeholder="Message Claude"
                    persona="Claude"
                    empty={greeting()}
                    noteNames={noNames}
                    memoryNames={noNames}
                    tagNames={noNames}
                    composerTestId="pane-composer"
                />
            </Host>
        )
    },
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        const head = c.getByRole('button', { name: /2 agents$/ })
        const box = c.getByTestId('pane-composer').lastElementChild as HTMLElement
        await expect(
            Math.abs(
                head.getBoundingClientRect().left -
                    box.getBoundingClientRect().left,
            ),
        ).toBeLessThan(1)
    },
}

/** The transcript once it has stopped holding its opening spot (ChatTranscript's restore, which
 *  re-applies the bottom every frame for a while after mount). */
const settledTranscript = async (canvasElement: HTMLElement) => {
    await new Promise(r => setTimeout(r, 1200))
    return canvasElement.querySelector<HTMLElement>('[data-chat-list]')!
}
const gapBelow = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight
/** Unfold the agents and wait until the transcript above them has stopped shrinking. */
const unfoldAndSettle = async (canvasElement: HTMLElement, transcript: HTMLElement) => {
    const before = transcript.clientHeight
    await openAgents(canvasElement)
    await new Promise(r => setTimeout(r, 500))
    await expect(transcript.clientHeight).toBeLessThan(before)
}

/** Unfolding the list shortens the transcript, which stays on its last message. */
export const PaneSubagentsUnfolded: Story = {
    render: PaneWithSubagents.render,
    play: async ({ canvasElement }) => {
        const transcript = await settledTranscript(canvasElement)
        await unfoldAndSettle(canvasElement, transcript)
        await expect(gapBelow(transcript)).toBeLessThanOrEqual(2)
    },
}

/** Someone who opened a tool call at the tail is reading above the end: unfolding the agents leaves
 *  them where they are. */
export const PaneUnfoldKeepsReadingPlace: Story = {
    render: () => (
        <Host>
            <ChatSessionBody
                variant="pane"
                session={makeStubChatSession({
                    transcript: [...CONVERSATION_ITEMS, ...TOOL_CALL_ITEMS],
                    subagents: SUBAGENTS,
                })}
                placeholder="Message Claude"
                persona="Claude"
                empty={greeting()}
                noteNames={noNames}
                memoryNames={noNames}
                tagNames={noNames}
            />
        </Host>
    ),
    play: async ({ canvasElement }) => {
        const transcript = await settledTranscript(canvasElement)
        await expect(gapBelow(transcript)).toBeLessThanOrEqual(2)
        within(transcript).getByRole('button', { name: /Bash/ }).click()
        await new Promise(r => setTimeout(r, 500))
        await expect(gapBelow(transcript)).toBeGreaterThan(40)
        const top = transcript.scrollTop
        await unfoldAndSettle(canvasElement, transcript)
        await expect(Math.abs(transcript.scrollTop - top)).toBeLessThanOrEqual(1)
    },
}

/** Narrowing the pane rewraps the transcript, which stays on its last message. */
export const PaneNarrowedKeepsTail: Story = {
    render: PaneUnfoldKeepsReadingPlace.render,
    play: async ({ canvasElement }) => {
        const transcript = await settledTranscript(canvasElement)
        const host = transcript.parentElement!
        const before = transcript.scrollHeight
        for (const w of [560, 480, 400]) {
            host.style.width = `${w}px`
            await new Promise(r => setTimeout(r, 100))
        }
        await expect(transcript.scrollHeight).toBeGreaterThan(before)
        await expect(gapBelow(transcript)).toBeLessThanOrEqual(2)
    },
}

/** A send leaves the running agents alone: both running agents stay beside the queued message. */
export const PaneRunningRowSurvivesSend: Story = {
    render: () => {
        const session = makeStubChatSession({
            transcript: [...QUEUED_ITEMS],
            streaming: true,
            subagents: SUBAGENTS,
        })
        session.sendText('Also check the daemon logs for errors.')
        return (
            <Host>
                <ChatSessionBody
                    variant="pane"
                    session={session}
                    placeholder="Message Claude"
                    persona="Claude"
                    empty={greeting()}
                    noteNames={noNames}
                    memoryNames={noNames}
                    tagNames={noNames}
                />
            </Host>
        )
    },
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await openAgents(canvasElement)
        await expect(c.getByText(/find every caller of deliver/)).toBeTruthy()
        await expect(c.getByText(/map the chat transcript/)).toBeTruthy()
        await expect(
            c.getByText('Also check the daemon logs for errors.'),
        ).toBeTruthy()
    },
}

const JOBS = [
    ['Explore', 'map the chat transcript pipeline'],
    ['general-purpose', 'find every caller of deliver'],
    ['Plan', 'draft the migration'],
    ['Explore', 'survey the composer bar and its stories'],
    ['general-purpose', 'list the tokens the chat column reads'],
    ['Explore', 'check which panes host a chat transcript'],
] as const

/** The list tracks the agents running now. Four agents from two replies are running; send a message in
 *  the composer and they all stay. `[ finish oldest ]` ends the longest-running agent and only its
 *  row leaves; `[ dispatch agent ]` starts another. Each button feeds the backend's own frame. */
export const PaneListTracksRunningAgents: Story = {
    render: () => {
        let next = 0
        const start = (): ChatSubagent => {
            const [agentType, description] = JOBS[next % JOBS.length]!
            return { id: `a${next++}`, agentType, description, status: 'running' }
        }
        const session = makeStubChatSession({
            transcript: [...CONVERSATION_ITEMS],
            subagents: [start(), start(), start(), start()],
        })
        const finishOldest = () => {
            const oldest = session.subagents()[0]
            if (oldest) session.subagentFrame({ ...oldest, status: 'done' })
        }
        return (
            <div>
                <div style={{ display: 'flex', gap: 'var(--sp-3)', padding: 'var(--sp-3)' }}>
                    <TextButton onClick={finishOldest}>finish oldest</TextButton>
                    <TextButton onClick={() => session.subagentFrame(start())}>
                        dispatch agent
                    </TextButton>
                </div>
                <Host>
                    <ChatSessionBody
                        variant="pane"
                        session={session}
                        placeholder="Message Claude"
                        persona="Claude"
                        empty={greeting()}
                        noteNames={noNames}
                        memoryNames={noNames}
                        tagNames={noNames}
                    />
                </Host>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        const list = await openAgents(canvasElement)
        const rows = () => within(list).getAllByRole('listitem')
        await expect(rows().length).toBe(4)
        c.getByRole('button', { name: /finish oldest/ }).click()
        await expect(rows().length).toBe(3)
        await expect(c.queryByText(/map the chat transcript/)).toBeNull()
        await expect(c.getByText(/find every caller of deliver/)).toBeTruthy()
        c.getByRole('button', { name: /dispatch agent/ }).click()
        await expect(rows().length).toBe(4)
        await expect(c.getByText(/list the tokens the chat column reads/)).toBeTruthy()
    },
}

export const ColumnWithSubagents: Story = {
    render: () => (
        <Host gap>
            <ChatSessionBody
                variant="column"
                session={makeStubChatSession({
                    transcript: [...CONVERSATION_ITEMS],
                    subagents: SUBAGENTS,
                })}
                placeholder="Message daemon"
                persona="daemon"
                noteNames={noNames}
                memoryNames={noNames}
                tagNames={noNames}
            />
        </Host>
    ),
}
