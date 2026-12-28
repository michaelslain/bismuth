// Visual spec for comments in the REAL note editor (<Editor>, the full extension stack): an inline
// comment, one attached to words, a thread with an ai reply, and `%%` inside a code block and inside
// math, which stay raw. The raw markdown under the editor is the file as last saved (re-read from
// the fake transport after every autosave), so adding, replying, editing and resolving visibly
// change the note. Wide: cards in the right margin. Narrow: a card opens as a popover.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import { EditorView } from '@codemirror/view'
import { createSignal, Show } from 'solid-js'
import { Editor } from '../Editor'
import { api, setTransport } from '../api'
import { addCommentCommand } from './comments'
import { fakeTransport } from '../ui/_fakeTransport'
import CodeBlock from '../ui/CodeBlock'
import Label from '../ui/Label'
import TextButton from '../ui/TextButton'
import MenuHost from '../ui/_MenuHost'

const meta = {
    title: 'Editor/NoteComments',
    parameters: { layout: 'fullscreen' },
} satisfies Meta

export default meta
type Story = StoryObj<typeof meta>

const PATH = 'Proof Notes.md'
const TEXT = [
    'We prove the main theorem in two steps.%%check this number%%',
    '',
    'The ==order of the lemmas==%%why this order?%% matters for the induction.',
    '',
    'Lemma 2 needs ==the bound==%%is this tight? [ai] yes, by the 2019 argument [user] ok, cite it%% from step one.',
    '',
    '```bash',
    'echo %%not a comment%%',
    '```',
    '',
    'Inline math $a %%b%% c$ stays raw too.',
    '',
].join('\n')

function CommentsStory(p: { width: string; text?: string; height?: string }) {
    const text = p.text ?? TEXT
    setTransport(fakeTransport({ files: { [PATH]: text, 'Sources.md': 'Two books and a paper.\n' } }))
    const [raw, setRaw] = createSignal(text)
    // A pane of 972px or more (the prose column, its left padding and the margin strip) shows
    // threads in the margin; a narrower one opens them as popovers. The wide story fills the
    // canvas, so it never clips: on a narrower canvas it shows the popover, as the app would.
    return (
        <MenuHost>
            <div>
                <div style={{ width: p.width, height: p.height ?? '520px' }}>
                    <Editor
                        path={PATH}
                        initialText={text}
                        onSaved={() => void api.read(PATH).then(setRaw)}
                        noteNames={() => []}
                        memoryNames={() => []}
                        tagNames={() => []}
                    />
                </div>
                <div
                    style={{ width: p.width, display: 'flex', 'flex-direction': 'column', gap: '6px' }}
                    data-raw-markdown
                >
                    <Label tone="muted">the note file, as saved</Label>
                    <CodeBlock>{raw()}</CodeBlock>
                </div>
            </div>
        </MenuHost>
    )
}

const editorView = (root: HTMLElement) =>
    EditorView.findFromDOM(root.querySelector<HTMLElement>('.cm-editor')!)!

/** Wide pane: every comment's card sits in the margin, level with its line. */
export const Wide: Story = {
    render: () => <CommentsStory width="100%" />,
    play: async ({ canvasElement }) => {
        await waitFor(() =>
            expect(canvasElement.querySelectorAll('[data-comment-glyph]').length).toBe(3),
        )
        await waitFor(() =>
            expect(canvasElement.querySelectorAll('[data-comment-slot]').length).toBe(3),
        )
        // Code and math keep their `%%` raw.
        expect(canvasElement.querySelector('.cm-editor')!.textContent).toContain(
            'echo %%not a comment%%',
        )
        expect(canvasElement.querySelectorAll('[data-comment-anchor]').length).toBe(2)
        // Reply on the first card writes into the note.
        // A folded thread opens on a click; its reply field is the last branch, Enter sends.
        const slot = canvasElement.querySelector<HTMLElement>('[data-comment-slot="1"]')!
        await userEvent.click(slot.querySelector<HTMLElement>('[data-comment-card]')!)
        const field = await within(slot).findByLabelText('write a reply')
        const fieldView = EditorView.findFromDOM(field)!
        fieldView.focus()
        fieldView.dispatch({ changes: { from: 0, insert: 'it is 42' } })
        await userEvent.keyboard('{Enter}')
        await waitFor(() =>
            expect(editorView(canvasElement).state.doc.toString()).toContain(
                '%%check this number [user] it is 42%%',
            ),
        )
        // Opening a card marks its glyph and anchor active.
        const glyph = canvasElement.querySelector<HTMLElement>('[data-comment-glyph="3"]')!
        await userEvent.click(glyph)
        await waitFor(() =>
            expect(
                canvasElement.querySelector('[data-comment-glyph="3"][data-active]'),
            ).not.toBeNull(),
        )
    },
}

