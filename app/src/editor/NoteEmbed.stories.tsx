import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { EditorView } from '@codemirror/view'
import { expect, waitFor } from 'storybook/test'
import { createSignal, onCleanup, Show } from 'solid-js'
import { api, setTransport } from '../api'
import { Editor } from '../Editor'
import { setSettings, type Settings } from '../settings'
import { SAMPLE_ROWS } from '../ui/_baseFixtures'
import { disarmFakeServerVersion, fakeTransport } from '../ui/_fakeTransport'
import { ContextMenu } from '../ui/ContextMenu'
import { writeColumns } from '../../../core/src/noteColumns'
import SegmentedToggle from '../ui/SegmentedToggle'
import type { EditorMenuEvent } from './contextMenu'
import { installStoryButtons, WEEK_FILES } from './_noteOfNotesFixture'

const FILES: Record<string, string> = {
    ...WEEK_FILES,
    'Week.md': '![[Today]]\n\n![[Trip]]\n',
    'Bread.md': '## Dough\n\nFlour, water, salt, and a night in the fridge.\n\n## Bake\n\n40 minutes, lid off for the last 15.\n',
    'Part.md': '![[Trip]]\n\n![[Bread#Dough]]\n',
    'Tight.md': '---\ntags: [daily]\n---\nNo blank line under the properties.\n',
    'Shows tight.md': '![[Tight]]\n',
    'Twice.md': '![[Trip]]\n\n![[Trip]]\n',
    'Around.md': 'This one holds the page it is on.\n\n![[Problems]]\n',
    'Books.md': '---\ntype: base\nview: table\n---\n',
    'Problems.md': 'Four things that cannot be drawn here.\n\n![[Holiday]]\n\n![[Problems]]\n\n![[Around]]\n\n![[Bread#Knead]]\n',
    'Shelf.md': 'What is on the shelf.\n\n![[Books]]\n',
    'Bake day.md': 'Only the baking.\n\n![[Bread#Bake]]\n\n![[Garden#Beds#Tomatoes]]\n',
    'Garden.md': `---\ntags: [garden]\n---\n\n# Garden\n\n${writeColumns(['## Beds\n\n### Tomatoes\n\nSow in March, out after the last frost.\n\n### Beans\n\nStraight in the ground.', '## Tools\n\nA fork and a can.'], [1, 1])}\n\nAfter the beds.\n`,
    // A note of its own: what a page keeps of a deleted note is shared by every story open at once.
    'Going.md': '![[Today]]\n\n![[Ferry]]\n',
    'Ferry.md': 'The ferry leaves at 9.\n',
    'Log.md': '# Log\n\n## Notes\n\nmonday\n',
    'Shows log.md': 'What was said.\n\n![[Log#Notes]]\n',
    'Own part.md': '## Plan\n\nSwim, then lunch.\n\n## Again\n\n![[Own part#Plan]]\n',
}

/** The vault's note names, as the page's editor is told them. */
const [names, setNames] = createSignal<string[]>([])

type Look = Settings['editor']['noteEmbed']

