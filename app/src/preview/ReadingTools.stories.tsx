// Visual spec for <ReadingTools>: the one order every reading bar has. The bar as it ships is
// App/PreviewView (`Pdf toolbar holds still`); here the run alone, in a bar.
import { createSignal, Show } from 'solid-js'
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, fireEvent, waitFor, within } from 'storybook/test'
import IconButton from '../ui/IconButton'
import PreviewFrame from './PreviewFrame'
import ReadingTools from './ReadingTools'
import ToolGroup from './ToolGroup'
import { probeBar } from '../ui/_previewBarAssertions'

const meta = {
    title: 'Preview/ReadingTools',
    component: ReadingTools,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof ReadingTools>

export default meta
type Story = StoryObj<typeof meta>

/** A bar over one file, in the pages or in the text. */
function Bar(props: { width: number; text?: boolean }) {
    const [on, setOn] = createSignal('')
    const flip = (name: string) => () => setOn(v => (v === name ? '' : name))
    const [zoom, setZoom] = createSignal(1)
    return (
        <div style={{ width: `${props.width}px` }}>
            <PreviewFrame
                icon="FileText"
                name="reading-notes.pdf"
                tools={
                    <ReadingTools
                        own={
                            <Show
                                when={props.text}
                                fallback={
                                    <ToolGroup>
                                        <IconButton icon="Pencil" label="Draw" variant="unselected" />
                                        <IconButton icon="Notebook" label="Scratch paper" variant="unselected" />
                                    </ToolGroup>
                                }
                            >
                                <ToolGroup>
                                    <IconButton icon="Search" label="find" variant="unselected" />
                                </ToolGroup>
                            </Show>
                        }
                        highlight={{ armed: () => on() === 'highlight', color: () => 'hl', ready: () => true, title: () => 'highlight', onPress: flip('highlight'), onColor: () => {} }}
                        bookmarks={{ open: () => on() === 'bookmarks', onToggle: flip('bookmarks') }}
                        dark={{ on: () => on() === 'dark', onToggle: flip('dark'), unavailable: () => (props.text ? 'not in flipped text' : undefined) }}
                        zoom={{
                            zoom,
                            atMin: () => false,
                            atMax: () => false,
                            unavailable: () => (props.text ? 'text has its own size' : undefined),
                            onZoomBy: f => setZoom(z => z * f),
                            onFit: () => setZoom(1),
                        }}
                        onOpenExternal={() => {}}
                        display={[]}
                    />
                }
            />
        </div>
    )
}

const names = (bar: HTMLElement) =>
    [...bar.querySelectorAll<HTMLElement>('[data-reading-tools] button')].filter(b => b.getClientRects().length > 0).map(b => b.getAttribute('aria-label'))
const SHARED = ['highlight', 'bookmarks', 'dark pages', 'Zoom out', 'Zoom in', 'Fit width', 'Open in default app', 'Reveal in file manager', 'display']

/** The order, evenly spaced. */
export const Order: Story = {
    render: () => <Bar width={900} />,
    play: async ({ canvasElement }) => {
        const bar = canvasElement.querySelector<HTMLElement>('[data-viewbar]')!
        await expect(names(bar)).toEqual(['Draw', 'Scratch paper', ...SHARED])
        const p = probeBar(bar)
        await expect(p.strayGaps, `ink gaps ${JSON.stringify(p.inkGaps)}`).toEqual([])
    },
}

/** The pages above, the text below: what they share is in one column, and what the text cannot use
 *  is there, disabled, with the reason. */
export const TwoModes: Story = {
    render: () => (
        <>
            <Bar width={900} />
            <Bar width={900} text />
        </>
    ),
    play: async ({ canvasElement }) => {
        const [pages, text] = [...canvasElement.querySelectorAll<HTMLElement>('[data-viewbar]')]
        for (const name of SHARED) {
            const x = (bar: HTMLElement) => within(bar).getByLabelText(name).getBoundingClientRect().left
            await expect(x(text!), name).toBeCloseTo(x(pages!), 1)
        }
        for (const name of ['dark pages', 'Zoom out', 'Zoom in', 'Fit width']) {
            const b = within(text!).getByLabelText(name)
            await expect(b).toBeDisabled()
            await expect(b.getAttribute('data-tooltip') ?? b.getAttribute('title')).toMatch(/text/)
        }
    },
}

/** 320px: what never leaves is still on the bar, in the same order. */
export const Narrow: Story = {
    render: () => <Bar width={320} />,
    play: async ({ canvasElement }) => {
        const bar = canvasElement.querySelector<HTMLElement>('[data-viewbar]')!
        await waitFor(() => expect(names(bar)).toEqual(['Draw', 'Scratch paper', 'highlight', 'bookmarks', 'Fit width', 'display']))
        await fireEvent.click(within(bar).getByLabelText('bookmarks'))
        await expect(within(bar).getByLabelText('bookmarks')).toHaveAttribute('aria-pressed', 'true')
    },
}