/** Narrow pane: no margin cards; clicking a glyph opens its card in a popover under it. */
export const Narrow: Story = {
    render: () => <CommentsStory width="620px" />,
    play: async ({ canvasElement }) => {
        await waitFor(() =>
            expect(canvasElement.querySelectorAll('[data-comment-glyph]').length).toBe(3),
        )
        expect(canvasElement.querySelectorAll('[data-comment-slot]').length).toBe(0)
        const glyph = canvasElement.querySelectorAll<HTMLElement>('[data-comment-glyph]')[2]
        glyph.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
        await waitFor(() =>
            expect(document.querySelector('[data-comment-popover]')).toBeTruthy(),
        )
        const pop = within(document.querySelector<HTMLElement>('[data-comment-popover]')!)
        await waitFor(() =>
            expect(pop.getByText(/yes, by the 2019 argument/)).toBeTruthy(),
        )
    },
}

/** The note is left (another note opens in its place) and come back to: the thread that was open is open
 *  again with the reply that was not sent. */
export const LeaveAndComeBack: Story = {
    render: () => {
        setTransport(fakeTransport({ files: { [PATH]: TEXT, 'Other.md': 'Another note.\n' } }))
        const [here, setHere] = createSignal(true)
        const note = (path: string, text: string) => (
            <Editor
                {...{ path }}
                initialText={text}
                onSaved={() => {}}
                noteNames={() => []}
                memoryNames={() => []}
                tagNames={() => []}
            />
        )
        return (
            <div style={{ width: '100%', height: '520px' }}>
                <TextButton onClick={() => setHere(!here())}>{here() ? 'leave the note' : 'come back'}</TextButton>
                <Show when={here()} fallback={note('Other.md', 'Another note.\n')}>
                    {note(PATH, TEXT)}
                </Show>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        const slot = () => canvasElement.querySelector<HTMLElement>('[data-comment-slot="2"]')
        await waitFor(() => expect(slot()).not.toBeNull())
        await userEvent.click(slot()!.querySelector<HTMLElement>('[data-comment-card]')!)
        const field = await within(slot()!).findByLabelText('write a reply')
        const view = EditorView.findFromDOM(field)!
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'half a reply' } })
        await userEvent.click(await c.findByRole('button', { name: 'leave the note' }))
        await waitFor(() => expect(slot()).toBeNull())
        await userEvent.click(await c.findByRole('button', { name: 'come back' }))
        await waitFor(() => expect(slot()?.textContent).toContain('half a reply'))
        expect(canvasElement.querySelector('[data-comment-glyph="2"][data-active]')).not.toBeNull()
        // The whole note selected: the marks stay hidden.
        const note = editorView(canvasElement)
        note.dispatch({ selection: { anchor: 0, head: note.state.doc.length } })
        expect(note.contentDOM.textContent).not.toContain('why this order')
    },
}

/** Starts a comment on `words` and types `text` in its field, as the shortcut and the keyboard do. */
async function writeOn(view: EditorView, words: string, text: string) {
    const from = view.state.doc.toString().indexOf(words)
    view.focus()
    view.dispatch({ selection: { anchor: from, head: from + words.length } })
    addCommentCommand(view)
    const field = await within(document.body).findByLabelText('new comment')
    EditorView.findFromDOM(field)!.dispatch({ changes: { from: 0, insert: text } })
}