const Page = (props: { path: string; look?: Look; pick?: boolean }) => {
    setTransport(fakeTransport({ versioned: true, files: { ...FILES }, rows: SAMPLE_ROWS.slice(0, 4) }))
    installStoryButtons()
    const [look, setLook] = createSignal<Look>(props.look ?? 'line')
    setSettings('editor', 'noteEmbed', look())
    setNames(Object.keys(FILES).map(f => f.replace('.md', '')))
    const [menu, setMenu] = createSignal<EditorMenuEvent | null>(null)
    const onMenu = (e: Event) => setMenu((e as CustomEvent<EditorMenuEvent>).detail)
    window.addEventListener('bismuth-context-menu', onMenu)
    onCleanup(() => {
        disarmFakeServerVersion()
        window.removeEventListener('bismuth-context-menu', onMenu)
        setSettings('editor', 'noteEmbed', 'line')
    })
    return (
        <div style={{ height: '100vh', display: 'flex', 'flex-direction': 'column' }}>
            <Show when={props.pick}>
                <div style={{ padding: 'var(--sp-4) var(--sp-5)' }}>
                    <SegmentedToggle
                        value={look()}
                        options={(['heading', 'line', 'box', 'plain'] as Look[]).map(v => ({ id: v, label: v }))}
                        onChange={v => {
                            setLook(v as Look)
                            setSettings('editor', 'noteEmbed', v as Look)
                        }}
                    />
                </div>
            </Show>
            <div style={{ flex: '1', 'min-height': '0' }}>
                <Editor
                    path={props.path}
                    onSaved={() => {}}
                    noteNames={() => names().map(n => ({ label: n, path: n }))}
                    memoryNames={() => []}
                    tagNames={() => []}
                />
            </div>
            <Show when={menu()} keyed>
                {m => <ContextMenu x={m.x} y={m.y} items={m.items} onClose={() => setMenu(null)} />}
            </Show>
        </div>
    )
}

const meta = { title: 'Editor/NoteEmbed', component: Page, parameters: { layout: 'fullscreen' } } satisfies Meta<typeof Page>
export default meta
type Story = StoryObj<typeof meta>

const embedded = (root: HTMLElement, n: number) => {
    const el = root.querySelectorAll<HTMLElement>('[data-note-embed]')[n]?.querySelector<HTMLElement>('.cm-editor')
    return el ? EditorView.findFromDOM(el) : null
}

/** A page made of three notes, all live. The switch on top is the `editor.noteEmbed` setting. Type `/`
 *  and pick Note, or right-click and pick Note below or Note beside, to add another. */
export const Dashboard: Story = { args: { path: 'This week.md', pick: true } }

export const AsHeading: Story = { args: { path: 'This week.md', look: 'heading' } }
export const Box: Story = { args: { path: 'This week.md', look: 'box' } }
export const Plain: Story = { args: { path: 'This week.md', look: 'plain' } }

/** A whole note over one section of another, both live and in one look. */
export const WholeAndSection: Story = { args: { path: 'Part.md' } }

/** Two notes on one page. Typing in one saves that note's own file and leaves the page as it was. */
export const TwoNotes: Story = {
    args: { path: 'Week.md' },
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(embedded(canvasElement, 1)).toBeTruthy(), { timeout: 8000 })
        const today = embedded(canvasElement, 0)!
        today.dispatch({ changes: { from: today.state.doc.length, insert: 'Call Ana.\n' }, userEvent: 'input.type' })
        await waitFor(async () => expect(await api.read('Today.md', { fresh: true })).toBe(`${FILES['Today.md']}Call Ana.\n`), { timeout: 8000 })
        await expect(await api.read('Week.md', { fresh: true })).toBe(FILES['Week.md']!)
        await expect(await api.read('Trip.md', { fresh: true })).toBe(FILES['Trip.md']!)
    },
}

/** Taking a note off the page right after typing in it: what was typed is still saved to its file. */
export const TypedThenRemoved: Story = {
    args: { path: 'Week.md' },
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(embedded(canvasElement, 0)).toBeTruthy(), { timeout: 8000 })
        const page = EditorView.findFromDOM(canvasElement.querySelector<HTMLElement>('.cm-editor')!)!
        const today = embedded(canvasElement, 0)!
        today.dispatch({ changes: { from: today.state.doc.length, insert: 'Last words.\n' }, userEvent: 'input.type' })
        page.dispatch({ changes: { from: 0, to: '![[Today]]\n\n'.length }, userEvent: 'delete' })
        await waitFor(async () => expect(await api.read('Today.md', { fresh: true })).toBe(`${FILES['Today.md']}Last words.\n`), { timeout: 8000 })
        await waitFor(async () => expect(await api.read('Week.md', { fresh: true })).toBe('![[Trip]]\n'), { timeout: 8000 })
    },
}

