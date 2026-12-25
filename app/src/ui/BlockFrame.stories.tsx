import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import BlockFrame from './BlockFrame'
import AsciiMeter from './ascii/AsciiMeter'

const meta: Meta<typeof BlockFrame> = {
    title: 'UI/BlockFrame',
    component: BlockFrame,
    args: { title: 'Usage', frame: true },
    render: args => (
        <div style={{ width: '320px', padding: '24px' }}>
            <BlockFrame {...args}>
                <AsciiMeter value={0.42} width={20} label="cpu" suffix="42%" />
            </BlockFrame>
        </div>
    ),
}
export default meta
type Story = StoryObj<typeof BlockFrame>

export const Framed: Story = {}
export const TitleOnly: Story = { args: { frame: false } }
export const FrameOnly: Story = { args: { title: undefined } }
export const Bare: Story = { args: { title: undefined, frame: false } }