/** A comment is being written while others change: the one above is resolved and the whole note is
 *  replaced from outside, and it still lands on its own words. */
export const WritingWhileTheNoteChanges: Story = {
    render: () => <CommentsStory width="100%" />,
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.querySelectorAll('[data-comment-slot]').length).toBe(3))
        const view = editorView(canvasElement)
        await writeOn(view, 'induction', 'on what?')
        const slot = canvasElement.querySelector<HTMLElement>('[data-comment-slot="1"]')!
        await userEvent.click(slot.querySelector<HTMLElement>('[data-comment-card]')!)
        await userEvent.click(await within(slot).findByRole('button', { name: 'resolve' }))
        await waitFor(() => expect(view.state.doc.toString()).not.toContain('check this number'))
        const text = view.state.doc.toString()
        view.dispatch({ changes: { from: 0, to: text.length, insert: `A new first line.\n\n${text}Last.` } })
        const field = EditorView.findFromDOM(await within(canvasElement).findByLabelText('new comment'))!
        expect(field.state.doc.toString()).toBe('on what?')
        field.focus()
        await userEvent.keyboard('{Enter}')
        await waitFor(() => expect(view.state.doc.toString()).toContain('==induction==%%on what?%%'))
    },
}

/** One note in two panes: opening a comment in the second leaves the one being written in the first, and
 *  once it is sent nothing of it is left to write. */
export const TwoPanes: Story = {
    render: () => (
        <div style={{ display: 'grid', 'grid-template-columns': '1fr 1fr' }}>
            <CommentsStory width="100%" />
            <CommentsStory width="100%" />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const pane = (i: number) => canvasElement.querySelectorAll<HTMLElement>('.cm-editor:has([data-comment-layer])')[i]
        const glyph = (i: number, n: number) => pane(i)?.querySelector<HTMLElement>(`[data-comment-glyph="${n}"]`)
        await waitFor(() => expect(glyph(1, 3)).toBeTruthy())
        const view = EditorView.findFromDOM(pane(0))!
        await writeOn(view, 'induction', 'on what?')
        view.focus()
        const press = (el: HTMLElement) =>
            el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
        press(glyph(1, 2)!)
        press(glyph(0, 1)!)
        press(pane(0).querySelector<HTMLElement>('[data-comment-draft]')!)
        await waitFor(() => expect(document.activeElement?.textContent).toBe('on what?'))
        await userEvent.keyboard('{Enter}')
        await waitFor(() => expect(view.state.doc.toString()).toContain('==induction==%%on what?%%'))
        expect(canvasElement.querySelector('[data-comment-draft]')).toBeNull()
    },
}

/** Narrow pane: Escape puts an unsent new comment away with its words; its place in the note shows it is
 *  there, and a click there goes on with it. */
export const NarrowPutAway: Story = {
    render: () => <CommentsStory width="620px" text={PLAIN} />,
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.querySelector('.cm-content')).not.toBeNull())
        await writeOn(editorView(canvasElement), 'lemmas', 'which?')
        await waitFor(() => expect(document.querySelector('[data-comment-popover]')).not.toBeNull())
        await userEvent.keyboard('{Escape}')
        await waitFor(() => expect(document.querySelector('[data-comment-popover]')).toBeNull())
        await userEvent.click(canvasElement.querySelector<HTMLElement>('[data-comment-draft]')!)
        await waitFor(() =>
            expect(document.querySelector('[data-comment-popover]')?.textContent).toContain('which?'),
        )
    },
}

const PLAIN = [
    'We prove the main theorem in two steps, and the second one rests on the first.',
    '',
    'The order of the lemmas matters for the induction.',
    '',
].join('\n')

/** A note with no comments, its first one being written: the text moves left to make room for the
 *  card, and the highlight stays on the selected words. */
