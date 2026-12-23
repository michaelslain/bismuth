import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import WaitingCount from './WaitingCount'

const meta = { title: 'Shell/WaitingCount', component: WaitingCount } satisfies Meta<typeof WaitingCount>
export default meta
type Story = StoryObj<typeof meta>

/** Beside the inbox button in a toolbar. */
export const Default: Story = { args: { count: 2 } }

/** In the status bar. */
export const Labelled: Story = { args: { count: 2, label: 'inbox' } }

/** Nothing waits. */
export const Zero: Story = { args: { count: 0, label: 'inbox' } }
