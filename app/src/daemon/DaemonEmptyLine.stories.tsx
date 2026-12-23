// app/src/daemon/DaemonEmptyLine.stories.tsx
// The one line a daemon list shows with no rows, over a real row so their left edges compare.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, within } from 'storybook/test'
import DaemonEmptyLine from './DaemonEmptyLine'
import DaemonMoreLine from './DaemonMoreLine'

const meta = {
    title: 'Daemon/DaemonEmptyLine',
    component: DaemonEmptyLine,
} satisfies Meta<typeof DaemonEmptyLine>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {
    args: { children: 'nothing needs you' },
    render: args => (
        <div style={{ width: '360px' }}>
            <DaemonEmptyLine {...args} />
            <DaemonMoreLine label="show 2 disabled" />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await expect(within(canvasElement).getByText('nothing needs you')).toBeVisible()
    },
}
