// Visual spec for <ImageViewer>: one image over the app, and the two places a click opens it from, a
// note and a chat. The frame is portaled onto document.body, so the plays read `document`.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, fireEvent, userEvent, waitFor, within } from 'storybook/test'
import { Editor } from '../Editor'
import { setTransport } from '../api'
import ChatTextBubble from '../chat/ChatTextBubble'
import ChatUserTurn from '../chat/ChatUserTurn'
import { fakeTransport } from './_fakeTransport'
import { longReceipt, tideChart } from './_sampleImages'
import ImageViewer from './ImageViewer'

const meta = {
    title: 'UI/ImageViewer',
    component: ImageViewer,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof ImageViewer>

export default meta
type Story = StoryObj<typeof meta>

const noop = () => {}
const none = () => []

const panel = () => document.querySelector<HTMLElement>('[data-modal-panel]')
const shownImage = () => panel()!.querySelector('img')!

/** A wide image fills the window, whole. */
export const Wide: Story = {
    render: () => <ImageViewer src={tideChart()} name="tides.svg" onClose={noop} />,
    play: async () => {
        await waitFor(() => {
            const { width, height } = shownImage().getBoundingClientRect()
            expect(Math.abs(width / height - 1600 / 900)).toBeLessThan(0.02)
        })
        const body = panel()!.querySelector<HTMLElement>('[data-modal-body]')!
        await expect(body.scrollHeight).toBeLessThanOrEqual(body.clientHeight)
    },
}

/** An image far taller than the window keeps a readable width, and scrolls. */
export const Tall: Story = {
    render: () => <ImageViewer src={longReceipt()} name="receipt.svg" minWidth={600} onClose={noop} />,
    play: async () => {
        const body = panel()!.querySelector<HTMLElement>('[data-modal-body]')!
        await waitFor(() => expect(body.scrollHeight).toBeGreaterThan(body.clientHeight * 2))
        await expect(document.activeElement).toBe(shownImage())
    },
}

const NOTE = `# Harbour walk

Low water is just after five, so the lower path is dry until about seven.

![[charts/tides.svg|420]]

Bring boots anyway.

| day | tide |
| --- | --- |
| monday | ![[charts/tides.svg\\|120]] |
| tuesday | the same, fifty minutes later |

> [!tip] Where to stand
> The wall by the slipway. ![[charts/tides.svg|160]]
`

/** In a note: click an image in the text, in a table or in a callout. Escape, the close control or a
 *  click outside closes it, and the text stays as it was. */
export const InANote: Story = {
    render: () => {
        setTransport(fakeTransport({ files: { 'walk.md': NOTE }, assets: { 'charts/tides.svg': tideChart() } }))
        return (
            <div style={{ height: '100vh', width: 'min(760px, 100vw)', margin: '0 auto' }}>
                <Editor path="walk.md" onSaved={noop} noteNames={none} memoryNames={none} tagNames={none} />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const images = await waitFor(() => {
            const found = [...canvasElement.querySelectorAll<HTMLImageElement>('.cm-content img[src]')]
            expect(found).toHaveLength(3)
            for (const img of found) expect(img.naturalWidth).toBeGreaterThan(0)
            return found
        })
        for (const img of images) {
            const small = img.getBoundingClientRect().width
            await userEvent.click(img)
            await waitFor(() => expect(shownImage().getBoundingClientRect().width).toBeGreaterThan(small))
            await userEvent.keyboard('{Escape}')
            await waitFor(() => expect(panel()).toBeNull())
            // neither its source nor a cell editor opened
            await expect(img.isConnected).toBe(true)
        }
        // a click with a modifier key is the text's
        await fireEvent.mouseDown(images[0]!, { shiftKey: true })
        await fireEvent.click(images[0]!, { shiftKey: true })
        await expect(panel()).toBeNull()
    },
}

/** In a chat: an image you sent, and one in a reply. */
export const InAChat: Story = {
    render: () => {
        setTransport(fakeTransport({ assets: { 'charts/tides.svg': tideChart() } }))
        return (
            <div style={{ width: 'min(640px, 100vw)', margin: '0 auto', padding: '24px' }}>
                <ChatUserTurn
                    item={{ role: 'user', text: 'When is low water?', images: [tideChart()] }}
                    onBubbleContextMenu={noop}
                    onCancelQueued={noop}
                />
                <ChatTextBubble role="assistant" text={'Just after five. I saved the chart in your vault:\n\n![[charts/tides.svg|320]]'} />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const sent = canvas.getByRole('button', { name: 'Open image' })
        const reply = await waitFor(() => {
            const img = canvasElement.querySelector<HTMLImageElement>('.cm-embed-img')
            expect(img?.naturalWidth).toBeGreaterThan(0)
            return img!
        })
        for (const el of [sent, reply]) {
            await userEvent.click(el)
            await waitFor(() => expect(panel()).not.toBeNull())
            await userEvent.click(panel()!.parentElement!)
            await waitFor(() => expect(panel()).toBeNull())
        }
    },
}
