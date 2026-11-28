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

function CommentsStory(p: { width: string }) {
    setTransport(fakeTransport({ files: { [PATH]: TEXT } }))
    const [raw, setRaw] = createSignal(TEXT)
    // A pane of 972px or more (the prose column, its left padding and the margin strip) shows
    // threads in the margin; a narrower one opens them as popovers. The wide story fills the
    // canvas, so it never clips: on a narrower canvas it shows the popover, as the app would.
    return (
        <div>
            <div style={{ width: p.width, height: '520px' }}>
                <Editor
                    path={PATH}
                    initialText={TEXT}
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
