// The status bar's dictation line in each state. `Shell/StatusBar` › `Dictating` shows it in the bar.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import DictationReadout from './DictationReadout'

const meta = {
    title: 'Shell/DictationReadout',
    component: DictationReadout,
    parameters: { layout: 'padded' },
    args: { phase: 'listening', level: 0.6, stopKey: 'Escape' },
} satisfies Meta<typeof DictationReadout>

export default meta
type Story = StoryObj<typeof meta>

export const Listening: Story = {}
export const Quiet: Story = { args: { level: 0 } }
/** The first time only: the words said meanwhile are kept and written when the model is there. */
export const GettingTheModel: Story = { args: { downloading: 0.43 } }
export const Opening: Story = { args: { phase: 'opening' } }
export const Finishing: Story = { args: { phase: 'finishing', level: 0 } }
/** After five seconds the same key gives up on them. */
export const FinishingSlowly: Story = { args: { phase: 'finishing', level: 0, slow: true, downloading: 0.43 } }
