// Visual spec for <LinkFixCell>: the `fix` cell of a broken-and-lonely-notes row. The sentence in
// --fg with `[ accept ] [ refuse ]`, `no fix yet` / `leave as it is` in --fg-muted with
// `[ ignore ]`, and an ignored row with `[ restore ]`. The buttons sit at the cell's right edge, so
// one story stacks all four to show they share a column.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import { createSignal } from 'solid-js'
import { setTransport } from '../api'
import { fakeTransport } from '../ui/_fakeTransport'
import LinkFixCell from './LinkFixCell'
import { sampleLinkRow } from '../ui/_fakeLinks'

const meta = {
    title: 'Bases/LinkFixCell',
    component: LinkFixCell,
    parameters: { layout: 'centered' },
} satisfies Meta<typeof LinkFixCell>

export default meta
type Story = StoryObj<typeof meta>

const frame = { width: '420px', 'font-family': 'var(--ui-font-stack)', 'font-size': 'var(--fs-ui)' }

const withFix = sampleLinkRow(1, { fix: { kind: 'retarget', to: 'Kant.md' }, sentence: 'link to Kant' })
const noFix = sampleLinkRow(2)
const leave = sampleLinkRow(3, { fix: { kind: 'leave' }, sentence: 'leave as it is' })
const ignored = sampleLinkRow(4, { ignored: true })

/** A fix on the row: the sentence, then accept and refuse, visible without hovering. */
export const WithFix: Story = {
    args: { row: withFix },
    render: args => (
        <div style={frame}>
            <LinkFixCell {...args} />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        expect(c.getByText('link to Kant')).toBeInTheDocument()
        expect(c.getByRole('button', { name: /accept/ })).toBeEnabled()
        expect(c.getByRole('button', { name: /refuse/ })).toBeEnabled()
    },
}

/** No fix yet: the words are muted and the one button is ignore. */
export const NoFixYet: Story = {
    args: { row: noFix },
    render: args => (
        <div style={frame}>
            <LinkFixCell {...args} />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        expect(c.getByText('no fix yet')).toBeInTheDocument()
        expect(c.queryByRole('button', { name: /accept/ })).toBeNull()
        expect(c.getByRole('button', { name: /ignore/ })).toBeInTheDocument()
    },
}

/** A `leave` fix has nothing to accept, so it reads like no fix, with its own words. */
export const Leave: Story = {
    args: { row: leave },
    render: args => (
        <div style={frame}>
            <LinkFixCell {...args} />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        expect(c.getByText('leave as it is')).toBeInTheDocument()
        expect(c.getByRole('button', { name: /ignore/ })).toBeInTheDocument()
    },
}

/** An ignored row (shown when the base's filter is taken off) offers restore. */
export const Ignored: Story = {
    args: { row: ignored },
    render: args => (
        <div style={frame}>
            <LinkFixCell {...args} />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        expect(c.getByText('ignored')).toBeInTheDocument()
        expect(c.getByRole('button', { name: /restore/ })).toBeInTheDocument()
    },
}

/** The four states stacked: their buttons end at the same x whatever the sentence length. */
export const Column: Story = {
    args: { row: withFix },
    render: () => (
        <div style={{ ...frame, display: 'flex', 'flex-direction': 'column', gap: 'var(--sp-6)' }}>
            <LinkFixCell row={withFix} />
            <LinkFixCell row={noFix} />
            <LinkFixCell row={leave} />
            <LinkFixCell row={ignored} />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const rights = [...canvasElement.querySelectorAll('button')]
            .map(b => Math.round(b.getBoundingClientRect().right))
        // The last button of every cell is its right edge.
        const lasts = [...canvasElement.querySelectorAll('[class*="buttons"]')].map(g =>
            Math.round(g.lastElementChild!.getBoundingClientRect().right),
        )
        expect(rights.length).toBe(5)
        expect(new Set(lasts).size).toBe(1)
    },
}

/** The same four on a card: each is two lines of text high, its buttons under the sentence's first
 *  letter. */
export const OnCards: Story = {
    args: { row: withFix },
    render: () => (
        <div style={{ ...frame, display: 'flex', 'flex-direction': 'column', gap: 'var(--sp-6)' }}>
            <LinkFixCell card row={withFix} />
            <LinkFixCell card row={noFix} />
            <LinkFixCell card row={leave} />
            <LinkFixCell card row={ignored} />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const groups = [...canvasElement.querySelectorAll('[class*="buttons"]')]
        expect(groups.length).toBe(4)
        for (const g of groups) {
            const s = g.previousElementSibling!.getBoundingClientRect()
            const b = g.firstElementChild!.getBoundingClientRect()
            expect(Math.abs(b.left - s.left)).toBeLessThan(1)
            // One line of text below the sentence's own.
            expect(Math.abs((b.top + b.bottom) / 2 - (s.top + s.bottom) / 2 - s.height)).toBeLessThan(1)
        }
    },
}

/** A press that succeeds leaves the buttons disabled until the row changes or leaves, so a second
 *  press sends no second accept. Here the row never leaves (no refetch in this story): one request
 *  after two presses. Then the row's `linkFix` changes (as an undo bringing it back does) and the
 *  buttons work again. */
export const BusyAfterSuccess: Story = {
    args: { row: withFix },
    render: () => {
        const inner = fakeTransport({})
        let accepts = 0
        ;(window as unknown as { __accepts: () => number }).__accepts = () => accepts
        setTransport({
            ...inner,
            postJson: ((path: string, body: unknown) => {
                if (path === '/links/accept') {
                    accepts++
                    return Promise.resolve({ undo: {} })
                }
                return inner.postJson(path, body)
            }) as typeof inner.postJson,
        })
        const [row, setRow] = createSignal(withFix)
        ;(window as unknown as { __next: () => void }).__next = () => setRow(sampleLinkRow(1, { fix: { kind: 'unlink' }, sentence: 'turn into plain text' }))
        return (
            <div style={frame}>
                <LinkFixCell row={row()} />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        const accepts = () => (window as unknown as { __accepts: () => number }).__accepts()
        await userEvent.click(c.getByRole('button', { name: /accept/ }))
        await waitFor(() => expect(accepts()).toBe(1))
        await waitFor(() => expect(c.getByRole('button', { name: /accept/ })).toBeDisabled())
        expect(c.getByRole('button', { name: /refuse/ })).toBeDisabled()
        await userEvent.click(c.getByRole('button', { name: /accept/ }))
        expect(accepts()).toBe(1)
        ;(window as unknown as { __next: () => void }).__next()
        await waitFor(() => expect(c.getByRole('button', { name: /accept/ })).toBeEnabled())
    },
}
