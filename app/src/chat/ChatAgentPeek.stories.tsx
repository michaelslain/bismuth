// Visual spec for <ChatAgentPeek> — the subagents as faces peeking over the chat composer. Each
// story hosts it above the real ChatComposerBar, with a scrap of transcript so a bubble is seen over
// text. Hover a face to open its bubble; the `*Open` stories focus one so it shows without a pointer.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, within } from 'storybook/test'
import { For } from 'solid-js'
import ChatAgentPeek from './ChatAgentPeek'
import ChatComposerBar from './ChatComposerBar'
import { makeStubChatSession } from './_stubChatSession'
import type { ChatSubagent } from '../../../core/src/chatSubagentTypes'
import Text from '../ui/Text'

const meta = {
    title: 'Chat/ChatAgentPeek',
    component: ChatAgentPeek,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof ChatAgentPeek>

export default meta
type Story = StoryObj<typeof meta>

const agent = (
    id: string,
    agentType: string,
    description: string,
    status: ChatSubagent['status'],
): ChatSubagent => ({ id, agentType, description, status })

const MIXED: ChatSubagent[] = [
    agent('1', 'Explore', 'map the chat transcript pipeline and where subagent frames land', 'running'),
    agent('2', 'general-purpose', 'find every caller of deliver', 'done'),
    agent('3', 'Plan', 'draft the migration', 'failed'),
]

const noNames = () => []

/** A full transcript: rows run right down to the faces, so an open bubble is seen over text. */
const TRANSCRIPT = [
    "I'll split this up: one agent maps the transcript pipeline, one finds the callers of deliver,",
    'and one drafts the migration.',
    'Agent Explore map the chat transcript pipeline and where subagent frames land',
    'Agent general-purpose find every caller of deliver',
    'Agent Plan draft the migration',
    'Agent Explore survey the composer bar and its stories',
    'Agent general-purpose list the tokens the chat column reads',
    'Agent Explore find where the peek row sits above the composer',
    'Agent general-purpose check which panes host a chat transcript',
    'Agent Plan order the migration steps by risk',
]

/** The bottom of a chat column: transcript text, the faces, the real composer box. */
function Host(props: { agents: ChatSubagent[] }) {
    const session = makeStubChatSession({ subagents: props.agents })
    return (
        <div
            style={{
                display: 'flex',
                'flex-direction': 'column',
                'justify-content': 'flex-end',
                gap: 'var(--sp-3)',
                width: '560px',
                height: '360px',
                overflow: 'hidden',
                'box-sizing': 'border-box',
                padding: 'var(--sp-4)',
                background: 'var(--bg)',
                color: 'var(--fg)',
            }}
        >
            <For each={TRANSCRIPT}>
                {line => (
                    <Text size="body" tone="muted">
                        {line}
                    </Text>
                )}
            </For>
            <div>
                <ChatAgentPeek agents={props.agents} />
                <ChatComposerBar
                    session={session}
                    placeholder="Message Claude"
                    noteNames={noNames}
                    memoryNames={noNames}
                    tagNames={noNames}
                />
            </div>
        </div>
    )
}

const focusFace = async (canvasElement: HTMLElement, index: number) => {
    const faces = within(canvasElement).getAllByRole('listitem')
    faces[index]!.focus()
    await expect(within(canvasElement).getByRole('tooltip')).toBeTruthy()
}

/** Running, done and failed faces at rest: no bubble until one is hovered or focused. */
export const Mixed: Story = {
    args: { agents: MIXED },
    render: args => <Host agents={args.agents} />,
    play: async ({ canvasElement }) => {
        await expect(within(canvasElement).queryByRole('tooltip')).toBeNull()
    },
}

/** A running agent's bubble: dim header, the task, a blinking caret, a hairline frame. */
export const RunningOpen: Story = {
    args: { agents: MIXED },
    render: args => <Host agents={args.agents} />,
    play: async ({ canvasElement }) => focusFace(canvasElement, 0),
}

/** A failed agent's bubble: frame and lines in --danger. */
export const FailedOpen: Story = {
    args: { agents: MIXED },
    render: args => <Host agents={args.agents} />,
    play: async ({ canvasElement }) => focusFace(canvasElement, 2),
}

/** A crowd: eight agents on the box's edge at the composer's width. */
export const Crowd: Story = {
    args: {
        agents: Array.from({ length: 8 }, (_, i) =>
            agent(String(i), 'Explore', `survey part ${i + 1} of the vault`, i === 5 ? 'failed' : 'running'),
        ),
    },
    render: args => <Host agents={args.agents} />,
    play: async ({ canvasElement }) => {
        const row = within(canvasElement).getByRole('list', { name: 'subagents' })
        const faces = within(row).getAllByRole('listitem')
        await expect(faces.length).toBe(8)
        // Every face stays inside the row: none spills past the box's right edge.
        const right = row.getBoundingClientRect().right
        for (const f of faces)
            await expect(f.getBoundingClientRect().right).toBeLessThanOrEqual(right)
    },
}

/** No agents: renders nothing, so the composer sits where it always does. */
export const Empty: Story = {
    args: { agents: [] },
    render: args => <Host agents={args.agents} />,
    play: async ({ canvasElement }) => {
        await expect(within(canvasElement).queryByRole('list', { name: 'subagents' })).toBeNull()
    },
}
