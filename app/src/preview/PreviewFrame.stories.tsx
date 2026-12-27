// Visual spec for <PreviewFrame>: the preview tab's bar, empty of tools.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { For } from 'solid-js'
import { expect, waitFor } from 'storybook/test'
import Label from '../ui/Label'
import PreviewFrame from './PreviewFrame'
import ReadingPlace from './ReadingPlace'
import ReadingTools from './ReadingTools'

const meta = {
    title: 'Preview/PreviewFrame',
    component: PreviewFrame,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof PreviewFrame>

export default meta
type Story = StoryObj<typeof meta>

/** The place sits by the name, not at the bar's far end. */
export const NameAndPlace: Story = {
    args: { icon: 'FileText', name: 'reading-notes.pdf', place: <Label tone="muted">3/48</Label> },
    play: async ({ canvasElement }) => {
        const name = canvasElement.querySelector('[data-testid="crumb-title"]')!.getBoundingClientRect()
        const place = canvasElement.querySelector('[data-testid="vb-locus"]')!.getBoundingClientRect()
        await expect(place.left).toBeGreaterThan(name.right)
        await expect(place.left - name.right).toBeLessThan(40)
    },
}

/** A narrow pane: the name is cut, never gone. */
export const LongName: Story = {
    args: { icon: 'FileText', name: 'a-very-long-scan-name-from-the-library-2026-12-26.pdf', place: <Label tone="muted">3/48</Label> },
    render: args => (
        <div style={{ width: '240px' }}>
            <PreviewFrame {...args} />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const title = canvasElement.querySelector<HTMLElement>('[data-testid="crumb-title"]')!
        await expect(title.scrollWidth).toBeGreaterThan(title.clientWidth)
        await expect(title.clientWidth).toBeGreaterThan(40)
        const bar = canvasElement.querySelector('[data-viewbar]')!.getBoundingClientRect()
        const place = canvasElement.querySelector('[data-testid="vb-locus"] span')!.getBoundingClientRect()
        await expect(place.right).toBeLessThanOrEqual(bar.right)
    },
}

/** The page outlasts a long name: with more tools than room, the name is cut and `3/48` stays. */
export const LongNameKeepsPage: Story = {
    args: { icon: 'FileText', name: 'a-very-long-scan-name-from-the-library-with-every-page-2026-12-26.pdf' },
    render: args => (
        <For each={[700, 600, 520, 420]}>
            {width => (
                <div data-testid="pane" style={{ width: `${width}px`, 'margin-block-end': '12px' }}>
                    <PreviewFrame
                        {...args}
                        place={<ReadingPlace place="3/48" chapter="the pond in winter" />}
                        tools={
                            <ReadingTools
                                bookmarks={{ open: () => false, onToggle: () => {} }}
                                dark={{ on: () => false, onToggle: () => {} }}
                                zoom={{ zoom: () => 1, atMin: () => false, atMax: () => false, onZoomBy: () => {}, onFit: () => {} }}
                                display={[]}
                            />
                        }
                    />
                </div>
            )}
        </For>
    ),
    play: async ({ canvasElement }) => {
        for (const pane of canvasElement.querySelectorAll<HTMLElement>('[data-testid="pane"]')) {
            const width = pane.style.width
            const title = pane.querySelector<HTMLElement>('[data-testid="crumb-title"]')!
            const page = pane.querySelector<HTMLElement>('[data-bar-drop="1"]')!
            const trail = pane.querySelector('[data-testid="vb-trail"]')!
            // the bar fits itself over a frame or two
            await waitFor(() => {
                expect(page.getClientRects().length, `page shown at ${width}`).toBeGreaterThan(0)
                expect(page.getBoundingClientRect().right, `page whole at ${width}`).toBeLessThanOrEqual(trail.getBoundingClientRect().left)
                expect(title.clientWidth, `name at ${width}`).toBeGreaterThan(40)
            })
        }
    },
}

/** `quiet`: a flipped book's bar, name and place both at rest. */
export const Quiet: Story = {
    args: { icon: 'BookOpen', name: 'walden', quiet: true, place: <Label tone="muted">3/48</Label> },
    play: async ({ canvasElement }) => {
        const colour = (q: string) => getComputedStyle(canvasElement.querySelector(q)!).color
        await expect(colour('[data-testid="vb-locus"] span')).toBe(colour('[data-testid="crumb-title"]'))
    },
}
