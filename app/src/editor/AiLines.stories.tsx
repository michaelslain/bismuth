// The iridescent line under what ai wrote in a note (editor/aiLines.ts), in the real editor. The marks are made the way
// core makes them: from the note before ai wrote in it and after.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import type { Component } from 'solid-js'
import { expect, fireEvent, userEvent, waitFor, within } from 'storybook/test'
import { advance } from '../../../core/src/aiLines/spans'
import { Editor } from '../Editor'
import { setTransport } from '../api'
import { fakeTransport } from '../ui/_fakeTransport'
import MenuHost from '../ui/_MenuHost'

const meta = { title: 'Editor/AiLines', parameters: { layout: 'fullscreen' } } satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

const PATH = 'Reading Group.md'
const ai = (lines: string[]) => lines.map(l => `${l}\u0000`)
/** A note, with the lines that ai wrote in {@link ai}. */
const noteOf = (lines: string[]) => {
    const after = lines.map(l => l.replace('\u0000', '')).join('\n')
    const before = lines.filter(l => !l.endsWith('\u0000')).join('\n')
    return { text: after, ledger: advance(null, before, after, { by: 'daemon', name: 'weekly tidy', at: '2026-12-29T08:00:00Z' })! }
}

const Note: Component<{ lines: string[]; height?: string }> = props => {
    const { text, ledger } = noteOf(props.lines)
    setTransport(fakeTransport({ files: { [PATH]: text }, aiLines: { [PATH]: ledger } }))
    return (
        <MenuHost>
            <div style={{ height: props.height ?? '760px' }}>
                <Editor
                    path={PATH}
                    initialText={text}
                    onSaved={() => {}}
                    noteNames={() => [{ label: 'Library Room', path: 'Library Room' }]}
                    memoryNames={() => []}
                    tagNames={() => []}
                />
            </div>
        </MenuHost>
    )
}

const marks = (root: HTMLElement) => root.querySelectorAll('.cm-ai-line').length
const line = (root: HTMLElement, words: string) => [...root.querySelectorAll<HTMLElement>('.cm-line')].find(l => l.textContent!.includes(words))!

/** A right-click at the words of `el`, where a person would make it. */
const rightClick = (el: HTMLElement) => {
    const { left, top } = el.getBoundingClientRect()
    fireEvent.contextMenu(el, { clientX: left + 60, clientY: top + 8 })
}
const parts = (root: HTMLElement) => root.querySelectorAll('[data-ai-part]').length

const MIXED = [
    'I want us to read slowly this time. Last winter we rushed and nobody remembered the second book.',
    '',
    '- Walden, the first four chapters',
    ...ai(['- The Waves is 228 pages and has no chapters, so split it by its nine interludes']),
    '- something short by Woolf, Ana picks',
    '',
    '## Before Thursday',
    '',
    ...ai([
        'Ana and Tom have not said which edition they own. The page numbers differ by up to 30 between the 1969 and the 2010 printing, so quote by **chapter** and not by page.',
        '',
        'The library opens the small room again on January 12. Booking is by email, two weeks ahead. The rules are in [[Library Room]], and the room closes at nine.',
    ]),
    '',
    'Ask Tom to bring the good lamp.',
    '',
]

/** Lines of the person's and of ai's in one note. Right-click an underlined line to clear it, or type in one to make it yours. */
export const Mixed: Story = { render: () => <Note lines={MIXED} /> }

/** Every kind of block that ai can write, between lines of the person's. */
export const Blocks: Story = {
    render: () => (
        <Note
            height="1300px"
            lines={[
                'Mine above.',
                '',
                ...ai([
                    '## A heading from ai',
                    '',
                    '- [ ] book the small room [due 2027-01-05]',
                    '1. first, the poems',
                    '',
                    '> a quote that ai found',
                    '',
                    '> [!note] Rooms',
                    '> The small room holds eight.',
                    '',
                    '| book | pages |',
                    '| --- | --- |',
                    '| Walden | 352 |',
                    '| The Waves | 228 |',
                    '',
                    '```ts',
                    "const room = 'small'",
                    '```',
                    '',
                    '```mermaid',
                    'graph LR',
                    '  A --> B',
                    '```',
                    '',
                    'Read ==this one== first, or `that`, at $x^2$ pages a day.',
                ]),
                '',
                'Mine below.',
                '',
            ]}
        />
    ),
    play: async ({ canvasElement }) => {
        // the callout, three rows of the table and the diagram
        await waitFor(() => expect(parts(canvasElement)).toBe(5))
        // the marks arrive while the formula waits for its renderer
        await waitFor(() => expect(canvasElement.querySelector('.cm-ai-line .katex')).not.toBeNull(), { timeout: 5000 })
    },
}

/** A table with one row from ai, and columns with some lines from it; the marks of the row and of one line are cleared. */
export const Inside: Story = {
    render: () => (
        <Note
            lines={[
                '| book | pages |',
                '| --- | --- |',
                '| Walden | 352 |',
                ...ai(['| The Waves | 228 |']),
                '| Orlando | 333 |',
                '',
                '<!-- columns -->',
                'Ana brings the first poem and the tea.',
                ...ai(['- the kettle is in the hall cupboard, second shelf']),
                '<!-- column -->',
                ...ai(['Tom has the key until January 12.']),
                'Ask him for it on Monday.',
                '<!-- /columns -->',
                '',
                'Mine below.',
                '',
            ]}
        />
    ),
    play: async ({ canvasElement }) => {
        const page = within(canvasElement.ownerDocument.body)
        const cell = () => page.getByText('The Waves').closest<HTMLElement>('[data-cell]')!
        await waitFor(() => expect([parts(canvasElement), marks(canvasElement)]).toEqual([1, 2]))
        rightClick(cell())
        await userEvent.click(await page.findByText('Clear ai mark'))
        await waitFor(() => expect(parts(canvasElement)).toBe(0))
        rightClick(line(canvasElement, 'the kettle'))
        await userEvent.click(await page.findByText('Clear ai mark'))
        await waitFor(() => expect(marks(canvasElement)).toBe(1))
        await expect(line(canvasElement, 'Tom has').querySelector('.cm-ai-line')).not.toBeNull()
    },
}

/** A note that ai wrote whole has one line, under its title. */
export const Whole: Story = { render: () => <Note lines={ai(MIXED.map(l => l.replace('\u0000', '')))} /> }

/** The same where the text opens with the title itself. */
export const WholeWithHeading: Story = {
    render: () => <Note lines={ai(['# Reading Group', '', 'The library opens the small room again on January 12.', '', 'Booking is by email.'])} />,
}

/** Clearing one line, then the rest of the note, from the right-click menu. */
export const Clearing: Story = {
    render: () => <Note lines={MIXED} />,
    play: async ({ canvasElement }) => {
        const page = within(canvasElement.ownerDocument.body)
        const pick = async (words: string, row: string) => {
            rightClick(line(canvasElement, words))
            await userEvent.click(await page.findByText(row))
        }
        await waitFor(() => expect(marks(canvasElement)).toBe(3))
        await pick('The Waves', 'Clear ai mark')
        await waitFor(() => expect(marks(canvasElement)).toBe(2))
        await expect(line(canvasElement, 'The Waves').querySelector('.cm-ai-line')).toBeNull()
        await pick('Ask Tom', 'Clear ai marks in note')
        await waitFor(() => expect(marks(canvasElement)).toBe(0))
    },
}
