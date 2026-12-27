// Visual spec for comments in the REAL note editor (<Editor>, the full extension stack): an inline
// comment, one attached to words, a thread with an ai reply, and `%%` inside a code block and inside
// math, which stay raw. The raw markdown under the editor is the file as last saved (re-read from
// the fake transport after every autosave), so adding, replying, editing and resolving visibly
// change the note. Wide: cards in the right margin. Narrow: a card opens as a popover.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import { EditorView } from '@codemirror/view'
import { createSignal } from 'solid-js'
import { Editor } from '../Editor'
import { api, setTransport } from '../api'
import { addCommentCommand } from './comments'
import { fakeTransport } from '../ui/_fakeTransport'
import CodeBlock from '../ui/CodeBlock'
import Label from '../ui/Label'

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

function CommentsStory(p: { width: string; text?: string }) {
    const text = p.text ?? TEXT
    setTransport(fakeTransport({ files: { [PATH]: text } }))
    const [raw, setRaw] = createSignal(text)
    // A pane of 972px or more (the prose column, its left padding and the margin strip) shows
    // threads in the margin; a narrower one opens them as popovers. The wide story fills the
    // canvas, so it never clips: on a narrower canvas it shows the popover, as the app would.
    return (
        <div>
            <div style={{ width: p.width, height: '520px' }}>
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
