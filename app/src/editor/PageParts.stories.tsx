// Whole pages built from notes alone: every part is a block a person can write, and the page follows
// the theme. The two samples are a score page and a project page; the last four show one project page
// arranged four ways with nothing changed but the blocks' own options.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createResource, createSignal, onCleanup, Show, type Component } from 'solid-js'
import { expect, waitFor } from 'storybook/test'
import { writeColumns } from '../../../core/src/noteColumns'
import { syntheticBaseFile, type Row } from '../../../core/src/bases/types'
import { setTransport } from '../api'
import { Editor } from '../Editor'
import { setVaultGraph } from '../graph/vaultGraph'
import { refreshVaultTree } from '../treeStore'
import { fakeTransport } from '../ui/_fakeTransport'
import { sampleClusteredGraphData } from '../ui/_graphFixtures'
import { ContextMenu } from '../ui/ContextMenu'
import Text from '../ui/Text'
import type { EditorMenuEvent } from './contextMenu'

type Base = { config: Record<string, unknown>; rows: Record<string, unknown>[] }

const SCORES = [1204, 1211, 1198, 1226, 1240, 1233, 1251, 1262, 1255, 1271, 1284, 1302]
const BASES: Record<string, Base> = {
    Tickets: {
        config: { view: 'table', order: ['ticket', 'task', 'state'] },
        rows: [
            { ticket: 14, task: 'spring programme', state: 'printing' },
            { ticket: 15, task: 'book the hall', state: 'done' },
            { ticket: 17, task: 'seating plan', state: 'doing' },
            { ticket: 18, task: 'poster', state: 'doing' },
        ],
    },
    Usage: {
        config: { view: 'bar', x: 'name', y: 'used', max: 'total', warn: 75, stop: 90 },
        rows: [
            { name: 'this week', used: 68, total: 100 },
            { name: 'cpu', used: 92, total: 100 },
            { name: 'memory', used: 21, total: 36 },
            { name: 'disk', used: 412, total: 994 },
        ],
    },
    Team: {
        config: { view: 'tree', parent: 'under', dot: 'busy' },
        rows: [
            { name: 'choir', under: '', doing: 'spring concert', busy: true },
            { name: 'sopranos', under: 'choir', doing: 'the canon', busy: true },
            { name: 'altos', under: 'choir', doing: 'sectionals', busy: true },
            { name: 'first altos', under: 'altos', doing: 'solos', busy: true },
            { name: 'second altos', under: 'altos', doing: 'resting', busy: false },
        ],
    },
    Done: {
        config: { view: 'table' },
        rows: [2, 5, 9, 11, 16, 24, 29, 38, 44, 57, 63, 78].map((n, d) => ({ day: d + 1, total: n })),
    },
    Score: {
        config: { view: 'stat', stats: [{ label: 'elo', value: 'max(score)' }] },
        rows: [{ score: 1302 }],
    },
    'Score history': {
        config: { view: 'line', x: 'date', y: 'score' },
        rows: SCORES.map((score, i) => ({ date: `2026-12-${String(i + 1).padStart(2, '0')}`, score })),
    },
    Habits: {
        config: {
            view: 'table',
            order: ['habit', 'mon', 'tue', 'wed', 'thu', 'fri'],
            properties: Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri'].map(d => [d, { type: 'boolean' }])),
        },
        rows: [
            { habit: 'read', mon: true, tue: true, wed: false, thu: false, fri: false },
            { habit: 'run', mon: true, tue: false, wed: false, thu: false, fri: false },
            { habit: 'practice', mon: true, tue: true, wed: false, thu: false, fri: false },
        ],
    },
}
const pathOf = (name: string) => `Sample/${name}.base.jsonl`

const RULES = '1. Everyone sings.\n2. Nobody rehearses past nine.\n3. Leave the hall as you found it.'

const query = (name: string, ...options: string[]) => ['```query', `of: [[${name}]]`, ...options, '```'].join('\n')
const live = (...options: string[]) => ['```live-graph', ...options, '```'].join('\n')
const PLOT = `\`\`\`vega-lite
{
  "data": { "base": "[[Done]]" },
  "width": 460, "height": 180,
  "mark": { "type": "line", "point": true },
  "encoding": {
    "x": { "field": "day", "type": "quantitative", "title": "$d$ (days)" },
    "y": { "field": "total", "type": "quantitative", "title": "$N(d)=\\\\sum_{i\\\\le d} n_i$" }
  }
}
\`\`\``

const HISTORY = `\`\`\`vega-lite
{
  "data": { "base": "[[Score history]]" },
  "title": "History",
  "width": 680, "height": 200,
  "mark": { "type": "line", "point": true },
  "encoding": {
    "x": { "field": "date", "type": "temporal", "title": null, "scale": { "type": "utc" }, "axis": { "format": "%b %-d", "tickCount": 6 } },
    "y": { "field": "score", "type": "quantitative", "title": null, "scale": { "zero": false } }
  }
}
\`\`\``