/** Looking at a page writes nothing, though the editor would tidy the space under the properties. */
export const LookingSavesNothing: Story = {
    args: { path: 'Shows tight.md' },
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(embedded(canvasElement, 0)).toBeTruthy(), { timeout: 8000 })
        await new Promise(r => setTimeout(r, 1500))
        await expect(await api.read('Tight.md', { fresh: true })).toBe(FILES['Tight.md']!)
    },
}

/** A note taken away while the page shows it: the page says so, with nothing left to type in that
 *  could bring its file back. */
export const NoteTakenAway: Story = {
    args: { path: 'Week.md' },
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(embedded(canvasElement, 1)).toBeTruthy(), { timeout: 8000 })
        await api.move('Trip.md', 'Elsewhere.md')
        setNames(names().filter(n => n !== 'Trip'))
        await waitFor(() => expect(canvasElement.textContent).toContain('there is no note called Trip'), { timeout: 8000 })
        await expect(embedded(canvasElement, 1)).toBeNull()
        await new Promise(r => setTimeout(r, 1500))
        await expect(await api.read('Trip.md', { fresh: true })).toBe('')
    },
}

/** The same note twice on one page, typed in on both sides at once: both changes reach the file, and
 *  each side shows the other's. */
export const SameNoteTwice: Story = {
    args: { path: 'Twice.md' },
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(embedded(canvasElement, 1)).toBeTruthy(), { timeout: 8000 })
        const [first, second] = [embedded(canvasElement, 0)!, embedded(canvasElement, 1)!]
        first.dispatch({ changes: { from: 0, insert: 'From the first.\n\n' }, userEvent: 'input.type' })
        second.dispatch({ changes: { from: second.state.doc.length, insert: '\nFrom the second.\n' }, userEvent: 'input.type' })
        const both = `From the first.\n\n${FILES['Trip.md']}\nFrom the second.\n`
        await waitFor(async () => expect(await api.read('Trip.md', { fresh: true })).toBe(both), { timeout: 10000 })
        await waitFor(() => expect([first.state.doc.toString(), second.state.doc.toString()]).toEqual([both, both]), { timeout: 10000 })
    },
}

/** A note that does not exist, notes that would hold themselves, and a base say so in their place. */
export const CannotBeDrawn: Story = {
    args: { path: 'Problems.md' },
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.textContent).toContain('there is no section called Knead in Bread'), { timeout: 8000 })
        await expect(canvasElement.textContent).toContain('there is no note called Holiday')
        await expect(canvasElement.textContent!.split('this page is already inside that note').length - 1).toBe(2)
    },
}

/** One section of a note, typed in where it sits: a heading typed in it stays in view, select all takes
 *  the section alone, and the rest of its note is saved as it was. */
export const SectionTyped: Story = {
    args: { path: 'Bake day.md' },
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(embedded(canvasElement, 0)).toBeTruthy(), { timeout: 8000 })
        const bake = embedded(canvasElement, 0)!
        await expect(bake.contentDOM.textContent).toContain('lid off')
        await expect(bake.contentDOM.textContent).not.toContain('Flour')
        bake.dispatch({ selection: { anchor: 0, head: bake.state.doc.length } })
        const at = bake.state.selection.main
        await expect(bake.state.sliceDoc(at.from, at.to)).toBe('## Bake\n\n40 minutes, lid off for the last 15.')
        bake.dispatch({ changes: { from: at.to, insert: '\n\n## Cool\n\nOn a rack.' }, selection: { anchor: at.to + 21 }, userEvent: 'input.type' })
        await expect(bake.contentDOM.textContent).toContain('On a rack.')
        await waitFor(
            async () => expect(await api.read('Bread.md', { fresh: true })).toBe(FILES['Bread.md']!.trimEnd() + '\n\n## Cool\n\nOn a rack.\n'),
            { timeout: 8000 },
        )
    },
}

/** A second section of the same name written into the note by something else: the page keeps the one it
 *  shows, and what is typed goes there. Once that one is taken out, the other is shown afresh. */
