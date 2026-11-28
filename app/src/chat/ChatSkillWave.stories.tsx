// Visual spec for <ChatSkillWave> — the wave a sent skill sends across the chat page, here from a
// point near the top-left of a page-sized box. `play again` restarts it.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect } from 'storybook/test'
import { createSignal, For } from 'solid-js'
import ChatSkillWave from './ChatSkillWave'
import TextButton from '../ui/TextButton'
import { skillWaveGeometry } from './skillWaveGeometry'

const meta = {
    title: 'Chat/ChatSkillWave',
    component: ChatSkillWave,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof ChatSkillWave>

export default meta
type Story = StoryObj<typeof meta>

const PAGE = { left: 0, top: 0, width: 640, height: 420 }
const ORIGIN = skillWaveGeometry(
    { left: 40, top: 60, width: 48, height: 18 },
    PAGE,
)

export const Default: Story = {
    args: { ...ORIGIN },
    render: () => {
        const [n, setN] = createSignal(0)
        return (
            <div>
                <TextButton onClick={() => setN(n() + 1)}>
                    play again
                </TextButton>
                <div
                    style={{
                        position: 'relative',
                        width: `${PAGE.width}px`,
                        height: `${PAGE.height}px`,
                        border: '1px solid var(--border)',
                    }}
                >
                    <For each={[n()]}>
                        {() => <ChatSkillWave {...ORIGIN} />}
                    </For>
                </div>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        await expect(
            canvasElement.querySelector('[data-skill-wave]'),
        ).not.toBeNull()
    },
}
