// The whole app with a trip's page open: sections of other notes, a base, and charts over one base.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { onMount } from 'solid-js'
import App from '../App'
import { setTransport } from '../api'
import { DEFAULTS, setSettings } from '../settings'
import { syntheticBaseFile, type Row } from '../../../core/src/bases/types'
import { fakeTransport } from '../ui/_fakeTransport'
import { openNote } from '../ui/openNote'
import { installStoryButtons } from './_noteOfNotesFixture'

const meta = { title: 'App/Live embeds', component: App, parameters: { layout: 'fullscreen' } } satisfies Meta<typeof App>
export default meta
type Story = StoryObj<typeof meta>

const COSTS = 'Costs.base.jsonl'
const ROWS = [
    { what: 'flat', kind: 'stay', euro: 540, nights: 7 },
    { what: 'train', kind: 'travel', euro: 28, nights: 0 },
    { what: 'flights', kind: 'travel', euro: 184, nights: 0 },
    { what: 'surf class', kind: 'fun', euro: 60, nights: 0 },
]
const FILES: Record<string, string> = {
    'Trip page.md':
        'Lisbon with Ana, 12 to 19 April.\n\n![[Packing#Beach]]\n\n![[Costs]]\n\n## By kind\n\n```query\nof: [[Costs]]\nview: bar\nx: kind\ny: euro\naggregate: sum\n```\n',
    'Packing.md': '# Packing\n\nTwo bags, no more.\n\n## Beach\n\n- [ ] towels\n- [ ] sun cream\n- [x] book\n\n## City\n\n- [ ] good shoes\n',
    'Ana.md': 'Lands at 14:10.\n',
    [COSTS]: [{ type: 'base', view: 'table', order: ['what', 'kind', 'euro'] }, ...ROWS].map(r => JSON.stringify(r)).join('\n') + '\n',
}

/** Type in the Beach section, change a cost, or delete Packing from the file list while its section
 *  shows and undo it. */
export const TripPage: Story = {
    render: () => {
        localStorage.clear()
        setSettings('layout', { ...DEFAULTS.layout })
        setSettings('editor', 'noteEmbed', 'line')
        const notes = Object.keys(FILES).filter(f => f.endsWith('.md'))
        const nodes = notes.map(f => ({ id: f.slice(0, -3), kind: 'note' as const, label: f.slice(0, -3), folder: '' }))
        const rows = ROWS.map((note, index): Row => ({ file: syntheticBaseFile(COSTS), note: { ...note }, formula: {}, index }))
        setTransport(fakeTransport({ versioned: true, files: { ...FILES }, rows, graph: { nodes, edges: [] } }))
        installStoryButtons()
        onMount(() => setTimeout(() => openNote('Trip page.md'), 300))
        return (
            <div style={{ height: '100vh', width: '100%' }}>
                <App />
            </div>
        )
    },
}
