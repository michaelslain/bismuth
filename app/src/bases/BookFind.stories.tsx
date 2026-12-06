// app/src/bases/BookFind.stories.tsx
// Visual + behavioural spec for <BookFind> — the find row across the top of a book reader: the
// compact field `find in book`, the count (`3/12`, `No results` in the danger tone), previous /
// next match and close. The caller owns the matches; the harness records what the row asked for.
import { createSignal } from 'solid-js'
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, fireEvent, userEvent, waitFor, within } from 'storybook/test'
import BookFind from './BookFind'
import { findCountLabel } from '../editor/findCountLabel'

const meta = {
    title: 'Bases/BookFind',
    component: BookFind,
    parameters: { layout: 'centered' },
} satisfies Meta<typeof BookFind>

export default meta
type Story = StoryObj<typeof meta>

/** What the row asked for, in order (module-level so play() can read it). */
let events: string[] = []

function Harness(props: { query: string; total: number; current: number; width: number }) {
    const [query, setQuery] = createSignal(props.query)
    events = []
    return (
        <div style={{ width: `${props.width}px` }}>
            <BookFind
                query={query()}
                onQuery={q => {
                    events.push(`query:${q}`)
                    setQuery(q)
                }}
                total={props.total}
                current={props.current}
                onStep={d => events.push(`step:${d}`)}
                onClose={() => events.push('close')}
            />
        </div>
    )
}

/** `christian`, 3 of 12: Enter and `next match` step forward, `previous match` back, Escape and
 *  `close find` close, typing reports the query. */
export const Matches: Story = {
    render: () => <Harness query="christian" total={12} current={3} width={560} />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const input = await canvas.findByPlaceholderText('find in book')
        await expect(input).toHaveAttribute('aria-label', 'find in book')
        const want = findCountLabel(null, { query: 'christian', total: 12, current: 3 }, false)
        await expect(want.text).toBe('3/12')
        await expect(canvas.getByText(want.text)).toBeInTheDocument()

        await userEvent.type(input, 's')
        await expect(events).toEqual(['query:christians'])

        events.length = 0
        fireEvent.keyDown(input, { key: 'Enter' })
        await userEvent.click(canvas.getByLabelText('next match'))
        await userEvent.click(canvas.getByLabelText('previous match'))
        await expect(events).toEqual(['step:1', 'step:1', 'step:-1'])

        events.length = 0
        fireEvent.keyDown(input, { key: 'Escape' })
        await userEvent.click(canvas.getByLabelText('close find'))
        await waitFor(() => expect(events).toEqual(['close', 'close']))
    },
}

/** A query that matched nothing: `No results` in the danger ink, the steppers disabled. */
export const NoResults: Story = {
    render: () => <Harness query="zzz" total={0} current={0} width={560} />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const want = findCountLabel(null, { query: 'zzz', total: 0, current: 0 }, false)
        await expect(want.danger).toBe(true)
        const count = await canvas.findByText(want.text)
        const probe = document.createElement('span')
        probe.style.color = 'var(--danger)'
        document.body.appendChild(probe)
        const danger = getComputedStyle(probe).color
        probe.remove()
        await expect(getComputedStyle(count).color).toBe(danger)
        await expect(canvas.getByLabelText('next match')).toBeDisabled()
        await expect(canvas.getByLabelText('previous match')).toBeDisabled()
    },
}

/** No query yet: the `find in book` placeholder shows and the steppers rest disabled. */
export const Empty: Story = {
    render: () => <Harness query="" total={0} current={0} width={560} />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const input = await canvas.findByPlaceholderText('find in book')
        await expect(input).toHaveValue('')
        await expect(canvas.getByLabelText('next match')).toBeDisabled()
        await expect(canvas.getByLabelText('previous match')).toBeDisabled()
    },
}

/** A 260px pane: the field shrinks, the count and the three buttons stay whole inside the row. */
export const Narrow: Story = {
    render: () => <Harness query="christian" total={12} current={3} width={260} />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const row = canvasElement.querySelector('[data-book-find]') as HTMLElement
        const rowRect = row.getBoundingClientRect()
        await expect(rowRect.width).toBeLessThanOrEqual(260)
        const count = await canvas.findByText('3/12')
        for (const el of [
            count,
            canvas.getByLabelText('previous match'),
            canvas.getByLabelText('next match'),
            canvas.getByLabelText('close find'),
        ]) {
            const r = el.getBoundingClientRect()
            await expect(r.width).toBeGreaterThan(0)
            await expect(r.left).toBeGreaterThanOrEqual(rowRect.left - 0.5)
            await expect(r.right).toBeLessThanOrEqual(rowRect.right + 0.5)
        }
        const input = canvas.getByPlaceholderText('find in book')
        await expect(input.getBoundingClientRect().width).toBeGreaterThan(0)
    },
}
