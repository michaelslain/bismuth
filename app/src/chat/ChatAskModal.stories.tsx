// Visual spec for <ChatAskModal>: what an agent asks before it changes a background process, over the app.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, fn, screen, userEvent } from 'storybook/test'
import ChatAskModal from './ChatAskModal'

const meta = {
    title: 'Chat/ChatAskModal',
    component: ChatAskModal,
    parameters: { layout: 'fullscreen' },
    args: {
        chat: 'sort the camera photos',
        change: {
            action: 'on',
            what: 'turn on a background process',
            name: 'Photo mirror',
            definition: 'command: rsync\nargs: ["-a", "/Volumes/Camera/", "Photos/"]\nrestart: always\nname: Photo mirror\nenabled: true',
        },
        command: "bismuth daemon process toggle 'Photo mirror'",
        onAnswer: fn(),
        onClose: fn(),
    },
} satisfies Meta<typeof ChatAskModal>

export default meta
type Story = StoryObj<typeof meta>

/** Try it: allow, deny, or close it with [x] or Escape. */
export const TurnOn: Story = {}

export const Allowing: Story = {
    play: async ({ args }) => {
        await userEvent.click(await screen.findByRole('button', { name: /allow/ }))
        await expect(args.onAnswer).toHaveBeenCalledWith('allow')
    },
}

/** Without settings to show: only the name, and the command. */
export const Delete: Story = {
    args: {
        change: { action: 'delete', what: 'delete a background process', name: 'Photo mirror', definition: '' },
        command: "bismuth daemon process delete 'Photo mirror'",
    },
}

/** agents.fullAuto is on, but it was not the person who turned it on. */
export const NotTurnedOnByYou: Story = { args: { isUnconfirmed: true } }
