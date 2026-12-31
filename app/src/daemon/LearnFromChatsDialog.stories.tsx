// Visual spec for <LearnFromChatsDialog>, the one question about learning from chats. Try it: either
// button closes it and the page says what was answered; `ask again` opens it.
import { createSignal, Show } from 'solid-js'
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import LearnFromChatsDialog from './LearnFromChatsDialog'
import Text from '../ui/Text'
import TextButton from '../ui/TextButton'

const noop = () => {}

const meta = {
    title: 'Daemon/LearnFromChatsDialog',
    component: LearnFromChatsDialog,
    parameters: { layout: 'fullscreen' },
    args: { ai: 'Claude Code', onYes: noop, onNo: noop },
} satisfies Meta<typeof LearnFromChatsDialog>

export default meta
type Story = StoryObj<typeof meta>

export const Question: Story = {
    render: args => {
        const [answer, setAnswer] = createSignal<string | null>(null)
        return (
            <>
                <Show
                    when={answer()}
                    fallback={
                        <LearnFromChatsDialog
                            ai={args.ai}
                            onYes={() => setAnswer('yes')}
                            onNo={() => setAnswer('no')}
                        />
                    }
                >
                    {said => (
                        <>
                            <Text size="ui">answered: {said()}</Text>
                            <TextButton onClick={() => setAnswer(null)}>
                                ask again
                            </TextButton>
                        </>
                    )}
                </Show>
            </>
        )
    },
}
