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
    args: { places: [{ landing: '~/.zshrc', link: 'notes/shell.md' }] },
}

/** The link is to a folder the file is in. */
export const Folder: Story = {
    args: {
        places: [{ landing: '~/Documents/Archive/2026/trip.md', link: 'Archive', folder: '~/Documents/Archive' }],
    },
}

/** Three files through one link: the link is said once. */
export const Several: Story = {
    args: {
        places: ['trip.md', 'trip.md.draw', 'maps/lisbon.pdf'].map(f => ({
            landing: `~/Documents/Archive/2026/${f}`,
            link: 'Archive',
            folder: '~/Documents/Archive',
        })),
    },
    play: async ({ canvasElement }) => {
        await expect(within(canvasElement).getAllByText(/is a link in your vault/)).toHaveLength(1)
    },
}

/** The command names the place itself, through no link. */
export const Named: Story = {
    args: { places: [{ landing: '~/Downloads/trip.pdf', folder: '~/Downloads' }] },
    play: async ({ canvasElement }) => {
        await expect(within(canvasElement).getByText('named in the command, in the folder ~/Downloads')).toBeInTheDocument()
    },
}

/** A long path in a narrow pane shows whole, on more lines. */
export const LongPath: Story = {
    render: () => (
        <div style={{ width: '260px' }}>
            <ChatOutsidePlace
                places={[{
                    landing: '~/Library/Mobile Documents/com~apple~CloudDocs/Notes kept elsewhere/2026/december/a-very-long-note-name-without-spaces.md',
                    link: 'Archive',
                    folder: '~/Library/Mobile Documents/com~apple~CloudDocs/Notes kept elsewhere',
                }]}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const path = within(canvasElement).getByText(/a-very-long-note-name/)
        await expect(path.scrollWidth).toBeLessThanOrEqual(path.clientWidth)
    },
}
