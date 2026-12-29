import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, within } from 'storybook/test'
import ChatProcessChange from './ChatProcessChange'

const meta = {
    title: 'Chat/ChatProcessChange',
    component: ChatProcessChange,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof ChatProcessChange>

export default meta
type Story = StoryObj<typeof meta>

const mirror = {
    action: 'on' as const,
    what: 'turn on a background process',
    name: 'Photo mirror',
    definition: 'command: rsync\nargs: ["-a", "/Volumes/Camera/", "Photos/"]\nrestart: always\nname: Photo mirror\nenabled: true',
}

/** What it runs is there whole. */
export const Existing: Story = { args: { change: mirror } }

/** A new one holds a stand-in command and starts off. */
export const New: Story = {
    args: { change: { ...mirror, action: 'create', what: 'add a background process', definition: 'command: echo\nargs: ["replace me"]\nname: Photo mirror\nenabled: false' } },
}

/** A long command in a narrow pane wraps, and nothing of it is cut. */
export const Narrow: Story = {
    render: () => (
        <div style={{ width: '260px' }}>
            <ChatProcessChange
                change={{
                    ...mirror,
                    name: 'a-very-long-name-without-spaces-for-a-background-process',
                    definition: 'command: /usr/local/bin/some-long-program-name\nargs: ["--listen", "127.0.0.1:8800", "--root", "/Users/someone/Library/Application Support/Something"]',
                }}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        for (const text of [/a-very-long-name/, /some-long-program/]) {
            const el = within(canvasElement).getByText(text)
            await expect(el.scrollWidth).toBeLessThanOrEqual(el.clientWidth)
        }
    },
}
