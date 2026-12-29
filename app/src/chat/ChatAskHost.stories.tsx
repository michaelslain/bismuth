// Visual spec for <ChatAskHost>: the pop-up opens over the app, whatever is open there, while an agent in a chat waits.
import { createSignal } from 'solid-js'
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, fn, screen, userEvent, waitFor } from 'storybook/test'
import TextButton from '../ui/TextButton'
import TextInput from '../ui/TextInput'
import ChatAskHost from './ChatAskHost'
import { SETTLE_MS, type ChatAsk } from './chatAsk'

const answer = fn()
const process = (id: string, name: string): ChatAsk => ({
    id,
    change: { action: 'on', what: 'turn on a background process', name, definition: `command: rsync\nname: ${name}\nenabled: true` },
    command: `bismuth daemon process toggle '${name}'`,
})

const meta = {
    title: 'Chat/ChatAskHost',
    component: ChatAskHost,
    args: { sessions: new Map(), nameOf: id => id },
    render: () => {
        const [first, setFirst] = createSignal<readonly ChatAsk[]>([])
        const [second, setSecond] = createSignal<readonly ChatAsk[]>([])
        const [text, setText] = createSignal('')
        const chat = (asks: typeof first, set: typeof setFirst) => {
            const closeAsk = (id: string) => void set(all => all.filter(a => a.id !== id))
            return {
                asks,
                closeAsk,
                answerPermission: (id: string, behavior: 'allow' | 'deny') => {
                    answer(id, behavior)
                    closeAsk(id)
                },
            }
        }
        const sessions = new Map([
            ['sort the camera photos', chat(first, setFirst)],
            ['weekly review', chat(second, setSecond)],
        ])
        return (
            <>
                <TextInput value={text()} onInput={setText} placeholder="a note you are writing" />
                <TextButton
                    onClick={() => {
                        setSecond([process('b', 'Feed reader')])
                        setFirst([process('a', 'Photo mirror')])
                    }}
                >
                    two agents ask
                </TextButton>
                <ChatAskHost sessions={sessions} nameOf={id => id} />
            </>
        )
    },
} satisfies Meta<typeof ChatAskHost>

export default meta
type Story = StoryObj<typeof meta>

/** Try it: press the button, then answer or close the first one. The second follows. */
export const OneAfterTheOther: Story = {
    play: async () => {
        answer.mockClear()
        screen.getByRole('button', { name: /two agents ask/ }).click()
        // a press or a key meant for what was there before answers nothing
        screen.getByRole('button', { name: /allow/ }).click()
        await expect(answer).not.toHaveBeenCalled()
        await screen.findByText('Feed reader')
        await new Promise(done => setTimeout(done, SETTLE_MS))
        await userEvent.keyboard('{Enter} ')
        await userEvent.keyboard('{Shift>}{Tab}{/Shift}words {Enter}')
        await expect(answer).not.toHaveBeenCalled()
        await new Promise(done => setTimeout(done, SETTLE_MS))
        await userEvent.click(screen.getByRole('button', { name: /allow/ }))
        await expect(answer).toHaveBeenCalledWith('b', 'allow')
        await screen.findByText('Photo mirror')
        await new Promise(done => setTimeout(done, SETTLE_MS))
        await userEvent.keyboard('{Escape}')
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
        await expect(answer).toHaveBeenCalledTimes(1)
    },
}
