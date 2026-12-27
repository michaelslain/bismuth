// Visual spec for <CardCell> — one Front/Back cell of the deck editor. The row variant renders
// markdown and commits on blur; the draft variant is a plain controlled field that reports Enter.
// Both interactive stories hold real state and assert it in play().
import { createSignal } from 'solid-js'
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, userEvent, waitFor } from 'storybook/test'
import CardCell from './CardCell'

const meta = {
    title: 'Bases/CardCell',
    component: CardCell,
    parameters: { layout: 'padded' },
    decorators: [
        Story => (
            <div style={{ width: '320px' }}>
                <Story />
            </div>
        ),
    ],
} satisfies Meta<typeof CardCell>

export default meta
type Story = StoryObj<typeof meta>

const area = (root: HTMLElement) => root.querySelector('textarea') as HTMLTextAreaElement

/** Front: the rendered markdown overlay drives the height. */
export const Front: Story = {
    args: { field: 'front', value: '**Capital** of France?', placeholder: 'front…' },
    play: async ({ canvasElement }) => {
        expect(canvasElement.querySelector('[data-cell="front"]')).not.toBeNull()
        expect(canvasElement.querySelector('strong')?.textContent).toBe('Capital')
    },
}

/** Back: told apart by `data-cell`, which is also what tones its text. */
export const Back: Story = {
    args: { field: 'back', value: 'Paris', placeholder: 'back…' },
    play: async ({ canvasElement }) =>
        expect(canvasElement.querySelector('[data-cell="back"]')).not.toBeNull(),
}

/** A face holding a callout with a table: the table is the typed Bismuth table a note shows (the
 *  `+ - | =` grid on every cell), squeezed to the card's width, and its `--:` column sits right. */
export const CalloutTable: Story = {
    args: {
        field: 'back',
        value: '> [!tip] Rates\n> | currency | rate |\n> | --- | --: |\n> | euro | 1.08 |\n> | yen | 0.0067 |',
        placeholder: 'back…',
    },
    play: async ({ canvasElement }) => {
        const table = canvasElement.querySelector('.callout table') as HTMLElement
        expect(table.classList.contains('bismuth-table')).toBe(true)
        for (const cell of Array.from(table.querySelectorAll('th, td')))
            expect(cell.querySelector('[data-edges]')).not.toBeNull()
        const rate = table.querySelector('tbody td:last-child') as HTMLElement
        expect(getComputedStyle(rate).textAlign).toBe('right')
    },
}

/** Empty: the placeholder shows in the overlay. */
export const Empty: Story = {
    args: { field: 'front', value: '', placeholder: 'front…' },
    play: async ({ canvasElement }) =>
        expect(canvasElement.textContent).toContain('front…'),
}

/** Edit and blur: commits once, with the edited text — and not at all when nothing changed. */
export const CommitsOnBlur: Story = {
    args: { field: 'front', value: 'Capital of Italy', placeholder: 'front…' },
    render: args => {
        const [commits, setCommits] = createSignal<string[]>([])
        return (
            <>
                <CardCell {...args} onCommit={v => setCommits(c => [...c, v])} />
                <span data-testid="commits">{commits().join('|')}</span>
            </>
        )
    },
    play: async ({ canvasElement }) => {
        const ta = area(canvasElement)
        const out = () => canvasElement.querySelector('[data-testid="commits"]')!.textContent
        await userEvent.click(ta)
        await userEvent.tab() // blur untouched
        expect(out()).toBe('')
        await userEvent.click(ta)
        await userEvent.type(ta, '?')
        await userEvent.tab()
        expect(out()).toBe('Capital of Italy?')
    },
}

/** Draft: a controlled plain field; Enter reports (Shift+Enter does not). */
export const Draft: Story = {
    args: { field: 'front', value: '', placeholder: 'front of new card…', draft: true },
    render: args => {
        const [value, setValue] = createSignal('')
        const [enters, setEnters] = createSignal(0)
        return (
            <>
                <CardCell
                    {...args}
                    value={value()}
                    onInput={setValue}
                    onEnter={() => setEnters(n => n + 1)}
                />
                <span data-testid="enters">{enters()}</span>
            </>
        )
    },
    play: async ({ canvasElement }) => {
        const ta = area(canvasElement)
        await userEvent.click(ta)
        await userEvent.type(ta, 'hola')
        expect(ta.value).toBe('hola')
        await userEvent.keyboard('{Shift>}{Enter}{/Shift}')
        expect(canvasElement.querySelector('[data-testid="enters"]')!.textContent).toBe('0')
        await userEvent.keyboard('{Enter}')
        expect(canvasElement.querySelector('[data-testid="enters"]')!.textContent).toBe('1')
    },
}

/** A misspelled word has its red line while the cell is edited; at rest the cell shows the rendered
 *  card, without one. */
export const Spelling: Story = {
    args: { field: 'front', value: 'The **capital** of Itally', placeholder: 'front…' },
    play: async ({ canvasElement }) => {
        const ta = area(canvasElement)
        await waitFor(() => expect(ta.style.backgroundImage).toContain('spelling'), { timeout: 20000 })
        await expect(getComputedStyle(ta).backgroundImage).toBe('none')
        ta.focus()
        await expect(getComputedStyle(ta).backgroundImage).toContain('spelling')
    },
}
