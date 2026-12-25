// Side by side columns in a note (editor/columnsBlock.ts), on the real note editor.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal, onCleanup, Show } from 'solid-js'
import { expect, waitFor } from 'storybook/test'
import { EditorView } from '@codemirror/view'
import { setTransport } from '../api'
import { Editor } from '../Editor'
import { fakeTransport } from '../ui/_fakeTransport'
import { ContextMenu } from '../ui/ContextMenu'
import type { EditorMenuEvent } from './contextMenu'
import { scanNoteInk } from '../../../core/src/drawing/noteInk'
import { writeColumns } from '../../../core/src/noteColumns'

const PLAN =
    '## Plan\n\n- **Mon** land at 14:10, dinner in Alfama\n- **Tue** tile museum, then the ferry\n- **Wed** day trip to Sintra\n- **Thu** nothing planned, on purpose'
const PACK = '## To pack\n\n- [x] passport\n- [ ] rain jacket\n- [ ] film for the camera\n- [ ] the *Pessoa* book'
const SPEND = '## Spend\n\n| what | euro |\n| --- | --- |\n| flat | 540 |\n| train | 28 |\n| museum | 16 |'
const TRIP = `A week in Lisbon with Ana, 12 to 19 April. The flat is two streets up from the river.

${writeColumns([PLAN, PACK])}

## Eat

The sardine place by the market is only open until 15:00. Ana wants to try [[bifana]] at least twice.
`

type Args = { width: string; text: string }

const meta: Meta<Args> = {
    title: 'Editor/Columns',
    parameters: { layout: 'fullscreen' },
    render: args => {
        // The disk holds the note too, or the editor reads an empty file and shows that.
        setTransport(fakeTransport({ files: { 'Lisbon.md': args.text } }))
        // the menu App draws for a right-click in the editor
        const [menu, setMenu] = createSignal<EditorMenuEvent | null>(null)
        const open = (e: Event) => setMenu((e as CustomEvent<EditorMenuEvent>).detail)
        window.addEventListener('bismuth-context-menu', open)
        onCleanup(() => window.removeEventListener('bismuth-context-menu', open))
        // a link to a heading of this note, which App hands back to the open editor
        const follow = (e: Event) => {
            const detail = (e as CustomEvent<string | { path: string; heading?: string }>).detail
            if (typeof detail === 'object' && detail.heading)
                window.dispatchEvent(new CustomEvent('bismuth-reveal-heading', { detail }))
        }
        window.addEventListener('bismuth-open', follow)
        onCleanup(() => window.removeEventListener('bismuth-open', follow))
        return (
            <div style={{ height: '100vh', width: args.width, margin: '0 auto' }}>
                <Editor
                    path="Lisbon.md"
                    initialText={args.text}
                    onSaved={() => {}}
                    noteNames={() => [{ label: 'Lisbon', path: 'Lisbon.md' }]}
                    memoryNames={() => []}
                    tagNames={() => []}
                />
                <Show when={menu()} keyed>
                    {m => <ContextMenu x={m.x} y={m.y} items={m.items} onClose={() => setMenu(null)} />}
                </Show>
            </div>
        )
    },
    args: { width: '100%', text: TRIP },
}
export default meta
type Story = StoryObj<Args>

/** Two parts side by side, each edited where it stands. Right-click text to put it in a column, press
 *  the + a part shows under the pointer, pull a dashed line, or type /columns. */
export const SideBySide: Story = {}

/** The same note in a narrow pane: the columns stand one under the other. */
export const Narrow: Story = { args: { width: '420px' } }

/** Three columns with widths of their own, a table among them. */
export const Widths: Story = {
    args: { text: `# Lisbon\n\n${writeColumns([PLAN, PACK, SPEND], [2, 1, 1])}\n\nEnd of the page.\n` },
}

/** A block inside a column of another one. */
export const Nested: Story = {
    args: { text: `${writeColumns([PLAN, `## Rest\n\n${writeColumns(['left', 'right'])}\n\nunder them`])}\n` },
}

/** Typing in an inner column leaves the comments after it with their own numbers, which is what a
 *  reply is filed under. */
export const NestedComments: Story = {
    args: {
        text: `${writeColumns([writeColumns(['left', '==inner==%%mine%%']), 'right'])}\n\nThe ==last==%%other%%.\n`,
    },
    play: async ({ canvasElement }) => {
        const marks = () => [...canvasElement.querySelectorAll('[data-comment-glyph]')].map(e => e.textContent)
        await waitFor(() => expect(marks()).toEqual(['[1]', '[2]']))
        const left = columnViews(canvasElement).find(v => v.state.doc.toString() === 'left')!
        left.dispatch({ changes: { from: 0, insert: 'q' }, userEvent: 'input.type' })
        await waitFor(() => expect(noteView(canvasElement).state.doc.toString()).toContain('qleft'))
        expect(marks()).toEqual(['[1]', '[2]'])
    },
}

const DAYS = Array.from({ length: 12 }, (_, i) => `Day ${i + 1}: a walk, a long lunch and the late tram home.`).join('\n\n')
const MARKED = `# Lisbon

The ==flat==%%two streets up from the river%% is booked. Skip to [[Lisbon#Getting home]].

${writeColumns([
    `---\n\n## Plan\n\nDinner in ==Alfama==%%ask Ana which place%% on Monday.\n\n${DAYS}`,
    `## To pack\n\nThe ==rain jacket==%%it is April%% and film.\n\n${DAYS}\n\n## Getting home\n\nThe train leaves at nine.\n\n${DAYS}`,
])}

