// app/src/preview/PageReadout.stories.tsx
// Visual + behavioural spec for <PageReadout> — the PDF's `p. N / M` in the ViewBar's readouts
// slot, which edits in place to go to a page. Mounted inside a real ui/ViewBar so the readout is
// measured in the bar it ships in, not floating on a blank canvas.
import { createSignal, Show } from 'solid-js'
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, fireEvent, waitFor, within } from 'storybook/test'
import PageReadout from './PageReadout'
import ViewBar, { Crumb } from '../ui/ViewBar'

const meta = {
    title: 'Preview/PageReadout',
    component: PageReadout,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof PageReadout>

export default meta
type Story = StoryObj<typeof meta>

/** Every `onGo` the readout made, in order (module-level so play() can read it). */
let gone: number[] = []

function Harness(props: { start: number; count: number }) {
    const [current, setCurrent] = createSignal(props.start)
    return (
        <div style={{ width: '520px' }}>
            <ViewBar
                identity={<Crumb icon="FileText">handbook.pdf</Crumb>}
                readouts={
                    <PageReadout
                        current={current}
                        count={() => props.count}
                        onGo={i => {
                            gone.push(i)
                            setCurrent(i)
                        }}
                    />
                }
            />
        </div>
    )
}

/** Rest: `p. 3 / 12`, lowercase, muted, no frame — a readout, not another toggle. */
export const Rest: Story = {
    render: () => {
        gone = []
        return <Harness start={2} count={12} />
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const btn = await canvas.findByRole('button', { name: /Page 3 of 12/ })
        await expect(btn.textContent).toBe('p. 3 / 12')
        const cs = getComputedStyle(btn)
        await expect(cs.textTransform).toBe('none')
        // No rest frame: the readout is a ui/PlainButton, which resets `border: 0` outright — no
        // border to draw at all (the mode toggles are the framed controls).
        await expect(cs.borderTopWidth).toBe('0px')
        // Sits inside the 36px bar, vertically centred to within a pixel.
        const bar = canvasElement.querySelector('[data-viewbar]') as HTMLElement
        const b = bar.getBoundingClientRect()
        const r = btn.getBoundingClientRect()
        await expect(r.top).toBeGreaterThanOrEqual(b.top)
        await expect(r.bottom).toBeLessThanOrEqual(b.bottom)
        await expect(
            Math.abs(r.top + r.height / 2 - (b.top + (b.height - 1) / 2)),
        ).toBeLessThanOrEqual(1.5)
    },
}

/** Click → an input holding the current page; typing 7 + Enter goes to page index 6 and the
 *  readout comes back showing it. Escape leaves the page alone; an out-of-range number clamps. */
export const GoToPage: Story = {
    render: () => {
        gone = []
        return <Harness start={2} count={12} />
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await fireEvent.click(
            await canvas.findByRole('button', { name: /Page 3 of 12/ }),
        )
        const input = (await canvas.findByLabelText(
            'Go to page (1–12)',
        )) as HTMLInputElement
        await expect(input.value).toBe('3')
        await waitFor(() => expect(document.activeElement).toBe(input))
        input.value = '7'
        await fireEvent.keyDown(input, { key: 'Enter' })
        await waitFor(() => expect(gone).toEqual([6]))
        await expect(
            (await canvas.findByRole('button', { name: /Page 7 of 12/ }))
                .textContent,
        ).toBe('p. 7 / 12')

        // Escape: no navigation.
        await fireEvent.click(canvas.getByRole('button', { name: /Page 7/ }))
        const again = (await canvas.findByLabelText(
            'Go to page (1–12)',
        )) as HTMLInputElement
        again.value = '2'
        await fireEvent.keyDown(again, { key: 'Escape' })
        await canvas.findByRole('button', { name: /Page 7 of 12/ })
        await expect(gone).toEqual([6])

        // Out of range clamps to the last page; junk goes nowhere.
        await fireEvent.click(canvas.getByRole('button', { name: /Page 7/ }))
        const clamp = (await canvas.findByLabelText(
            'Go to page (1–12)',
        )) as HTMLInputElement
        clamp.value = '99'
        await fireEvent.keyDown(clamp, { key: 'Enter' })
        await canvas.findByRole('button', { name: /Page 12 of 12/ })
        await fireEvent.click(canvas.getByRole('button', { name: /Page 12/ }))
        const junk = (await canvas.findByLabelText(
            'Go to page (1–12)',
        )) as HTMLInputElement
        junk.value = 'abc'
        await fireEvent.keyDown(junk, { key: 'Enter' })
        await canvas.findByRole('button', { name: /Page 12 of 12/ })
        await expect(gone).toEqual([6, 11])
    },
}

/** The edit state, left open for the shot: `p. [3] / 12` in the bar. */
export const Editing: Story = {
    render: () => {
        gone = []
        return <Harness start={2} count={12} />
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const restBtn = await canvas.findByRole('button', {
            name: /Page 3 of 12/,
        })
        const wrap = canvasElement.querySelector(
            '[data-testid="page-readout"]',
        ) as HTMLElement
        const restBox = wrap.getBoundingClientRect()
        await fireEvent.click(restBtn)
        const input = await canvas.findByLabelText('Go to page (1–12)')
        // Nothing moves when editing starts: the readout keeps its width, and its `p.` and `/ 12`
        // stay where the rest text had them (it reflowed ~10px wider and ~16px left before).
        const editBox = wrap.getBoundingClientRect()
        await expect(Math.abs(editBox.width - restBox.width)).toBeLessThanOrEqual(1)
        await expect(Math.abs(editBox.left - restBox.left)).toBeLessThanOrEqual(1)
        await expect(Math.abs(editBox.right - restBox.right)).toBeLessThanOrEqual(1)
        const bar = canvasElement.querySelector('[data-viewbar]') as HTMLElement
        const b = bar.getBoundingClientRect()
        const r = input.getBoundingClientRect()
        await expect(r.top).toBeGreaterThanOrEqual(b.top)
        await expect(r.bottom).toBeLessThanOrEqual(b.bottom)
        // The field GROWS with what is typed. Page 3 opens a one-digit field; "11" is one digit
        // longer, so a field that kept its opening width would scroll its text (scrollWidth past
        // clientWidth). An explicit `width` disables `field-sizing: content`, which is how it did.
        const openWidth = input.getBoundingClientRect().width
        await fireEvent.input(
            Object.assign(input as HTMLInputElement, { value: '11' }),
        )
        await expect(
            (input as HTMLInputElement).scrollWidth,
        ).toBeLessThanOrEqual((input as HTMLInputElement).clientWidth + 1)
        await expect(input.getBoundingClientRect().width).toBeGreaterThan(openWidth + 1)
    },
}

/** A spread says both its pages at rest; the field still opens on one page number. */
export const SpreadLabel: Story = {
    render: () => (
        <div style={{ width: '520px' }}>
            <ViewBar
                identity={<Crumb icon="BookOpen">notebook</Crumb>}
                readouts={<PageReadout current={() => 1} count={() => 48} onGo={() => {}} label={() => 'pp. 2–3 / 48'} />}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await expect(c.getByText('pp. 2–3 / 48')).toBeInTheDocument()
    },
}

/** The book reader's paged text shows this readout only while a page position exists (BookView's
 *  `<Show when={pagedAt()}>{at => …}`), reading its numbers through that Show. When the position
 *  goes away with the field open, removing the field blurs it, and the blur must not read the
 *  vanished position: that read threw "Stale read from <Show>". The readout leaves cleanly, with
 *  no error and no page change. */
let setReaderAt: (v: { start: number; total: number } | null) => void = () => {}
export const ReaderLeavesWhileEditing: Story = {
    render: () => {
        gone = []
        const [at, setAt] = createSignal<{ start: number; total: number } | null>({ start: 4, total: 30 })
        setReaderAt = setAt
        return (
            <div style={{ width: '520px' }}>
                <ViewBar
                    identity={<Crumb icon="BookOpen">reader.pdf</Crumb>}
                    readouts={
                        <Show when={at()}>
                            {a => (
                                <PageReadout
                                    current={() => a().start}
                                    count={() => a().total}
                                    onGo={i => gone.push(i)}
                                />
                            )}
                        </Show>
                    }
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const errors: string[] = []
        const onError = (e: ErrorEvent) => errors.push(e.message)
        window.addEventListener('error', onError)
        try {
            await fireEvent.click(await canvas.findByRole('button', { name: /Page 5 of 30/ }))
            const input = (await canvas.findByLabelText('Go to page (1–30)')) as HTMLInputElement
            await waitFor(() => expect(document.activeElement).toBe(input))
            input.value = '9'
            setReaderAt(null)
            await waitFor(() => expect(canvasElement.querySelector('[data-testid="page-readout"]')).toBeNull())
            await new Promise(r => setTimeout(r, 50))
        } finally {
            window.removeEventListener('error', onError)
        }
        await expect(errors.join(' | ')).toBe('')
        await expect(gone).toEqual([])
    },
}
