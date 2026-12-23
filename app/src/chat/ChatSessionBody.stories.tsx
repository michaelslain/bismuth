// Visual spec for <ChatSessionBody> — the body ChatView (variant "pane") and QuickAsk (variant
// "column") share. Each story hosts it in the same kind of flex column its real host provides,
// over a stub session (chat/_stubChatSession.ts).
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, within } from 'storybook/test'
import ChatSessionBody from './ChatSessionBody'
import { makeStubChatSession } from './_stubChatSession'
import { CONVERSATION_ITEMS, QUEUED_ITEMS } from './_transcriptFixtures'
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

/** The subagent crystals stand on the composer box, their row edge to edge with it. */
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
        await expect(
            c.getByLabelText(/find every caller of deliver/),
        ).toBeTruthy()
        const strip = c.getByRole('list', { name: 'subagents' })
        const box = c.getByTestId('pane-composer').lastElementChild as HTMLElement
        await expect(
            Math.abs(
                strip.getBoundingClientRect().left -
                    box.getBoundingClientRect().left,
            ),
        ).toBeLessThan(1)
    },
}

/** A send leaves the crystals alone: both running agents stay beside the queued message. */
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
        await expect(
            c.getByLabelText(/find every caller of deliver/),
        ).toBeTruthy()
        await expect(c.getByLabelText(/map the chat transcript/)).toBeTruthy()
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

/** Crystals track the agents running now. Four agents from two replies are running; send a message in
 *  the composer and they all stay. `[ finish oldest ]` ends the longest-running agent and only its
 *  crystal leaves; `[ dispatch agent ]` starts another. Each button feeds the backend's own frame. */
export const PaneCrystalsTrackRunningAgents: Story = {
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
        const crystals = () =>
            within(c.getByRole('list', { name: 'subagents' })).getAllByRole('listitem')
        await expect(crystals().length).toBe(4)
        c.getByRole('button', { name: /finish oldest/ }).click()
        await expect(crystals().length).toBe(3)
        await expect(c.queryByLabelText(/map the chat transcript/)).toBeNull()
        await expect(c.getByLabelText(/find every caller of deliver/)).toBeTruthy()
        c.getByRole('button', { name: /dispatch agent/ }).click()
        await expect(crystals().length).toBe(4)
        await expect(c.getByLabelText(/list the tokens the chat column reads/)).toBeTruthy()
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