Ana has the ==keys==%%and the spare%%.
`

const columnViews = (canvas: HTMLElement) =>
    [...canvas.querySelectorAll<HTMLElement>('[data-note-column]')].map(el => EditorView.findFromDOM(el)!)
const noteView = (canvas: HTMLElement) =>
    EditorView.findFromDOM(canvas.querySelector<HTMLElement>('[data-note-editor]')!)!

/** Comments, a rule and a link to a heading inside columns. Click a mark or a card, follow the link,
 *  and press Cmd+Shift+I to draw on either column. */
export const Marked: Story = {
    args: { text: MARKED },
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(columnViews(canvasElement)).toHaveLength(2))
        const marks = () => [...canvasElement.querySelectorAll('[data-comment-glyph]')].map(e => e.textContent)
        await waitFor(() => expect(marks().slice(0, 3)).toEqual(['[1]', '[2]', '[3]']))
        expect(canvasElement.querySelectorAll('[data-comment-layer]')).toHaveLength(1)
        expect(columnViews(canvasElement)[0]!.dom.querySelector('.cm-frontmatter')).toBeNull()
    },
}

/** A link to a heading far down a column lands on the heading. */
export const HeadingLink: Story = {
    args: { text: MARKED },
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(columnViews(canvasElement)).toHaveLength(2))
        window.dispatchEvent(
            new CustomEvent('bismuth-reveal-heading', { detail: { path: 'Lisbon.md', heading: 'Getting home' } }),
        )
        await waitFor(
            () => {
                const scroller = noteView(canvasElement).scrollDOM.getBoundingClientRect()
                const line = [...canvasElement.querySelectorAll('[data-note-column] .cm-line')].find(l =>
                    l.textContent?.includes('Getting home'),
                )
                const top = line!.getBoundingClientRect().top - scroller.top
                expect(top).toBeGreaterThanOrEqual(0)
                expect(top).toBeLessThan(60)
            },
            { timeout: 4000 },
        )
    },
}

/** A stroke in a column is kept in that column, on the words under it; one across both belongs to
 *  the block. The second is drawn slowly, so the first is due to be written while the pen is down. */
export const Ink: Story = {
    args: { text: `Above.\n\n${writeColumns(['left one\n\nleft two', 'right one\n\nright two'])}\n\nBelow.\n` },
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(columnViews(canvasElement)).toHaveLength(2))
        const view = noteView(canvasElement)
        view.contentDOM.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'I', code: 'KeyI', metaKey: true, shiftKey: true, bubbles: true }),
        )
        await waitFor(() => expect(view.state.facet(EditorView.editable)).toBe(false))
        const canvas = [...canvasElement.querySelectorAll('canvas')].at(-1)!
        const at = (words: string) => {
            const lines = [...canvasElement.querySelectorAll('[data-note-column] .cm-line')]
            return lines.find(l => l.textContent === words)!.getBoundingClientRect()
        }
        const draw = async (x: number, y: number, to: number, slow = 0) => {
            const send = (type: string, clientX: number) =>
                canvas.dispatchEvent(
                    new PointerEvent(type, {
                        bubbles: true,
                        cancelable: true,
                        clientX,
                        clientY: y,
                        pointerId: 1,
                        pointerType: 'pen',
                        isPrimary: true,
                        pressure: 0.6,
                    }),
                )
            send('pointerdown', x)
            for (let i = 1; i < 10; i++) send('pointermove', x + ((to - x) * i) / 10)
            if (slow) await new Promise(done => setTimeout(done, slow))
            send('pointerup', to)
        }
        const right = at('right two')
        const left = at('left one')
        await draw(right.left + 4, right.top + right.height / 2, right.left + 70)
        await draw(left.left + 30, left.top + left.height / 2, right.left + 120, 800)
        await waitFor(
            () => {
                const text = view.state.doc.toString()
                const lines = text.split('\n')
                expect(scanNoteInk(text).map(b => lines[b.attachedToLine! - 1])).toEqual([
                    'right two',
                    '<!-- /columns -->',
                ])
            },
            { timeout: 4000 },
        )
    },
}
