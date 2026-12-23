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
    'Problems.md': 'Four notes that cannot be drawn here.\n\n![[Holiday]]\n\n![[Problems]]\n\n![[Around]]\n\n![[Books]]\n',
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

/** A whole note over one section of another: the section stays a fixed box with a title bar. */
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
        await waitFor(() => expect(canvasElement.textContent).toContain('Books is a base'), { timeout: 8000 })
        await expect(canvasElement.textContent).toContain('there is no note called Holiday')
        await expect(canvasElement.textContent!.split('this page is already inside that note').length - 1).toBe(2)
    },
}