export const SameNameWrittenAbove: Story = {
    args: { path: 'Shows log.md' },
    play: async ({ canvasElement }) => {
        const seen = () => (embedded(canvasElement, 0)?.contentDOM.textContent ?? '').replace('## ', '')
        const typed = (text: string) => {
            const view = embedded(canvasElement, 0)!
            view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } })
            view.dispatch({ changes: { from: view.state.selection.main.to, insert: text }, userEvent: 'input.type' })
        }
        const file = () => api.read('Log.md', { fresh: true })
        const writeOutside = async (text: string) => {
            await api.write('Log.md', text)
            await api.backup() // the stand-in backend tells of a change on a post alone
        }
        await waitFor(() => expect(seen()).toContain('monday'), { timeout: 8000 })
        const first = embedded(canvasElement, 0)!
        await writeOutside('# Log\n\n## Notes\n\ntuesday\n\n## Notes\n\nmonday\n')
        await waitFor(() => expect(first.state.doc.toString()).toContain('tuesday'), { timeout: 8000 })
        await expect(seen()).toBe('Notesmonday')
        typed(' at nine')
        await waitFor(async () => expect(await file()).toBe('# Log\n\n## Notes\n\ntuesday\n\n## Notes\n\nmonday at nine\n'), { timeout: 8000 })
        await writeOutside('# Log\n\n## Notes\n\ntuesday\n')
        await waitFor(() => expect(seen()).toBe('Notestuesday'), { timeout: 8000 })
        await expect(embedded(canvasElement, 0)).not.toBe(first)
        typed(' at ten')
        await waitFor(async () => expect(await file()).toBe('# Log\n\n## Notes\n\ntuesday at ten\n'), { timeout: 8000 })
    },
}

/** A section that sits in one of two columns shows alone, without the column beside it. */
export const SectionInColumn: Story = {
    args: { path: 'Bake day.md' },
    play: async ({ canvasElement }) => {
        const seen = () => (canvasElement.querySelectorAll<HTMLElement>('[data-note-embed]')[1]?.innerText ?? '')
        await waitFor(() => expect(seen()).toContain('last frost'), { timeout: 8000 })
        for (const away of ['Straight in the ground', 'A fork', 'After the beds']) await expect(seen()).not.toContain(away)
    },
}

/** A section of the page it is on: both sides hold the same text. */
export const OwnSection: Story = {
    args: { path: 'Own part.md' },
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(embedded(canvasElement, 0)?.contentDOM.textContent).toContain('Swim'), { timeout: 8000 })
    },
}

/** A base in a note draws in its own layout, with its own toolbar. */
export const BaseInNote: Story = {
    args: { path: 'Shelf.md' },
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.querySelector('[data-note-embed] table')).toBeTruthy(), { timeout: 8000 })
        await expect(canvasElement.textContent).not.toContain('query')
    },
}

/** A note deleted while it is typed in, one page over: the typing never brings its file back, the page
 *  says the note is gone, and undoing the delete shows it again with the last letter typed. */
export const TypedThenDeleted: Story = {
    args: { path: 'Going.md' },
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(embedded(canvasElement, 1)).toBeTruthy(), { timeout: 8000 })
        const ferry = embedded(canvasElement, 1)!
        ferry.dispatch({ changes: { from: ferry.state.doc.length, insert: 'x' }, userEvent: 'input.type' })
        window.dispatchEvent(new CustomEvent('bismuth-deleted', { detail: 'Ferry.md' }))
        const { trashPath } = await api.del('Ferry.md')
        await waitFor(() => expect(canvasElement.textContent).toContain('there is no note called Ferry'), { timeout: 8000 })
        await new Promise(r => setTimeout(r, 1000)) // past the save delay
        await expect(await api.read('Ferry.md', { fresh: true })).toBe('')
        await api.restore(trashPath, 'Ferry.md')
        await waitFor(() => expect(embedded(canvasElement, 1)?.state.doc.toString()).toBe(`${FILES['Ferry.md']!}x`), { timeout: 8000 })
    },
}
