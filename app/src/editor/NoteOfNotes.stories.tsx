// The whole app with a page made of other notes open: every way to add a note to it works here.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { onMount } from 'solid-js'
import App from '../App'
import { setTransport } from '../api'
import { DEFAULTS, setSettings } from '../settings'
import { SAMPLE_ROWS } from '../ui/_baseFixtures'
import { fakeTransport } from '../ui/_fakeTransport'
import { openNote } from '../ui/openNote'
import { installStoryButtons, WEEK_FILES } from './_noteOfNotesFixture'

const meta = { title: 'App/Note of notes', component: App, parameters: { layout: 'fullscreen' } } satisfies Meta<typeof App>
export default meta
type Story = StoryObj<typeof meta>

/** Drag a note in from the file list, type `/` and pick Note, right-click for Note below or beside, or
 *  select notes in the file list and right-click to combine them. */
export const ThisWeek: Story = {
    render: () => {
        localStorage.clear()
        setSettings('layout', { ...DEFAULTS.layout })
        setSettings('editor', 'noteEmbed', 'line')
        const nodes = Object.keys(WEEK_FILES).map(id => ({ id, kind: 'note' as const, label: id.replace('.md', ''), folder: '' }))
        setTransport(fakeTransport({ files: { ...WEEK_FILES }, rows: SAMPLE_ROWS.slice(0, 4), graph: { nodes, edges: [] } }))
        installStoryButtons()
        onMount(() => setTimeout(() => openNote('This week.md'), 300))
        return (
            <div style={{ height: '100vh', width: '100%' }}>
                <App />
            </div>
        )
    },
}
