import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import WaitingCount from './WaitingCount'

const meta = { title: 'Shell/WaitingCount', component: WaitingCount } satisfies Meta<typeof WaitingCount>
export default meta
type Story = StoryObj<typeof meta>

/** Beside the inbox button in a toolbar. */
export const Default: Story = { args: { count: 2 } }

/** In the status bar: the inbox. */
export const WithIcon: Story = { args: { count: 2, icon: 'Inbox' } }

/** In the status bar: what is running, in its own colour. */
export const Running: Story = { args: { count: 3, icon: 'Loader', color: 'var(--green)' } }

/** Nothing waits. */
export const Zero: Story = { args: { count: 0, icon: 'Inbox' } }