export const FirstComment: Story = {
    render: () => <CommentsStory width="100%" text={PLAIN} />,
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.querySelector('.cm-content')).not.toBeNull())
        const view = editorView(canvasElement)
        const from = PLAIN.indexOf('order of the lemmas')
        const to = from + 'order of the lemmas'.length
        // The highlight is drawn over the words as set in the note's own face.
        await document.fonts.ready
        const highlight = () => canvasElement.querySelector('.cm-selectionBackground')?.getBoundingClientRect()
        const offset = () => {
            const box = highlight()
            return box ? Math.abs(box.left - view.coordsAtPos(from, 1)!.left) : Infinity
        }
        view.focus()
        view.dispatch({ selection: { anchor: from, head: to } })
        await waitFor(() => expect(offset()).toBeLessThan(1))
        const before = view.coordsAtPos(from, 1)!.left
        addCommentCommand(view)
        await waitFor(() => expect(canvasElement.querySelector('[data-comment-slot="new"]')).not.toBeNull())
        await waitFor(() => expect(view.coordsAtPos(from, 1)!.left).toBeLessThan(before - 50))
        await waitFor(() => expect(offset()).toBeLessThan(1))
        // The highlight still ends where the words do.
        expect(Math.abs(highlight()!.right - view.coordsAtPos(to, -1)!.right)).toBeLessThan(1)
    },
}

/** A first comment started at the caret and cancelled: the text moves back, and the caret is with it
 *  once the note has focus again. */
export const FirstCommentCancelled: Story = {
    render: () => <CommentsStory width="100%" text={PLAIN} />,
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.querySelector('.cm-content')).not.toBeNull())
        const view = editorView(canvasElement)
        const at = PLAIN.indexOf('The order')
        const offset = () => {
            const caret = canvasElement.querySelector('.cm-cursor-primary')!.getBoundingClientRect()
            return Math.abs(caret.left - view.coordsAtPos(at, 1)!.left)
        }
        view.focus()
        view.dispatch({ selection: { anchor: at } })
        const start = view.coordsAtPos(at, 1)!.left
        addCommentCommand(view)
        await waitFor(() => expect(view.coordsAtPos(at, 1)!.left).toBeLessThan(start - 50))
        await waitFor(() => expect(view.hasFocus).toBe(false))
        await userEvent.keyboard('{Escape}')
        await waitFor(() => expect(view.coordsAtPos(at, 1)!.left).toBe(start))
        view.focus()
        await waitFor(() => expect(offset()).toBeLessThan(2))
    },
}

const TABLE = ['| step | what it needs |', '| --- | --- |', '| lemma one | the **first** bound |', '| lemma two |  |']
const EVERYWHERE = [
    '## A ==heading==%%shorter?%%',
    '',
    'With ==$x^2 + y$==%%which y?%% and ==`run()`==%%not start()?%% and %%[%%words that go on',
    '',
    'into the next paragraph%%]two paragraphs%%, then a blank line.',
    '%%on a blank line%%',
    '',
    '%%[%%',
    '$$',
    'E = mc^2',
    '$$',
    '%%]the whole formula%%',
    '',
    '%%[%%',
    '```js',
    'const bound = 2',
    '```',
    '%%]why 2?%%',
    '',
    '%%[%%',
    '',
    ...TABLE,
    '',
    '%%]the whole table%%',
    '',
    '- %%[%%one row',
    '- and the next%%]both rows%%',
    '',
    '> [!note] A callout',
    '> with ==some words==%%which ones?<br>say it twice%% in it',
    '',
    '%%[%%',
    '',
    '![[Sources]]',
    '',
    '%%]the note shown here%%',
    '',
].join('\n')

/** Comments on everything a note holds: a heading, a formula, code, two paragraphs, a blank line, a whole
 *  table, list rows, words in a callout, an embedded note. The words show as they do without one. */
