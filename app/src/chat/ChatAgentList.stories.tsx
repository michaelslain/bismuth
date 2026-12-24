// Visual spec for <ChatAgentList>: the running subagents over the chat composer, one crystal and a
// count that unfolds into a typed list. Each story hosts it above the real ChatComposerBar, under a
// scrap of transcript.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, userEvent, within } from 'storybook/test'
import { For } from 'solid-js'
import ChatAgentList from './ChatAgentList'
import ChatComposerBar from './ChatComposerBar'
import { makeStubChatSession } from './_stubChatSession'
import type { ChatSubagent } from '../../../core/src/chatSubagentTypes'
import Text from '../ui/Text'

const meta = {
    title: 'Chat/ChatAgentList',
    component: ChatAgentList,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof ChatAgentList>

export default meta
type Story = StoryObj<typeof meta>

const agent = (
    id: string,
    agentType: string,
    description: string,
    status: ChatSubagent['status'],
): ChatSubagent => ({ id, agentType, description, status })

const RUNNING: ChatSubagent[] = [
    agent('1', 'Explore', 'map the chat transcript pipeline and where subagent frames land', 'running'),
    agent('2', 'general-purpose', 'find every caller of deliver', 'running'),
    agent('3', 'Plan', 'draft the migration', 'running'),
]

const noNames = () => []

/** A full transcript: its rows run right down to the agents' line. */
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

/** The bottom of a chat column: transcript text, the agents, the real composer box. */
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
                <ChatAgentList agents={props.agents} />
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

const unfold = async (canvasElement: HTMLElement) => {
    const c = within(canvasElement)
    await userEvent.click(c.getByRole('button', { name: /\d+ agents?$/ }))
    return c.findByRole('list', { name: 'subagents' })
}

/** At rest: the crystal and the count. The list shows on a click. */
export const Running: Story = {
    args: { agents: RUNNING },
    render: args => <Host agents={args.agents} />,
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await expect(c.getByText('3 agents')).toBeTruthy()
        await expect(c.queryByRole('list', { name: 'subagents' })).toBeNull()
    },
}

/** Unfolded: every agent's type and task, the tasks in one column. */
export const RunningOpen: Story = {
    args: { agents: RUNNING },
    render: args => <Host agents={args.agents} />,
    play: async ({ canvasElement }) => {
        const rows = within(await unfold(canvasElement)).getAllByRole('listitem')
        await expect(rows.length).toBe(3)
        const taskLeft = (r: HTMLElement) =>
            (r.lastElementChild as HTMLElement).getBoundingClientRect().left
        for (const r of rows)
            await expect(Math.abs(taskLeft(r) - taskLeft(rows[0]!))).toBeLessThan(1)
    },
}

/** One agent: the count is singular. */
export const Single: Story = {
    args: { agents: RUNNING.slice(0, 1) },
    render: args => <Host agents={args.agents} />,
    play: async ({ canvasElement }) => {
        await expect(within(canvasElement).getByText('1 agent')).toBeTruthy()
    },
}

/** A crowd, unfolded: past eight rows the list scrolls. */
export const Crowd: Story = {
    args: {
        agents: Array.from({ length: 12 }, (_, i) =>
            agent(String(i), 'Explore', `survey part ${i + 1} of the vault`, 'running'),
        ),
    },
    render: args => <Host agents={args.agents} />,
    play: async ({ canvasElement }) => {
        const list = await unfold(canvasElement)
        await expect(within(list).getAllByRole('listitem').length).toBe(12)
        await expect(list.scrollHeight).toBeGreaterThan(list.clientHeight)
    },
}

/** No agents: renders nothing, so the composer sits where it always does. */
export const Empty: Story = {
    args: { agents: [] },
    render: args => <Host agents={args.agents} />,
    play: async ({ canvasElement }) => {
        await expect(within(canvasElement).queryByRole('button', { name: /\d+ agents?$/ })).toBeNull()
    },
}
