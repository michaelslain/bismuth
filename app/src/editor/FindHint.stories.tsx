// Visual spec for <FindHint>: the key that finds a setting, in the corner of `.settings`.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import FindHint from './FindHint'

const meta = {
    title: 'Editor/FindHint',
    component: FindHint,
    args: { combo: 'Mod+F', onOpen: () => {} },
    decorators: [
        Story => (
            <div style={{ position: 'relative', height: '60px' }}>
                <Story />
            </div>
        ),
    ],
} satisfies Meta<typeof FindHint>

export default meta
type Story = StoryObj<typeof meta>

export const Mac: Story = { args: { mac: true } }
export const Windows: Story = { args: { mac: false } }
