// Visual spec for <ChatSkillToken> — a slash command as a sent message shows it: accent ink, no
// fill. `emanate` sends the wave across the chat page once on mount.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect } from 'storybook/test'
import { createSignal, For } from 'solid-js'
import ChatSkillToken from './ChatSkillToken'
import TextButton from '../ui/TextButton'

const meta = {
    title: 'Chat/ChatSkillToken',
    component: ChatSkillToken,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof ChatSkillToken>

export default meta
type Story = StoryObj<typeof meta>

/** At rest: short and long names. */
export const Default: Story = {
    args: { name: 'bust' },
    render: () => (
        <div style={{ display: 'flex', gap: '16px' }}>
            <ChatSkillToken name="bust" />
            <ChatSkillToken name="superpowers:brainstorming" />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const el = canvasElement.querySelector('[data-chat-skill="bust"]')!
        const probe = document.createElement('span')
        probe.style.color = 'var(--accent)'
        canvasElement.appendChild(probe)
        const accent = getComputedStyle(probe).color
        probe.remove()
        await expect(getComputedStyle(el).color).toBe(accent)
        await expect(getComputedStyle(el).backgroundColor).toBe('rgba(0, 0, 0, 0)')
    },
}

/** The sent wave: one accent ring with a light wash spreads from the token across the whole chat
 *  page (the bordered box stands in for the chat's pane) and clears. `play again` mounts a fresh
 *  token. */
export const Emanate: Story = {
    args: { name: 'bust', emanate: true },
    render: () => {
        const [n, setN] = createSignal(0)
        return (
            <div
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
                <TextButton onClick={() => setN(n() + 1)}>
                    play again
                </TextButton>
                <For each={[n()]}>
                    {() => <ChatSkillToken name="bust" emanate />}
                </For>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        await expect(
            canvasElement.querySelector('[data-skill-wave]'),
        ).not.toBeNull()
    },
}
