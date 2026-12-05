// Visual spec for <ChatSkillEmanate> — the "sent" cue: one accent wave from a message's slash command
// across the chat page, and a swell on the command itself while it runs.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import { createSignal, Show } from 'solid-js'
import ChatSkillEmanate from './ChatSkillEmanate'
import ChatTextBubble from './ChatTextBubble'
import TextButton from '../ui/TextButton'
import { noteProseReady } from '../ui/_noteProseReady'

const meta = {
    title: 'Chat/ChatSkillEmanate',
    component: ChatSkillEmanate,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof ChatSkillEmanate>

export default meta
type Story = StoryObj<typeof meta>

/** The wave leaves the command `/bust` drawn in a message and spreads across the whole page (the
 *  bordered box stands in for the chat's pane). `play again` sends a fresh wave. */
export const Wave: Story = {
    args: { from: undefined as unknown as HTMLElement },
    render: () => {
        let surface!: HTMLDivElement
        const [from, setFrom] = createSignal<HTMLElement>()
        const play = () => {
            setFrom(undefined)
            const el = surface.querySelector<HTMLElement>('[data-skill]')
            if (el) queueMicrotask(() => setFrom(el))
        }
        return (
            <div
                ref={surface}
                data-chat-surface
                style={{
                    position: 'relative',
                    width: '640px',
                    height: '420px',
                    border: '1px solid var(--border)',
                    padding: '24px',
                    display: 'flex',
                    'flex-direction': 'column',
                    gap: '16px',
                    'align-items': 'flex-start',
                }}
            >
                <TextButton onClick={play}>play again</TextButton>
                <ChatTextBubble
                    role="user"
                    text="/bust fix the kanban card spacing"
                    skills={['bust']}
                    skillFace="ui"
                />
                <Show when={from()} keyed>
                    {el => (
                        <ChatSkillEmanate
                            from={el}
                            onDone={() => setFrom(undefined)}
                        />
                    )}
                </Show>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        await noteProseReady(canvasElement)
        await userEvent.click(
            within(canvasElement).getByRole('button', { name: /play again/ }),
        )
        await waitFor(() =>
            expect(
                canvasElement.querySelector('[data-skill-wave]'),
            ).not.toBeNull(),
        )
        await expect(
            canvasElement.querySelector('[data-skill][data-skill-kick]'),
        ).not.toBeNull()
    },
}