export const Everywhere: Story = {
    render: () => <CommentsStory width="100%" height="1180px" text={EVERYWHERE} />,
    play: async ({ canvasElement }) => {
        const all = (query: string) => [...canvasElement.querySelectorAll<HTMLElement>(query)]
        await waitFor(() => expect(all('.cm-content [data-comment-glyph]').map(g => g.textContent)).toHaveLength(11))
        await waitFor(() => expect(all('.cm-callout-wrap [data-comment-glyph]')[0].textContent).toBe('[10]'))
        // a block drawn by a widget has the wash laid over it
        await waitFor(() => expect(all('.cm-comment-block').length).toBeGreaterThanOrEqual(3))
        expect(canvasElement.querySelector('.cm-content')!.textContent).not.toContain('%%')
        expect(all('.cm-callout-wrap .cm-comment-anchor').map(a => a.textContent)).toEqual(['some words'])
    },
}

const cellOf = (root: HTMLElement, r: number, c: number) =>
    root.querySelector<HTMLElement>(`[data-cell][data-r="${r}"][data-c="${c}"]`)!

/** Comments in table cells. Right-click a cell and pick `Add comment`, or press the shortcut in one. The
 *  play does both, with a `|` in the words, and the table keeps its cells. */
export const InATable: Story = {
    render: () => <CommentsStory width="100%" text={['The plan:', '', ...TABLE, '', 'More.', ''].join('\n')} />,
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(cellOf(canvasElement, 1, 0)).not.toBeNull())
        const text = () => editorView(canvasElement).state.doc.toString()
        const say = async (words: string) => {
            const field = await within(document.body).findByLabelText('new comment')
            EditorView.findFromDOM(field)!.dispatch({ changes: { from: 0, insert: words } })
            field.focus()
            await userEvent.keyboard('{Enter}')
        }
        const empty = cellOf(canvasElement, 2, 1)
        const { left, top } = empty.getBoundingClientRect()
        empty.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: left + 4, clientY: top + 4 }))
        await userEvent.click(await within(document.body).findByText('Add comment'))
        await say('left | right')
        await waitFor(() => expect(text()).toContain('| lemma two | %%left \\| right%% |'))

        // the cell's editor loads with the first table of the page
        await waitFor(
            () => {
                const cell = cellOf(canvasElement, 1, 0)
                if (!cell.querySelector('.cm-content'))
                    cell.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }))
                expect(cell.querySelector('.cm-content')).not.toBeNull()
            },
            { timeout: 5000 },
        )
        const cell = EditorView.findFromDOM(cellOf(canvasElement, 1, 0).querySelector<HTMLElement>('.cm-editor')!)!
        cell.dispatch({ selection: { anchor: 0, head: cell.state.doc.length } })
        addCommentCommand(cell)
        await waitFor(() => expect(cellOf(canvasElement, 1, 0).querySelector('[data-comment-draft]')?.textContent).toBe('lemma one'))
        await say('which one?')
        await waitFor(() => expect(text()).toContain('| ==lemma one==%%which one?%% | the **first** bound |'))
        await waitFor(() =>
            expect(
                [...canvasElement.querySelectorAll('.cm-table-wrap [data-comment-glyph]')].map(g => g.textContent),
            ).toEqual(['[1]', '[2]']),
        )
    },
}

/** The one comment of these that is taller than half the pane. */
const LONG = 151
const MANY = Array.from(
    { length: 300 },
    (_, i) => `Step ${i + 1} rests on ==the bound==%%is bound ${i + 1} tight?${i === LONG - 1 ? ' it is not said why it would be.'.repeat(40) : ''}${i % 3 ? '' : ' [ai] yes, by the 2019 argument'}%% from the step before it.`,
).join('\n\n')

/** A note with 300 comments. Type in it, scroll, open a card: a key takes as long as in a note without any.
 *  Only the cards near the screen are built, and a key leaves them as they are. */
