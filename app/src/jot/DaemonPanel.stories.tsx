// Visual spec for <DaemonPanel>. `On A Desktop` is the one to try: the icon and Control+Option+J
// open the panel, a filed thought lands in the Inbox note beside it, and the words at the bottom set
// what the daemon is doing, which the menu bar icon and the panel's crystal both show.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { Show, createSignal } from 'solid-js'
import type { DaemonMood } from '../daemon/daemonCrystalModel'
import SegmentedToggle from '../ui/SegmentedToggle'
import DaemonPanel from './DaemonPanel'
import { JotDesktop } from './_jotDesktop'

const noop = () => {}

const meta = {
    title: 'Jot/DaemonPanel',
    component: DaemonPanel,
    args: {
        mood: 'idle',
        onFile: async () => {},
        onClose: noop,
    },
} satisfies Meta<typeof DaemonPanel>

export default meta
type Story = StoryObj<typeof meta>

export const OnADesktop: Story = {
    parameters: { layout: 'fullscreen' },
    render: () => {
        const [mood, setMood] = createSignal<DaemonMood>('alert')
        return (
            <JotDesktop
                mood={mood()}
                controls={
                    <div onPointerDown={e => e.stopPropagation()} style={{ display: 'flex', gap: '12px', 'align-items': 'center' }}>
                        the daemon is
                        <SegmentedToggle
                            options={[
                                { id: 'idle', label: 'ready' },
                                { id: 'alert', label: 'to review' },
                                { id: 'busy', label: 'working' },
                                { id: 'hurt', label: 'failed' },
                                { id: 'asleep', label: 'off' },
                            ]}
                            value={mood()}
                            onChange={setMood}
                        />
                    </div>
                }
                surface={api => (
                    // A panel of its own per state, as each opening shows the state at once.
                    <Show when={mood()} keyed>
                        {m => <DaemonPanel mood={m} onFile={api.file} onFiled={api.close} onClose={api.close} />}
                    </Show>
                )}
            />
        )
    },
}

export const PagesToReview: Story = { args: { mood: 'alert' } }

export const NothingToReview: Story = {}

export const Asleep: Story = { args: { mood: 'asleep' } }
