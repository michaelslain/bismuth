// Visual spec for <DaemonPanel>. `On A Desktop` is the one to try: the icon and Control+Option+J
// open the panel, and a filed thought lands in the Inbox note beside it.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import DaemonPanel from './DaemonPanel'
import { JotDesktop } from './_jotDesktop'

const noop = () => {}

const meta = {
    title: 'Jot/DaemonPanel',
    component: DaemonPanel,
    args: {
        mood: 'idle',
        toReview: 0,
        noteName: 'Inbox',
        onFile: async () => {},
        onNewChat: noop,
        onOpenInbox: noop,
        onClose: noop,
    },
} satisfies Meta<typeof DaemonPanel>

export default meta
type Story = StoryObj<typeof meta>

export const OnADesktop: Story = {
    parameters: { layout: 'fullscreen' },
    render: () => (
        <JotDesktop
            mood="alert"
            surface={api => (
                <DaemonPanel
                    mood="alert"
                    toReview={2}
                    noteName={api.note}
                    onFile={api.file}
                    onFiled={api.close}
                    onNewChat={() => api.say('Bismuth opens a new chat')}
                    onOpenInbox={() => api.say('Bismuth opens on the inbox')}
                    onClose={api.close}
                />
            )}
        />
    ),
}

export const PagesToReview: Story = { args: { mood: 'alert', toReview: 2 } }

export const NothingToReview: Story = {}

export const Asleep: Story = { args: { mood: 'asleep' } }
