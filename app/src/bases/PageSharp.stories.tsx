// Visual spec for <PageSharp>: the sharp layer over a page picture. A page box far larger than the
// pane it scrolls in is drawn one window at a time, so only the part in view is rasterised, at the
// display density; the box here is 2400 x 3200 css px in a 600 x 400 scroller.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, waitFor } from 'storybook/test'
import { PDF_PAGE_PAPER } from '../../../core/src/theme/tokens'
import type { RegionRequest } from './bookFaces'
import PageSharp from './PageSharp'

const meta = {
    title: 'Bases/PageSharp',
    component: PageSharp,
} satisfies Meta<typeof PageSharp>

export default meta
type Story = StoryObj<typeof meta>

/** The window asked for, drawn as 1-device-pixel alternating black and white rows: a raster at
 *  less than the display density blurs them to grey, so softness shows. */
const ruled = async (req: RegionRequest): Promise<HTMLCanvasElement> => {
    const c = document.createElement('canvas')
    c.width = req.w
    c.height = req.h
    const g = c.getContext('2d')!
    g.fillStyle = '#fff'
    g.fillRect(0, 0, c.width, c.height)
    g.fillStyle = '#000'
    for (let y = 0; y < c.height; y += 2) g.fillRect(0, y, c.width, 1)
    return c
}

/** A big page, scrolled a little: one window, no larger than the scroller's view plus a margin. */
export const Windowed: Story = {
    args: { pageKey: 'page-1', align: 'center', render: ruled },
    render: args => (
        <div data-page-scroll style={{ width: '600px', height: '400px', overflow: 'auto' }}>
            <div style={{ position: 'relative', width: '2400px', height: '3200px', background: PDF_PAGE_PAPER }}>
                <PageSharp {...args} />
            </div>
        </div>
    ),
    play: async ({ canvasElement }) => {
        const scroller = canvasElement.querySelector<HTMLElement>('[data-page-scroll]')!
        const layer = () => canvasElement.querySelector<HTMLElement>('[data-page-sharp]')!
        await waitFor(() => expect(layer().getAttribute('data-sharp')).toMatch(/^\d+x\d+$/))
        const canvas = layer().querySelector<HTMLCanvasElement>('canvas')!
        // the window is drawn at the display density, not below it
        await expect(canvas.width / canvas.getBoundingClientRect().width).toBeGreaterThanOrEqual(
            (window.devicePixelRatio || 1) * 0.97,
        )
        const [w, h] = layer().getAttribute('data-sharp')!.split('x').map(Number)
        // a window around the view, not the 2400 x 3200 page
        await expect(w).toBeLessThan(2400 * (window.devicePixelRatio || 1))
        await expect(h).toBeLessThan(3200 * (window.devicePixelRatio || 1))
        scroller.scrollTop = 2400
        await waitFor(() => expect(layer().querySelector<HTMLElement>('canvas')!.style.top).not.toBe('0%'))
    },
}
