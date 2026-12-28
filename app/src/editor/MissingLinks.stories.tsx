// A link to nothing and the page of a note that is not on disk (missingLink.ts, absentNote.ts). The
// buttons make and delete the note in the story's vault, as another program would.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { onCleanup } from 'solid-js'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import { EditorView } from '@codemirror/view'
import '../FileView' // registers the file tree with the link rule, as the app does
import { Editor } from '../Editor'
import { api, setTransport } from '../api'
import { refreshVaultTree } from '../treeStore'
import { bumpFakeServerVersion, disarmFakeServerVersion, fakeServerVersionArmed, fakeTransport } from '../ui/_fakeTransport'
import TextButton from '../ui/TextButton'
import { ABSENT_NOTE_LINE } from './absentNote'

const meta = {
    title: 'Editor/Missing links',
    component: Editor,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof Editor>

export default meta
type Story = StoryObj<typeof meta>

const noop = () => {}
const NOTE_NAMES = [{ label: 'Another Note', path: 'Another Note' }]
const TEXT = [
    '---',
    'related: "[[Not Written]]"',
    '---',
    '',
    'A note that is there: [[Another Note]]. A folder it has left: [[old/Another Note]].',
    '',
    'A note to be written: [[Not Written]], and a folder that is gone: [[gone/]].',
    '',
    '| where | link |',
    '| --- | --- |',
    '| table | [[Not Written]] |',
    '',
].join('\n')

const page = (path: string, text: string) => (
    <Editor
        path={path}
        initialText={text}
        onSaved={noop}
        noteNames={() => NOTE_NAMES}
        memoryNames={() => []}
        tagNames={() => []}
    />
)

export const LinksToNothing: Story = {
    render: () => {
        setTransport(fakeTransport({ files: { 'Links.md': TEXT, 'Another Note.md': 'here\n' } }))
        void refreshVaultTree()
        const change = async (run: () => Promise<unknown>) => {
            await run()
            await refreshVaultTree()
        }
        return (
            <div style={{ display: 'flex', 'flex-direction': 'column', height: '640px' }}>
                <div style={{ display: 'flex', gap: 'var(--sp-3)', padding: 'var(--sp-3)' }}>
                    <TextButton onClick={() => void change(() => api.write('Not Written.md', 'written\n'))}>
                        make Not Written
                    </TextButton>
                    <TextButton onClick={() => void change(() => api.del('Not Written.md'))}>
                        delete Not Written
                    </TextButton>
                </div>
                <div style={{ flex: '1', 'min-height': '0' }}>{page('Links.md', TEXT)}</div>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const missing = () => canvasElement.querySelectorAll('[data-missing-link]')
        // frontmatter, the stale folder, the body link, the gone folder, the table cell
        await waitFor(() => expect(missing().length).toBe(5), { timeout: 5000 })
        const canvas = within(canvasElement)
        await userEvent.click(canvas.getByText('make Not Written'))
        await waitFor(() => expect(missing().length).toBe(2), { timeout: 5000 })
        await userEvent.click(canvas.getByText('delete Not Written'))
        await waitFor(() => expect(missing().length).toBe(5), { timeout: 5000 })
    },
}

export const AbsentNote: Story = {
    render: () => {
        setTransport(fakeTransport({ files: { 'Another Note.md': 'here\n' } }))
        void refreshVaultTree()
        return <div style={{ height: '640px' }}>{page('Not Written.md', '')}</div>
    },
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.textContent).toContain(ABSENT_NOTE_LINE), { timeout: 5000 })
        // Looking at the page makes no file.
        await expect((await api.tree()).map(e => e.path)).toEqual(['Another Note.md'])
        const view = EditorView.findFromDOM(canvasElement.querySelector<HTMLElement>('.cm-editor')!)!
        view.focus()
        view.dispatch({ changes: { from: 0, insert: 'first words' }, userEvent: 'input.type' })
        await waitFor(() => expect(canvasElement.textContent).not.toContain(ABSENT_NOTE_LINE))
    },
}

/** A move taken back: the note's text on disk is again the one saved here before the move, and the open page
 *  shows it, rather than taking it for the echo of its own save. */
export const MoveTakenBack: Story = {
    render: () => {
        const files = { 'Links.md': 'see [[research/Tokens]]', 'research/Tokens.md': 't\n' }
        setTransport(fakeTransport({ files, versioned: true }))
        onCleanup(disarmFakeServerVersion)
        return <div style={{ height: '640px' }}>{page('Links.md', files['Links.md'])}</div>
    },
    play: async ({ canvasElement }) => {
        await expect(fakeServerVersionArmed()).toBe(true)
        const content = () => canvasElement.querySelector<HTMLElement>('.cm-editor')!
        await waitFor(() => expect(content()).toBeTruthy(), { timeout: 5000 })
        const view = () => EditorView.findFromDOM(content())!
        const text = () => view().state.doc.toString()
        view().dispatch({ changes: { from: text().length, insert: ' more' }, userEvent: 'input.type' })
        const saved = 'see [[research/Tokens]] more'
        await waitFor(async () => expect((await api.read('Links.md')).trimEnd()).toBe(saved), { timeout: 5000 })
        const onDisk = await api.read('Links.md')
        await new Promise(r => setTimeout(r, 500)) // the editor has heard that its save landed
        for (const next of [onDisk.replace('research/', 'archive/'), onDisk]) {
            await api.write('Links.md', next)
            await bumpFakeServerVersion()
            await waitFor(() => expect(text()).toBe(next), { timeout: 5000 })
        }
    },
}
