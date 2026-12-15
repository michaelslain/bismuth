// Visual spec for <TableView> — the Bases table renderer. Exercises `sampleViewResult` end to
// end: real rows, run through the real query engine (core/src/bases/query.ts `runView`),
// rendered by the real TableView component — proving the bases fixture module actually works,
// not just typechecks.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, userEvent, waitFor } from 'storybook/test'
import { createSignal } from 'solid-js'
import { TableView } from './TableView'
import { sampleBaseConfig, sampleViewResult } from '../ui/_baseFixtures'
import { runView } from '../../../core/src/bases/query'
import { syntheticBaseFile } from '../../../core/src/bases/types'
import type { BaseConfig, Row } from '../../../core/src/bases/types'
import { setTransport } from '../api'
import type { Transport } from '../api'
import { fakeTransport } from '../ui/_fakeTransport'
import Text from '../ui/Text'
import { EMPTY_FILE } from '../../../core/src/bases/types'
import {
    expectCompletions,
    pressKey,
    tagsFieldView,
    typeInto,
} from '../ui/_tagsFieldPlay'

const meta = {
    title: 'Bases/TableView',
    component: TableView,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof TableView>

export default meta
type Story = StoryObj<typeof meta>

/** The curated sample dataset (text/number/checkbox/date/select/multiselect columns). */
export const Default: Story = {
    render: () => (
        <TableView result={sampleViewResult()} config={sampleBaseConfig()} />
    ),
    play: async ({ canvasElement }) => {
        // A muted cell must not paint the same colour as the title cell. `.table td` sets
        // `color: var(--fg)` at specificity (0,1,1) and a bare `.cellMuted` is (0,1,0), so
        // before `td.cellMuted` the class landed on the cell and changed nothing — correct
        // binding, full-foreground text. Comparing the two RELATIVELY rather than against a
        // literal keeps this true in all four themes. The first row's second cell (`status`)
        // is muted: not the title column, not a tag column, not a rating column.
        const cells = [
            ...canvasElement.querySelectorAll('tbody tr:first-child td'),
        ]
        expect(cells.length).toBeGreaterThan(1)
        expect(getComputedStyle(cells[1]).color).not.toBe(
            getComputedStyle(cells[0]).color,
        )
        // A NOTES-sourced row names a real note of its own — unlike a row stored in a base's
        // own body (see StoredRows below), the title cell here must stay a live anchor that
        // opens it.
        const titleLink = cells[0].querySelector('a')
        expect(titleLink).toBeTruthy()
        const opened = await new Promise<string>(resolve => {
            window.addEventListener(
                'bismuth-open',
                e => resolve((e as CustomEvent<string>).detail),
                { once: true },
            )
            ;(titleLink as HTMLAnchorElement).click()
        })
        expect(opened).toBe('projects/Draft the roadmap.md')
        // The grid is typed, not drawn: every body cell hosts an overlay, no cell or header
        // carries a border, the header underline is `=` and the last column closes the right edge.
        const table = canvasElement.querySelector('table')!
        for (const c of table.querySelectorAll('td, th')) {
            expect(c.querySelector('[data-edges]')).toBeTruthy()
            expect(getComputedStyle(c).borderBottomWidth).toBe('0px')
        }
        const headerRuns = table.querySelectorAll<HTMLElement>('th [data-heavy~="bottom"]')
        expect(headerRuns.length).toBe(table.querySelectorAll('th').length)
        const lastCol = table.querySelectorAll('tbody tr:first-child td')
        expect(
            lastCol[lastCol.length - 1]!.querySelector('[data-edges~="right"]'),
        ).toBeTruthy()
        expect(lastCol[0]!.querySelector('[data-edges~="right"]')).toBeNull()
        // The rows' own rule (bodyEdges in TableView.tsx): the first row under the header omits
        // its top, every later row types it, and the last row closes the grid with its bottom.
        const rows = [...table.querySelectorAll('tbody tr')]
        expect(rows.length).toBeGreaterThan(1)
        const edge = (tr: Element, s: string) =>
            [...tr.querySelectorAll('td')].map(
                td => !!td.querySelector(`[data-edges~="${s}"]`),
            )
        expect(edge(rows[0]!, 'top').some(Boolean)).toBe(false)
        expect(edge(rows[1]!, 'top').every(Boolean)).toBe(true)
        expect(edge(rows.at(-1)!, 'bottom').every(Boolean)).toBe(true)
    },
}

/** A `Sum` over the numeric `priority` column adds the footer: it types its top as the heavy `=`,
 *  and the last body row — one above it — omits its bottom so the two never overprint. */
export const WithSummary: Story = {
    render: () => {
        const view = {
            type: 'table' as const,
            summaries: { priority: 'Sum' },
        }
        return (
            <TableView
                result={sampleViewResult(undefined, { view })}
                config={sampleBaseConfig({ view })}
            />
        )
    },
    play: async ({ canvasElement }) => {
        const foot = [...canvasElement.querySelectorAll('tfoot td')]
        expect(foot.length).toBeGreaterThan(0)
        canvasElement
            .querySelectorAll('tbody tr:last-child td')
            .forEach(td =>
                expect(td.querySelector('[data-edges~="bottom"]')).toBeNull(),
            )
        foot.forEach(td =>
            expect(
                td.querySelector('[data-edges~="top"][data-heavy~="top"]'),
            ).toBeTruthy(),
        )
    },
}

// 2000 rows x 8 columns, built here (no fetch) — the fixture bench/tableRenderPerf.ts loads to
// time a cold render and a scroll. Note rows, so the first column is a live link like a real vault.
const LARGE_COLS = [
    'title',
    'status',
    'owner',
    'due',
    'pages',
    'rating',
    'area',
    'notes',
]
const LARGE_CONFIG: BaseConfig = {
    declaredProperties: LARGE_COLS,
    view: { type: 'table' },
}
const LARGE_ROWS: Row[] = Array.from({ length: 2000 }, (_, i) => ({
    file: {
        ...EMPTY_FILE,
        name: `row ${i + 1}`,
        basename: `row ${i + 1}`,
        path: `perf/row ${i + 1}.md`,
    },
    note: {
        title: `row ${i + 1}`,
        status: ['todo', 'doing', 'done'][i % 3],
        owner: ['ada', 'grace', 'linus', 'ken'][i % 4],
        due: `2026-${String((i % 12) + 1).padStart(2, '0')}-${String((i % 27) + 1).padStart(2, '0')}`,
        pages: (i * 7) % 900,
        rating: (i % 5) + 1,
        area: ['inbox', 'projects', 'archive'][i % 3],
        notes: `synthetic note number ${i + 1}`,
    },
    formula: {},
}))
// Resolved ONCE at module level: an inline `result={runView(…)}` is a getter in Solid, so every
// `props.result` read in the table re-ran the 2000-row query and the bench timed the story's query,
// not the table.
const LARGE_RESULT = runView(LARGE_CONFIG, LARGE_ROWS)

/** 2000 rows x 8 columns in a fixed-height scroller: the fixture `bench/tableRenderPerf.ts`
 *  measures (render time + scroll fps), so the typed grid's cost on a big table stays a number. */
export const LargeTable: Story = {
    render: () => (
        <div
            data-testid="large-table-scroller"
            style={{ height: '600px', overflow: 'auto' }}
        >
            <TableView
                result={LARGE_RESULT}
                config={LARGE_CONFIG}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        expect(canvasElement.querySelectorAll('tbody tr').length).toBe(2000)
        // the 8 declared columns + the file.name column runView puts first (declaredColumns)
        expect(canvasElement.querySelectorAll('thead th').length).toBe(9)
        // Rows scrolled under the sticky header: its backdrop reaches below the `=` line again, so
        // no row's ink shows through the glyphs.
        const th = canvasElement.querySelector('thead th') as HTMLElement
        const backdrop = th.querySelector('[data-backdrop]') as HTMLElement
        canvasElement.querySelector<HTMLElement>('[data-testid="large-table-scroller"]')!.scrollTop = 45
        await waitFor(() =>
            expect(backdrop.getBoundingClientRect().bottom).toBeGreaterThan(
                th.getBoundingClientRect().bottom + 1,
            ),
        )
    },
}

/** Same dataset grouped by `status` — the ResultGroup shape a grouped table (or kanban) needs. */
export const Grouped: Story = {
    render: () => {
        const view = {
                type: 'table' as const,
                groupBy: { property: 'status' },
            }
        return (
            <TableView
                result={sampleViewResult(undefined, { view })}
                config={sampleBaseConfig({ view })}
            />
        )
    },
    play: async ({ canvasElement }) => {
        // At rest the header's backdrop stops at the `=` line, so the first band's tint starts
        // right under it, like every later band's starts at its own rule.
        const th = canvasElement.querySelector('thead th') as HTMLElement
        const backdrop = th.querySelector('[data-backdrop]') as HTMLElement
        expect(Math.abs(backdrop.getBoundingClientRect().bottom - th.getBoundingClientRect().bottom)).toBeLessThan(0.5)
        // Each group is a band holding `● LABEL // N`, spanning every column.
        const bands = [
            ...canvasElement.querySelectorAll<HTMLElement>('tbody td[colspan]'),
        ]
        expect(bands.length).toBeGreaterThan(1)
        for (const b of bands) expect(b.textContent).toMatch(/\S+\s*\/\/\s*\d+/)
        // A band types top/left/right only — no interior bars, no bottom — and the first band,
        // directly under the header, omits its own top too.
        const edge = (td: HTMLElement, side: string) =>
            td.querySelector(`[data-edges~="${side}"]`)
        for (const b of bands) {
            expect(edge(b, 'left')).toBeTruthy()
            expect(edge(b, 'right')).toBeTruthy()
            expect(edge(b, 'bottom')).toBeNull()
        }
        expect(edge(bands[0]!, 'top')).toBeNull()
        expect(edge(bands[1]!, 'top')).toBeTruthy()
    },
}

// Two rows STORED in a base's own body — `syntheticBaseFile` + an integer `index`, the shape
// `canWriteStoredRow`/`rowId` key off (see rowIdentity.ts) — rather than rows read from
// distinct notes. `mergeRow` in `_baseFixtures.tsx` does not carry `index` through, so this
// builds the rows + config directly and runs them through the real `runView`.
const STORED_CONFIG: BaseConfig = {
    declaredProperties: ['description', 'status'],
    view: { type: 'table' },
}

const STORED_ROWS: Row[] = [
    {
        file: syntheticBaseFile('boards/stored-table.md'),
        note: { description: 'ship the parser', status: 'Todo' },
        formula: {},
        index: 0,
    },
    {
        file: syntheticBaseFile('boards/stored-table.md'),
        note: { description: 'fix the flake', status: 'Doing' },
        formula: {},
        index: 1,
    },
]

/** A row stored in the base's own body has no note of its own — `syntheticBaseFile` gives
 *  every such row the BASE's own path, a write-back handle rather than a destination.
 *  Rendering the title as an anchor to it offered "open the file you already have open"; the
 *  title cell must instead be plain text carrying the row's label. */
export const StoredRows: Story = {
    render: () => (
        <TableView
            result={runView(STORED_CONFIG, STORED_ROWS)}
            config={STORED_CONFIG}
        />
    ),
    play: async ({ canvasElement }) => {
        const titleCell = canvasElement.querySelector('tbody tr:first-child td')
        expect(titleCell).toBeTruthy()
        expect(titleCell!.querySelector('a')).toBeNull()
        expect((titleCell!.textContent ?? '').trim()).toContain(
            'ship the parser',
        )
    },
}

/** With `basePath` set, every cell of an owned row edits IN PLACE: a click turns the cell into
 *  a focused input (the write itself goes through rowWrites' commitMeta — Storybook's fake
 *  transport only acks it, so this proves the editing surface; the round trip is proven against
 *  the real backend). */
export const EditableOwnedRow: Story = {
    render: () => (
        <TableView
            result={runView(STORED_CONFIG, STORED_ROWS)}
            config={STORED_CONFIG}
            basePath="boards/stored-table.md"
        />
    ),
    play: async ({ canvasElement }) => {
        const titleCell = canvasElement.querySelector<HTMLElement>(
            'tbody tr:first-child td',
        )!
        expect((titleCell.textContent ?? '').trim()).toContain(
            'ship the parser',
        )
        titleCell.querySelector<HTMLElement>('button')!.click()
        // `description` is a markdown column, so its editor is a textarea, not an input.
        const field = () =>
            titleCell.querySelector<HTMLInputElement>('input, textarea')
        await waitFor(() => expect(document.activeElement).toBe(field()))
        expect(field()!.value).toBe('ship the parser')
    },
}

/** A note row keeps its title as a link to the note, and its other cells edit in place — no
 *  separate edit button. */
export const EditableNoteRow: Story = {
    render: () => (
        <TableView
            result={sampleViewResult()}
            config={sampleBaseConfig()}
            basePath="projects/tasks.md"
        />
    ),
    play: async ({ canvasElement }) => {
        expect(
            canvasElement.querySelector('button[aria-label="Edit properties"]'),
        ).toBeNull()
        const titleLink = canvasElement.querySelector(
            'tbody tr:first-child td a',
        )
        expect(titleLink).toBeTruthy()
        const second = canvasElement.querySelectorAll<HTMLElement>(
            'tbody tr:first-child td',
        )[1]
        const btn = second.querySelector<HTMLElement>(
            'button[title="Click to edit"]',
        )
        expect(btn).toBeTruthy()
        btn!.click()
        await waitFor(() =>
            expect(document.activeElement).toBe(
                second.querySelector('input, textarea, button'),
            ),
        )
    },
}

// A stored-row table backed by a REAL in-memory row store — a plain transport intercepting
// `/row/update` and re-deriving `runView` from it, the same shape
// `KanbanStoredRows.stories.tsx`'s `StoredRowsDeleteShift` uses — so a boolean toggle or a
// select edit here visibly STICKS (the read-only render changes), not just acks. `done` has no
// declared type: its own value is already a real boolean, which is all `propertyEditKind` needs.
// `status` is declared `select` so its cell opens the type-aware picker instead of a text box.
const EDIT_PATH = 'boards/editable-table.md'
const EDIT_CONFIG: BaseConfig = {
    declaredProperties: ['status', 'done'],
    properties: {
        status: {
            type: { kind: 'select', options: ['Todo', 'Doing', 'Done'] },
        },
    },
    view: { type: 'table' },
}
let editRows: Row[] = [
    {
        file: syntheticBaseFile(EDIT_PATH),
        note: { status: 'Todo', done: false },
        formula: {},
        index: 0,
    },
    {
        file: syntheticBaseFile(EDIT_PATH),
        note: { status: 'Doing', done: true },
        formula: {},
        index: 1,
    },
]

/** Items 1, 2 and 6 for the table: column widths never move while a cell is open (with or
 *  without stored `columnWidths`), a boolean cell flips on one click with no `input` ever
 *  mounted, and the row store is real so the flip is still there after the toggle. */
export const EditableBooleanAndSelect: Story = {
    render: () => {
        const base = fakeTransport()
        const transport: Transport = {
            ...base,
            post: async (path, body) => {
                if (path === '/row/update') {
                    const { index, note } = body as {
                        index: number
                        note: Record<string, unknown>
                    }
                    editRows = editRows.map((r, i) =>
                        i === index ? { ...r, note } : r,
                    )
                    return new Response('ok')
                }
                return base.post(path, body)
            },
        }
        setTransport(transport)

        function Table() {
            const [result, setResult] = createSignal(
                runView(EDIT_CONFIG, editRows),
            )
            return (
                <TableView
                    result={result()}
                    config={EDIT_CONFIG}
                    basePath={EDIT_PATH}
                    onChange={() =>
                        setResult(runView(EDIT_CONFIG, editRows))
                    }
                />
            )
        }
        return <Table />
    },
    play: async ({ canvasElement }) => {
        const ths = () =>
            [...canvasElement.querySelectorAll('thead th')] as HTMLElement[]
        const widths = () => ths().map(th => th.getBoundingClientRect().width)
        const colIndex = (label: string) =>
            ths().findIndex(
                th => (th.textContent ?? '').trim().toLowerCase() === label,
            )
        const statusIdx = colIndex('status')
        const doneIdx = colIndex('done')
        expect(statusIdx).toBeGreaterThanOrEqual(0)
        expect(doneIdx).toBeGreaterThanOrEqual(0)
        const before = widths()

        const firstRowCells = () => [
            ...canvasElement.querySelectorAll<HTMLElement>(
                'tbody tr:first-child td',
            ),
        ]

        // Opening the select cell's (non-boolean) editor must not resize any column.
        firstRowCells()
            [statusIdx]!.querySelector<HTMLElement>('button')!
            .click()
        await waitFor(() =>
            expect(document.activeElement).toBe(
                firstRowCells()[statusIdx]!.querySelector<HTMLElement>('button'),
            ),
        )
        expect(widths()).toEqual(before)

        // The boolean cell: one click flips it, immediately, with no `input` ever appearing —
        // and the flip survives because the row store above is real. A click only ever flips
        // checked <-> unchecked; it never clears the value.
        const boolBtn = () =>
            firstRowCells()[doneIdx]!.querySelector<HTMLElement>('button')!
        // The boolean is the `[ ]` / `[x]` BooleanValue glyph: false is drawn, not blank.
        const checked = () => boolBtn().querySelector('[data-checked]') !== null
        expect(checked()).toBe(false)
        boolBtn().click()
        await waitFor(() => expect(checked()).toBe(true))
        expect(canvasElement.querySelector('input')).toBeNull()
        expect(widths()).toEqual(before)
    },
}

// A `source: tasks` row's `file` is the containing NOTE, not the task — the table is the one
// row view that keeps rendering every row (including task-line rows) even under `mode:
// "tasks"` (see the component's own comment), so it must never route a task-line row into the
// shared note/row editor: that editor would title itself with the note, rename the whole file
// on a title edit, and let `delete` trash it instead of the one task line.
const TASK_LINE_CONFIG: BaseConfig = {
    declaredProperties: ['description', 'status'],
    view: { type: 'table' },
}
const TASK_LINE_ROWS: Row[] = [
    {
        file: {
            ...EMPTY_FILE,
            name: 'tasks',
            basename: 'tasks',
            path: 'tasks.md',
        },
        note: { description: 'ship the parser', line: 5, status: 'todo' },
        formula: {},
    },
]

// A `tags` column across several rows — each row's own value only lists ONE or TWO of the
// board's tags, but the picker must offer every distinct tag the COLUMN holds (arraySiblingsFor
// in TableView.tsx). Regression for the tags-dropdown fix: `siblingValues={() => []}` (the
// previous behaviour) would show row 1's picker with only "alpha" to choose from.
const TAGS_PATH = 'boards/tags-table.md'
const TAGS_CONFIG: BaseConfig = {
    declaredProperties: ['tags'],
    view: { type: 'table' },
}
const TAGS_ROWS: Row[] = [
    {
        file: syntheticBaseFile(TAGS_PATH),
        note: { tags: ['alpha'] },
        formula: {},
        index: 0,
    },
    {
        file: syntheticBaseFile(TAGS_PATH),
        note: { tags: ['beta', 'gamma'] },
        formula: {},
        index: 1,
    },
]

export const TagsColumnListsWholeBoard: Story = {
    render: () => (
        <TableView
            result={runView(TAGS_CONFIG, TAGS_ROWS)}
            config={TAGS_CONFIG}
            basePath={TAGS_PATH}
        />
    ),
    play: async ({ canvasElement }) => {
        const ths = () =>
            [...canvasElement.querySelectorAll('thead th')] as HTMLElement[]
        const colIndex = (label: string) =>
            ths().findIndex(
                th => (th.textContent ?? '').trim().toLowerCase() === label,
            )
        const tagsIdx = colIndex('tags')
        expect(tagsIdx).toBeGreaterThanOrEqual(0)
        const firstRowCells = () => [
            ...canvasElement.querySelectorAll<HTMLElement>(
                'tbody tr:first-child td',
            ),
        ]
        // Row 0's OWN value is only "alpha" — opening its cell and typing `b` must still offer
        // "beta" from row 1.
        firstRowCells()[tagsIdx]!.querySelector<HTMLElement>('button')!.click()
        const view = await tagsFieldView(canvasElement)
        expect(view.state.doc.toString()).toBe('alpha, ')
        typeInto(view, 'b')
        await expectCompletions(['#beta'])
    },
}

// The tags field end to end in a table cell, with a row store that RE-RESOLVES after the write
// the way BaseView does on a version bump — `runView` hands back brand-new row objects.
const PICK_PATH = 'boards/tags-picker.md'
const PICK_CONFIG: BaseConfig = {
    declaredProperties: ['tags'],
    view: { type: 'table' },
}
const pickSeed = (): Row[] => [
    {
        file: syntheticBaseFile(PICK_PATH),
        note: { tags: ['alpha'] },
        formula: {},
        index: 0,
    },
    {
        file: syntheticBaseFile(PICK_PATH),
        note: { tags: ['beta', 'gamma'] },
        formula: {},
        index: 1,
    },
]
let pickRows: Row[] = pickSeed()
let pickResolves = 0

export const TagsTypeAcceptCommit: Story = {
    render: () => {
        pickRows = pickSeed()
        pickResolves = 0
        const base = fakeTransport()
        setTransport({
            ...base,
            post: async (path, body) => {
                if (path === '/row/update') {
                    const { index, note } = body as {
                        index: number
                        note: Record<string, unknown>
                    }
                    pickRows = pickRows.map((r, i) =>
                        i === index ? { ...r, note } : r,
                    )
                    return new Response('ok')
                }
                return base.post(path, body)
            },
        })
        function Table() {
            const [result, setResult] = createSignal(
                runView(PICK_CONFIG, pickRows),
            )
            return (
                <TableView
                    result={result()}
                    config={PICK_CONFIG}
                    basePath={PICK_PATH}
                    onChange={() => {
                        pickResolves++
                        setResult(runView(PICK_CONFIG, pickRows))
                    }}
                />
            )
        }
        return <Table />
    },
    play: async ({ canvasElement }) => {
        const tagsIdx = [
            ...canvasElement.querySelectorAll('thead th'),
        ].findIndex(
            th => (th.textContent ?? '').trim().toLowerCase() === 'tags',
        )
        expect(tagsIdx).toBeGreaterThanOrEqual(0)
        const cell = () =>
            canvasElement.querySelectorAll<HTMLElement>(
                'tbody tr:first-child td',
            )[tagsIdx]!

        await userEvent.click(cell().querySelector('button')!)
        const view = await tagsFieldView(canvasElement)
        // The field reads like the cell's text, caret at the end, ready for the next tag.
        expect(view.state.doc.toString()).toBe('alpha, ')
        expect(view.hasFocus).toBe(true)

        typeInto(view, 'b')
        await expectCompletions(['#beta'])
        pressKey(view, 'Tab')
        typeInto(view, 'g')
        await expectCompletions(['#gamma'])
        pressKey(view, 'Tab')
        await waitFor(() =>
            expect(view.state.doc.toString()).toBe('alpha, beta, gamma, '),
        )
        // Nothing was written while typing — the whole list commits once, on Enter.
        expect(pickResolves).toBe(0)
        pressKey(view, 'Enter')
        await waitFor(() => expect(pickResolves).toBe(1))

        // Closed, the cell reads exactly like the read-only tag style — NOT `alpha,beta,gamma`,
        // which is what a tags column that is the table's FIRST (title) column used to show
        // (renderTitle stringified the array). The value itself is still an array.
        await waitFor(() =>
            expect((cell().textContent ?? '').trim()).toBe('#alpha, #beta, #gamma'),
        )
        expect(cell().querySelector('[data-testid="tags-field"]')).toBeNull()
        expect(pickRows[0]!.note.tags).toEqual(['alpha', 'beta', 'gamma'])
    },
}

export const TaskLineRowContextMenu: Story = {
    render: () => (
        <TableView
            result={runView(TASK_LINE_CONFIG, TASK_LINE_ROWS)}
            config={TASK_LINE_CONFIG}
            basePath="boards/tasks.md"
        />
    ),
    play: async ({ canvasElement }) => {
        const titleCell = canvasElement.querySelector<HTMLElement>(
            'tbody tr:first-child td',
        )!
        // `dispatchEvent` returns false when a handler called preventDefault — i.e. when the
        // row claimed the right-click and opened the editor. A task line must NOT claim it, and
        // that is decided synchronously, so there is nothing to wait for.
        const notClaimed = titleCell.dispatchEvent(
            new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
        )
        expect(notClaimed).toBe(true)
        expect(document.querySelector('[role="dialog"]')).toBeNull()
    },
}

/** Right-click on an owned row opens the row editor (the user's decision — it replaced the
 *  per-row edit button). The editor mounts lazily, so the play waits for the dialog itself. */
export const RightClickOpensRowEditor: Story = {
    render: () => (
        <TableView
            result={runView(STORED_CONFIG, STORED_ROWS)}
            config={STORED_CONFIG}
            basePath="boards/stored-table.md"
        />
    ),
    play: async ({ canvasElement }) => {
        const cell = canvasElement.querySelector<HTMLElement>(
            'tbody tr:first-child td',
        )!
        const claimed = !cell.dispatchEvent(
            new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
        )
        expect(claimed).toBe(true)
        await waitFor(() =>
            expect(document.querySelector('[role="dialog"]')).toBeTruthy(),
        )
        // The editor opens with the title field focused; its first Escape cancels the field
        // (CardEditModal), the second closes the editor.
        await userEvent.keyboard('{Escape}')
        await userEvent.keyboard('{Escape}')
        await waitFor(() =>
            expect(document.querySelector('[role="dialog"]')).toBeNull(),
        )
    },
}

// A habit tracker over REAL day notes: one row per day, one checkbox column per habit, and an
// in-memory note store behind `/set-property` + `/delete-property`, so each click visibly sticks
// and the frontmatter under the table shows exactly what the note on disk now holds. A habit
// nobody has logged yet is ABSENT from the note, and its cell is an unchecked `[ ]`.
const HABITS = ['meditate', 'read', 'workout']
const HABIT_CONFIG: BaseConfig = {
    declaredProperties: HABITS,
    properties: Object.fromEntries(HABITS.map(h => [h, { type: { kind: 'boolean' } }])),
    view: { type: 'table' },
}
const dayRow = (date: string, note: Record<string, unknown>): Row => ({
    file: {
        ...syntheticBaseFile(`days/${date}.md`),
        folder: 'days',
        name: date,
        basename: date,
    },
    note: { date, ...note },
    formula: {},
})

/** Click a habit cell three times: `[ ]` (not logged) → `[x]` (done) → `[ ]` (missed) → `[x]`,
 *  and the note's frontmatter below follows: `true`, `false`, `true`. A blank cell is never a
 *  `—`, and a click never clears the value. */
export const HabitTableCheckboxes: Story = {
    render: () => {
        const [notes, setNotes] = createSignal<Row[]>([
            dayRow('2026-11-10', { meditate: true, read: false, workout: true }),
            dayRow('2026-11-11', { meditate: true }),
            dayRow('2026-11-12', {}),
        ])
        const write = (path: string, edit: (n: Record<string, unknown>) => void) =>
            setNotes(rows =>
                rows.map(r => {
                    if (r.file.path !== path) return r
                    const note = { ...r.note }
                    edit(note)
                    return { ...r, note }
                }),
            )
        const base = fakeTransport()
        setTransport({
            ...base,
            post: async (path, body) => {
                const b = body as { path: string; key: string; value?: unknown }
                if (path === '/set-property') {
                    write(b.path, n => (n[b.key] = b.value))
                    return new Response('ok')
                }
                if (path === '/delete-property') {
                    write(b.path, n => delete n[b.key])
                    return new Response('ok')
                }
                return base.post(path, body)
            },
        })
        return (
            <div style={{ display: 'grid', gap: '16px', width: '420px' }}>
                <TableView
                    result={runView(HABIT_CONFIG, notes())}
                    config={HABIT_CONFIG}
                    basePath="habits.base.jsonl"
                />
                <div data-testid="frontmatter">
                    {notes().map(r => (
                        <div style={{ 'margin-bottom': '8px' }}>
                            <Text as="p" tone="muted">{`${r.file.path}`}</Text>
                            {HABITS.filter(h => h in r.note).map(h => (
                                <Text as="p">{`${h}: ${String(r.note[h])}`}</Text>
                            ))}
                            {HABITS.some(h => h in r.note) ? null : (
                                <Text as="p" tone="faint">no habits logged</Text>
                            )}
                        </div>
                    ))}
                </div>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const ths = [...canvasElement.querySelectorAll('thead th')] as HTMLElement[]
        const col = ths.findIndex(th => (th.textContent ?? '').trim() === 'read')
        // Last row: 2026-11-12, nothing logged yet.
        const cell = () =>
            canvasElement.querySelectorAll<HTMLElement>('tbody tr:last-child td')[col]!
        const glyph = () => (cell().textContent ?? '').trim()
        const state = () => cell().querySelector('[aria-label]')?.getAttribute('aria-label')
        const disk = () => canvasElement.querySelector('[data-testid="frontmatter"]')!.textContent ?? ''
        const lastNote = () => disk().split('days/2026-11-12.md')[1] ?? ''
        expect(glyph()).not.toBe('—')
        expect(state()).toBe('no')
        expect(lastNote()).not.toContain('read')
        cell().querySelector<HTMLElement>('button')!.click()
        await waitFor(() => expect(lastNote()).toContain('read: true'))
        expect(state()).toBe('yes')
        cell().querySelector<HTMLElement>('button')!.click()
        await waitFor(() => expect(lastNote()).toContain('read: false'))
        expect(state()).toBe('no')
        cell().querySelector<HTMLElement>('button')!.click()
        await waitFor(() => expect(lastNote()).toContain('read: true'))
        expect(state()).toBe('yes')
    },
}

/** A zero-row base is never a blank pane: the header stays and the `no matches` line sits
 *  directly under it, starting at a cell's text inset. */
export const Empty: Story = {
    render: () => (
        <TableView
            result={runView(STORED_CONFIG, [])}
            config={STORED_CONFIG}
        />
    ),
    play: async ({ canvasElement }) => {
        const empty = canvasElement.querySelector<HTMLElement>('[data-testid="query-empty"]')!
        expect(empty.textContent).toBe('no matches')
        // Directly under the header, never overlapping it.
        const head = canvasElement.querySelector('thead')!.getBoundingClientRect()
        const line = empty.getBoundingClientRect()
        expect(line.top).toBeGreaterThanOrEqual(head.bottom - 1)
        expect(line.top - head.bottom).toBeLessThan(24)
        expect(canvasElement.querySelectorAll('tbody tr').length).toBe(0)
        // The table and its empty state share ONE root element.
        const table = canvasElement.querySelector('table')!
        expect(table.parentElement).toBe(empty.parentElement)
        expect(table.parentElement!.children.length).toBe(2)
    },
}

// A tasks-mode table over REAL state: the toggle and status handlers write into a signal and the
// result is re-resolved from it, the way BaseView re-resolves after a task write.
const TASKS_CONFIG: BaseConfig = {
    declaredProperties: ['description', 'status', 'due'],
    view: { type: 'table' },
}
const taskRow = (line: number, description: string, status: string, due: string): Row => ({
    file: { ...EMPTY_FILE, name: 'tasks', basename: 'tasks', path: 'tasks.md' },
    note: { description, line, status, due, raw: description },
    formula: {},
})

/** Tasks mode: the `status` column is a live checkbox (click toggles, right-click sets a
 *  status) and a past-due `due` cell paints in the danger colour. */
export const TasksMode: Story = {
    render: () => {
        const [rows, setRows] = createSignal<Row[]>([
            taskRow(1, 'ship the parser', 'todo', '2020-01-01'),
            taskRow(2, 'fix the flake', 'todo', '2999-01-01'),
        ])
        const setStatus = (row: Row, status: string) =>
            setRows(rs =>
                rs.map(r =>
                    r.note.line === row.note.line
                        ? { ...r, note: { ...r.note, status } }
                        : r,
                ),
            )
        return (
            <TableView
                mode="tasks"
                result={runView(TASKS_CONFIG, rows())}
                config={TASKS_CONFIG}
                onToggle={row =>
                    setStatus(row, row.note.status === 'done' ? 'todo' : 'done')
                }
                onSetStatus={row => setStatus(row, 'in-progress')}
            />
        )
    },
    play: async ({ canvasElement }) => {
        const boxes = () =>
            [...canvasElement.querySelectorAll<HTMLElement>('[role="checkbox"]')]
        expect(boxes().length).toBe(2)
        // The overdue `due` (2020) is danger-coloured; the future one is not. Checked before the
        // toggle below, because a done task is no longer overdue.
        const dueIdx = [...canvasElement.querySelectorAll('thead th')].findIndex(
            th => (th.textContent ?? '').trim().toLowerCase() === 'due',
        )
        const dueCells = [
            ...canvasElement.querySelectorAll<HTMLElement>(
                `tbody td:nth-child(${dueIdx + 1})`,
            ),
        ]
        expect(getComputedStyle(dueCells[0]).color).not.toBe(
            getComputedStyle(dueCells[1]).color,
        )
        expect(boxes()[0].getAttribute('aria-checked')).toBe('false')
        await userEvent.click(boxes()[0])
        await waitFor(() =>
            expect(boxes()[0].getAttribute('aria-checked')).toBe('true'),
        )
        expect(boxes()[1].getAttribute('aria-checked')).toBe('false')
        boxes()[1].dispatchEvent(
            new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
        )
        await waitFor(() =>
            expect(boxes()[1].getAttribute('aria-checked')).toBe('mixed'),
        )
    },
}

/** Column resize and reorder against REAL width and order state: dragging a header's right edge
 *  widens that column (and reports the new widths), dragging a header body onto another moves it. */
export const ResizeAndReorder: Story = {
    render: () => {
        const [order, setOrder] = createSignal<string[] | null>(null)
        const [widths, setWidths] = createSignal<Record<string, number>>({})
        const base = sampleViewResult()
        return (
            // Scrolls sideways rather than widening the page: a resize legitimately makes the
            // table wider than its frame.
            <div style={{ 'overflow-x': 'auto' }}>
                <TableView
                    result={{ ...base, columns: order() ?? base.columns }}
                    config={sampleBaseConfig()}
                    widths={widths()}
                    onWidthsChange={setWidths}
                    onReorder={setOrder}
                />
                <p data-testid="widths-log">{JSON.stringify(widths())}</p>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const ths = () =>
            [...canvasElement.querySelectorAll<HTMLElement>('thead th')]
        const label = (th: HTMLElement) => (th.textContent ?? '').trim()
        const ptr = (type: string, x: number, target: EventTarget) =>
            target.dispatchEvent(
                new PointerEvent(type, {
                    bubbles: true,
                    cancelable: true,
                    pointerId: 1,
                    button: 0,
                    clientX: x,
                    clientY: 5,
                }),
            )
        // Resize: press inside the second header's right-edge zone, drag 40px left (narrower, so the
        // finished table still fits the frame).
        const r1 = ths()[1].getBoundingClientRect()
        const before = r1.width
        ptr('pointerdown', r1.right - 3, ths()[1])
        ptr('pointermove', r1.right - 43, window)
        ptr('pointerup', r1.right - 43, window)
        await waitFor(() =>
            expect(ths()[1].getBoundingClientRect().width).toBeCloseTo(before - 40, -1),
        )
        expect(
            canvasElement.querySelector('[data-testid="widths-log"]')!.textContent,
        ).not.toBe('{}')

        // Reorder: press the third header's body, release over the first.
        const labels = ths().map(label)
        const r0 = ths()[0].getBoundingClientRect()
        const r2 = ths()[2].getBoundingClientRect()
        ptr('pointerdown', (r2.left + r2.right) / 2, ths()[2])
        ptr('pointermove', (r0.left + r0.right) / 2, window)
        ptr('pointerup', (r0.left + r0.right) / 2, window)
        await waitFor(() => expect(label(ths()[0])).toBe(labels[2]))
        expect(ths().map(label).slice(1, 3)).toEqual([labels[0], labels[1]])
    },
}