const bare = 'toolbar: false'
const PAGES = {
    score: `---\npage-width: wide\n---\n${writeColumns(
        [query('Score', bare), HISTORY],
        [1, 3],
    )}\n\n## This week\n\n${query('Habits', bare)}\n\n## Around it\n\n${live('around: this', 'height: 260')}\n`,
    a: `${writeColumns([`## Tickets\n\n${query('Tickets', bare)}`, `## Usage\n\n${query('Usage', bare)}`], [3, 2])}\n\n${writeColumns(
        [`## Team\n\n${query('Team', bare)}`, `## Vault\n\n${live('height: 240')}`],
        [1, 1],
    )}\n\n## Done\n\n${PLOT}\n\n## Rules\n\n${RULES}\n`,
    b: `${writeColumns([`## Tickets\n\n${query('Tickets', bare)}`, `## Usage\n\n${query('Usage', bare, 'gauge: number')}`], [3, 2])}\n\n## Team\n\n${query(
        'Team',
        bare,
        'tree: boxes',
    )}\n\n## Vault\n\n${live('frame: true')}\n\n## Done\n\n${PLOT}\n\n## Rules\n\n${RULES}\n`,
    c: `---\npage-width: wide\n---\n${writeColumns(
        [query('Tickets', bare, 'frame: true', 'title: Tickets'), query('Usage', bare, 'frame: true', 'title: Usage', 'gauge: stacked')],
        [3, 2],
    )}\n\n${writeColumns(
        [query('Team', bare, 'frame: true', 'title: Team', 'tree: dots'), live('frame: true', 'title: Vault', 'height: 240')],
        [2, 3],
    )}\n\n${writeColumns([PLOT, `## Rules\n\n${RULES}`], [3, 2])}\n`,
    d: `---\npage-width: wide\n---\n${live('height: 280')}\n\n${writeColumns(
        [`## Tickets\n\n${query('Tickets', bare)}`, `## Usage\n\n${query('Usage', bare, 'gauge: stacked')}`, `## Team\n\n${query('Team', bare, 'tree: dots')}`],
        [5, 4, 4],
    )}\n\n${writeColumns([`## Done\n\n${PLOT}`, `## Rules\n\n${RULES}`], [3, 2])}\n`,
    empty: 'Type / to add a part, or right-click and choose Add a part.\n\n',
}

const Page: Component<{ page: keyof typeof PAGES }> = props => {
    const text = PAGES[props.page]
    const [menu, setMenu] = createSignal<EditorMenuEvent | null>(null)
    const [opened, setOpened] = createSignal('')
    const rows = Object.fromEntries(
        Object.entries(BASES).map(([name, base]) => [
            name,
            base.rows.map((note, index): Row => ({ file: syntheticBaseFile(pathOf(name)), note: { ...note }, formula: {}, index })),
        ]),
    )
    const files = Object.fromEntries(
        Object.entries(BASES).map(([name, base]) => [
            pathOf(name),
            [{ type: 'base', ...base.config }, ...base.rows].map(l => JSON.stringify(l)).join('\n') + '\n',
        ]),
    )
    const named = Object.keys(BASES).sort((a, b) => b.length - a.length)
    setTransport(
        fakeTransport({
            files: { ...files, 'Sample/Page.md': text },
            rows: spec => rows[named.find(n => JSON.stringify(spec).includes(n)) ?? ''] ?? [],
        }),
    )
    // A block finds the base it names in the file tree, which the app has before it opens a note.
    const [tree] = createResource(refreshVaultTree)
    const graph = sampleClusteredGraphData()
    // The page itself is one of the vault's notes, so a graph can be drawn around it.
    const hub = graph.nodes.find(n => n.kind === 'note')!.id
    const mine = (id: string) => (id === hub ? 'Sample/Page' : id)
    setVaultGraph({
        graph: {
            ...graph,
            nodes: graph.nodes.map(n => ({ ...n, id: mine(n.id) })),
            edges: graph.edges.map(e => ({ ...e, from: mine(e.from), to: mine(e.to) })),
        },
        loaded: true,
        needViews: () => {},
        open: id => setOpened(id),
    })
    const showMenu = (e: Event) => setMenu((e as CustomEvent<EditorMenuEvent>).detail)
    window.addEventListener('bismuth-context-menu', showMenu)
    onCleanup(() => {
        window.removeEventListener('bismuth-context-menu', showMenu)
        setVaultGraph(null)
    })
    return (
        <div style={{ height: '100vh', display: 'flex', 'flex-direction': 'column' }}>
            <Show when={opened()}>
                <Text as="div" size="ui" tone="muted" data-testid="opened" style={{ padding: '6px 12px' }}>
                    opened {opened()}
                </Text>
            </Show>
            <div style={{ flex: '1', 'min-height': '0' }}>
                <Show when={tree()}>
                <Editor
                    path="Sample/Page.md"
                    initialText={text}
                    onSaved={() => {}}
                    noteNames={() => [{ label: 'Rules', path: 'Sample/Rules', folder: 'Sample' }]}
                    memoryNames={() => []}
                    tagNames={() => []}
                />
                </Show>
            </div>
            <Show when={menu()} keyed>
                {m => <ContextMenu x={m.x} y={m.y} items={m.items} onClose={() => setMenu(null)} />}
            </Show>
        </div>
    )
}

const meta: Meta = { title: 'Editor/Page parts', parameters: { layout: 'fullscreen' } }
export default meta
type Story = StoryObj

/** A score page: one large number, its history, a habit table filled in on the page, and the graph
 *  around the page itself. */
export const ScorePage: Story = {
    render: () => <Page page="score" />,
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.textContent).toContain('practice'), { timeout: 5000 })
        await expect(canvasElement.textContent).toContain('1302')
    },
}
export const ProjectPage: Story = { render: () => <Page page="c" /> }
export const ProjectPlain: Story = { render: () => <Page page="a" /> }
export const ProjectBigNumbers: Story = { render: () => <Page page="b" /> }
export const ProjectGraphOnTop: Story = { render: () => <Page page="d" /> }
/** Nothing on it yet: add each part from the slash menu or the right-click menu. */
export const EmptyPage: Story = { render: () => <Page page="empty" /> }
