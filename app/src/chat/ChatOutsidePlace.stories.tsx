import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, within } from 'storybook/test'
import ChatOutsidePlace from './ChatOutsidePlace'

const meta = {
    title: 'Chat/ChatOutsidePlace',
    component: ChatOutsidePlace,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof ChatOutsidePlace>

export default meta
type Story = StoryObj<typeof meta>

/** The link is to the file itself. */
export const File: Story = {
    args: { place: { landing: '~/.zshrc', link: 'notes/shell.md', canAlways: true } },
}

/** The link is to a folder the file is in. */
export const Folder: Story = {
    args: {
        place: { landing: '~/Documents/Archive/2026/trip.md', link: 'Archive', folder: '~/Documents/Archive', canAlways: true },
    },
}

/** The command names the place itself, through no link. */
export const Named: Story = {
    args: { place: { landing: '~/Downloads/trip.pdf', folder: '~/Downloads', canAlways: true } },
    play: async ({ canvasElement }) => {
        await expect(within(canvasElement).getByText('named in the command, in the folder ~/Downloads')).toBeInTheDocument()
    },
}

/** A long path in a narrow pane shows whole, on more lines. */
export const LongPath: Story = {
    render: () => (
        <div style={{ width: '260px' }}>
            <ChatOutsidePlace
                place={{
                    landing: '~/Library/Mobile Documents/com~apple~CloudDocs/Notes kept elsewhere/2026/december/a-very-long-note-name-without-spaces.md',
                    link: 'Archive',
                    folder: '~/Library/Mobile Documents/com~apple~CloudDocs/Notes kept elsewhere',
                    canAlways: true,
                }}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const path = within(canvasElement).getByText(/a-very-long-note-name/)
        await expect(path.scrollWidth).toBeLessThanOrEqual(path.clientWidth)
    },
}