export const ManyComments: Story = {
    render: () => <CommentsStory width="100%" text={MANY} />,
    play: async ({ canvasElement }) => {
        const cards = () => [...canvasElement.querySelectorAll<HTMLElement>('[data-comment-card]')]
        const numbers = () => cards().map(c => Number(c.closest<HTMLElement>('[data-comment-slot]')!.dataset.commentSlot))
        await waitFor(() => expect(canvasElement.querySelectorAll('[data-comment-slot]')).toHaveLength(300))
        await waitFor(() => expect(numbers()).toContain(1))
        expect(cards().length).toBeLessThan(60)

        const words = () => cards().map(c => c.querySelector('.cm-editor'))
        const before = words()
        const view = editorView(canvasElement)
        const typed = [...'so ']
        typed.forEach((insert, from) => view.dispatch({ changes: { from, insert } }))
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        // the very same editors: `toEqual` takes any two that look alike for one
        const after = words()
        expect(after).toHaveLength(before.length)
        expect(after.every((w, i) => w === before[i])).toBe(true)

        const second = () => canvasElement.querySelector<HTMLElement>('[data-comment-slot="2"]')!
        const built = second().getBoundingClientRect().height
        expect(second().querySelector('[data-comment-card]')).not.toBeNull()

        // an open card stays while the note scrolls away from it
        canvasElement.querySelector<HTMLElement>('[data-comment-glyph="1"]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
        await waitFor(() => expect(canvasElement.querySelector('[data-comment-open]')).not.toBeNull(), { timeout: 5000 })
        view.scrollDOM.scrollTop = view.scrollDOM.scrollHeight
        await waitFor(() => expect(numbers()).toContain(300), { timeout: 5000 })
        expect(numbers()[0]).toBe(1)
        expect(cards().length).toBeLessThan(60)

        // a tall card is there while only its end is in view
        const long = () => canvasElement.querySelector<HTMLElement>(`[data-comment-slot="${LONG}"]`)!
        const card = () => long().querySelector('[data-comment-card]')
        const scrolled = () => view.scrollDOM.scrollTop - view.scrollDOM.getBoundingClientRect().top
        await waitFor(() => {
            view.scrollDOM.scrollTop = scrolled() + long().getBoundingClientRect().top
            expect(card()).not.toBeNull()
        }, { timeout: 5000 })
        expect(long().offsetHeight).toBeGreaterThan(view.scrollDOM.clientHeight / 2 + 100)
        const end = scrolled() + long().getBoundingClientRect().bottom
        view.scrollDOM.scrollTop = view.scrollDOM.scrollHeight
        await waitFor(() => expect(card()).toBeNull(), { timeout: 5000 })
        // a card taken away leaves its exact room: at half a pixel more, one at the edge would come and go for ever
        expect(second().querySelector('[data-comment-card]')).toBeNull()
        expect(second().getBoundingClientRect().height).toBe(built)
        view.scrollDOM.scrollTop = end - 40
        await waitFor(() => expect(card()).not.toBeNull(), { timeout: 5000 })

        view.scrollDOM.scrollTop = 0
        await waitFor(() => expect(numbers()).toContain(2))
    },
}

/** A comment of two lines on a selection of two paragraphs, written with Shift+Enter. */
export const LineBreaks: Story = {
    render: () => <CommentsStory width="100%" text={PLAIN} />,
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.querySelector('.cm-content')).not.toBeNull())
        const view = editorView(canvasElement)
        await writeOn(view, 'the first.\n\nThe order', 'one')
        const field = await within(document.body).findByLabelText('new comment')
        const typed = EditorView.findFromDOM(field)!
        typed.focus()
        typed.dispatch({ selection: { anchor: 3 } })
        await userEvent.keyboard('{Shift>}{Enter}{/Shift}')
        expect(typed.state.doc.toString()).toBe('one\n')
        typed.dispatch({ changes: { from: 4, insert: 'two' } })
        await userEvent.keyboard('{Enter}')
        await waitFor(() =>
            expect(view.state.doc.toString()).toContain('%%[%%the first.\n\nThe order%%]one<br>two%%'),
        )
        await waitFor(() =>
            expect(canvasElement.querySelectorAll('[data-comment-entry="0"] .cm-line')).toHaveLength(2),
        )
    },
}
