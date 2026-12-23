// Visual spec for <BookPageThumb> — one page's thumbnail in the book's sorter.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, waitFor, within } from 'storybook/test'
import BookPageThumb from './BookPageThumb'
import type { Face } from './bookFaces'

const meta = {
    title: 'Bases/BookPageThumb',
    component: BookPageThumb,
} satisfies Meta<typeof BookPageThumb>

export default meta
type Story = StoryObj<typeof meta>

/** A page picture: white paper with some lines of grey "text". */
const page = (): Face => {
    const c = document.createElement('canvas')
    c.width = 200
    c.height = 260
    const g = c.getContext('2d')!
    g.fillStyle = '#ffffff'
    g.fillRect(0, 0, c.width, c.height)
    g.fillStyle = '#9a958d'
    for (let y = 30; y < c.height - 20; y += 14) g.fillRect(20, y, c.width - 40 - ((y * 7) % 50), 5)
    return { kind: 'ready', source: c }
}

/** The sorter's cell height, which the thumbnail fills. */
const cell = { display: 'flex', 'align-items': 'center', 'justify-content': 'center', width: '160px', height: '180px' }

export const Page: Story = {
    render: () => (
        <div style={cell}>
            <BookPageThumb face={async () => page()} />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.querySelector('canvas')).not.toBeNull())
    },
}

/** A page added since the sorter opened has no picture yet. */
export const Pending: Story = {
    render: () => (
        <div style={cell}>
            <BookPageThumb pending />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await expect(within(canvasElement).getByText('new')).toBeVisible()
    },
}

export const Missing: Story = {
    render: () => (
        <div style={cell}>
            <BookPageThumb face={async () => ({ kind: 'missing', name: 'scan.png' }) as Face} />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(within(canvasElement).getByText('missing')).toBeVisible())
    },
}
