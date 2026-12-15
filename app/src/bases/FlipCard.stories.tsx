// Visual spec for <FlipCard>, the flashcard: a typed box with no fill that reveals the answer under a
// `---`, with the per-card actions in a row above it. The interactive story holds real state (a signal)
// and asserts the reveal in play(); the static ones pin each resting state.
import { createSignal } from 'solid-js'
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import FlipCard from './FlipCard'
import IconButton from '../ui/IconButton'
import RemoveRowButton from '../ui/RemoveRowButton'
import IconBar from '../ui/IconBar'

const meta = {
    title: 'Bases/FlipCard',
    component: FlipCard,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof FlipCard>

export default meta
type Story = StoryObj<typeof meta>

/** The card at the deck's reading width, with room for the typed box's overhanging glyphs. */
function Stage(props: { children: unknown }) {
    return (
        <div style={{ width: '560px', padding: '12px' }}>
            {props.children as never}
        </div>
    )
}

const PROMPT = '<p>capital of France</p>'
const ANSWER = '<p><strong>Paris</strong> — on the <em>Seine</em></p>'

const Actions = () => (
    <IconBar label="Card actions">
        <IconButton icon="Pencil" label="Edit this card" size="sm" onClick={() => {}} />
        <RemoveRowButton label="Delete this card" onClick={() => {}} />
    </IconBar>
)

/** At rest: the question alone, in full ink. */
export const Front: Story = {
    args: { revealed: false, onReveal: () => {}, promptHtml: PROMPT, answerHtml: ANSWER },
    render: args => (
        <Stage>
            <FlipCard {...args} />
        </Stage>
    ),
    play: async ({ canvasElement }) => {
        expect(canvasElement.querySelector('[data-face="front"]')).not.toBeNull()
        expect(canvasElement.querySelector('[data-face="back"]')).toBeNull()
        expect(
            canvasElement.querySelector('button[aria-pressed]')!.getAttribute('aria-pressed'),
        ).toBe('false')
    },
}

/** Revealed: the question steps back to muted ink, and the answer is the one bright thing, under
 *  a `---`. */
export const Revealed: Story = {
    args: { revealed: true, onReveal: () => {}, promptHtml: PROMPT, answerHtml: ANSWER },
    render: args => (
        <Stage>
            <FlipCard {...args} />
        </Stage>
    ),
    play: async ({ canvasElement }) => {
        const front = canvasElement.querySelector('[data-face="front"]') as HTMLElement
        const back = canvasElement.querySelector('[data-face="back"]') as HTMLElement
        expect(back).not.toBeNull()
        // The answer sits below the question, and the two inks differ: the answer is the bright one.
        expect(back.getBoundingClientRect().top).toBeGreaterThan(front.getBoundingClientRect().bottom)
        expect(getComputedStyle(front).color).not.toBe(getComputedStyle(back).color)
    },
}

/** A code fence on the answer: it scrolls sideways only, so a vertical wheel over it scrolls the
 *  deck instead of stopping at the fence (global.css's app-wide `overscroll-behavior: none`
 *  stops it at any box whose `overflow-y` computes to `auto`). */
export const CodeAnswer: Story = {
    args: {
        revealed: true,
        onReveal: () => {},
        promptHtml: '<p>pair a rename in the watcher</p>',
        answerHtml:
            '<pre><code>const pair = pending.get(inode)\nif (pair) emit({ kind: "rename", from: pair, to: path, at: Date.now(), source: "watcher" })</code></pre>',
    },
    render: args => (
        <Stage>
            <FlipCard {...args} />
        </Stage>
    ),
    play: async ({ canvasElement }) => {
        const pre = canvasElement.querySelector('[data-face="back"] pre') as HTMLElement
        await expect(pre).not.toBeNull()
        await expect(getComputedStyle(pre).overflowY).toBe('hidden')
        await expect(getComputedStyle(pre).overscrollBehaviorY).toBe('auto')
    },
}

/** With the actions: outside the reveal button, so a click on one never reveals the card. */
export const WithActions: Story = {
    args: { revealed: false, onReveal: () => {}, promptHtml: PROMPT, answerHtml: ANSWER },
    render: args => (
        <Stage>
            <FlipCard {...args} actions={<Actions />} />
        </Stage>
    ),
    play: async ({ canvasElement }) => {
        const edit = within(canvasElement).getByLabelText('Edit this card')
        expect(edit.parentElement?.closest('button')).toBeNull()
    },
}

/** Interactive: a click reveals, Enter reveals, and a click while revealed does nothing more. */
export const RevealsOnce: Story = {
    args: { revealed: false, onReveal: () => {}, promptHtml: PROMPT, answerHtml: ANSWER },
    render: args => {
        const [revealed, setRevealed] = createSignal(false)
        const [reveals, setReveals] = createSignal(0)
        return (
            <Stage>
                <FlipCard
                    {...args}
                    revealed={revealed()}
                    onReveal={() => {
                        setReveals(n => n + 1)
                        setRevealed(true)
                    }}
                />
                <span data-testid="reveals">{reveals()}</span>
            </Stage>
        )
    },
    play: async ({ canvasElement }) => {
        const card = canvasElement.querySelector('button[aria-pressed]') as HTMLElement
        card.focus()
        await userEvent.keyboard('{Enter}')
        await waitFor(() => expect(card.getAttribute('aria-pressed')).toBe('true'))
        await userEvent.click(card)
        expect(canvasElement.querySelector('[data-testid="reveals"]')!.textContent).toBe('1')
    },
}
