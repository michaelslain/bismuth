// Visual spec for <SuggestFixes>: the bar's `suggest fixes`. Idle it is one button; pressed it reads
// `stop  20/45` and fills as each turn lands; it shows nothing when every row has a fix.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import SuggestFixes from './SuggestFixes'
import Text from '../ui/Text'
import { setTransport } from '../api'
import { fakeTransport } from '../ui/_fakeTransport'
import { sampleLinkRow, seedAgents } from '../ui/_fakeLinks'

const meta = {
    title: 'Bases/SuggestFixes',
    component: SuggestFixes,
    parameters: { layout: 'centered' },
} satisfies Meta<typeof SuggestFixes>

export default meta
type Story = StoryObj<typeof meta>

const frame = { 'font-family': 'var(--ui-font-stack)', 'font-size': 'var(--fs-ui)' }
const noFix = (n: number) => Array.from({ length: n }, (_, i) => sampleLinkRow(i))

/** Rows with no fix: the button is offered. */
export const Idle: Story = {
    args: { rows: noFix(45) },
    render: args => {
        seedAgents(true)
        return (
            <div style={frame}>
                <SuggestFixes {...args} />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        await waitFor(() =>
            expect(within(canvasElement).getByRole('button', { name: /suggest fixes/ })).toBeInTheDocument(),
        )
    },
}

/** Pressed: the first turn lands (20 of 45) and the second waits, so the bar holds `stop  20/45`. */
export const Running: Story = {
    args: { rows: noFix(45) },
    render: args => {
        const inner = fakeTransport({})
        let turns = 0
        seedAgents(true)
        setTransport({
            ...inner,
            postJson: ((path: string, body: unknown) => {
                if (path !== '/links/suggest') return inner.postJson(path, body)
                turns++
                return turns === 1
                    ? Promise.resolve({ suggested: 20, failed: 0 })
                    : new Promise(() => {})
            }) as typeof inner.postJson,
        })
        return (
            <div style={frame}>
                <SuggestFixes {...args} />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await userEvent.click(c.getByRole('button', { name: /suggest fixes/ }))
        await waitFor(() => expect(c.getByText('20/45')).toBeInTheDocument())
        expect(c.getByRole('button', { name: /stop/ })).toBeInTheDocument()
    },
}

/** Every row has a fix: nothing shows. */
export const EveryRowHasAFix: Story = {
    args: {
        rows: [0, 1, 2].map(i =>
            sampleLinkRow(i, { fix: { kind: 'unlink' }, sentence: 'turn into plain text' }),
        ),
    },
    render: args => (
        <div style={frame}>
            <Text as="span" size="ui" tone="faint">
                every row has a fix, so the bar shows nothing:{' '}
            </Text>
            <SuggestFixes {...args} />
        </div>
    ),
    play: async ({ canvasElement }) => {
        expect(within(canvasElement).queryByRole('button')).toBeNull()
    },
}

/** No ai agent can run (the mobile backend, or none installed): rows need fixes, and the bar still
 *  shows nothing, since pressing it would only fail. */
export const NoAiAvailable: Story = {
    args: { rows: noFix(45) },
    render: args => {
        seedAgents(false)
        return (
            <div style={frame}>
                <Text as="span" size="ui" tone="faint">
                    no ai agent, so the bar shows nothing:{' '}
                </Text>
                <SuggestFixes {...args} />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        await new Promise(r => setTimeout(r, 100))
        expect(within(canvasElement).queryByRole('button')).toBeNull()
    },
}
