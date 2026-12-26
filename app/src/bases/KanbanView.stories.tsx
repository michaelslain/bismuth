// Visual spec for <KanbanView> — the Trello-style board renderer. Exercises `sampleViewResult`
// end to end: real rows, run through the real query engine (core/src/bases/query.ts `runView`)
// with a `groupBy`, rendered by the real KanbanView component. `onChange` is a required prop
// (fired after a write); a no-op here since nothing in these stories persists.
//
// Board rendering, column colour/palette and moving a card without a drag — column add/rename/delete/reorder lives in
// KanbanColumns.stories.tsx, own-rows/row-write behaviour in KanbanStoredRows.stories.tsx.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { onCleanup } from 'solid-js'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import { KanbanView } from './KanbanView'
import {
    SAMPLE_ROWS,
    sampleBaseConfig,
    sampleViewResult,
} from '../ui/_baseFixtures'
import { BaseView } from './BaseView'
import { setTransport } from '../api'
import { disarmFakeServerVersion, fakeTransport } from '../ui/_fakeTransport'
import { kanbanView } from '../ui/_kanbanProbes'
import { spiedTransport } from '../ui/_kanbanSpiedTransport'
import {
    BIG_COLUMNS,
    bigRoadmapRows,
    ROADMAP_PATH,
    roadmapBase,
    roadmapBaseText,
} from '../ui/_roadmapBoard'
import { cardFoldKey, setCardFolded } from './cardFold'
import { runView } from '../../../core/src/bases/query'

const meta = {
    title: 'Bases/KanbanView',
    component: KanbanView,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof KanbanView>

export default meta
type Story = StoryObj<typeof meta>

// The ColorChip labels each palette entry by its token (`var(--graph-1)` reads `graph-1`).
const PALETTE_NAMES = [0, 1, 2, 3, 4].map(n => `graph-${n}`)

const noop = () => {}

/** Every column's card list (`[data-kbcol]`'s last child) must not overflow when its cards fit —
 *  a list whose scrollHeight exceeds its clientHeight paints a scrollbar with nothing to scroll.
 *  Round-2 item 8: the trailing collapsed drop placeholder's negative margin-bottom made a
 *  read-only two-card column measure 200 vs 193. */
async function expectNoPhantomScroll(canvasElement: HTMLElement) {
    await waitFor(() =>
        expect(
            canvasElement.querySelectorAll('[data-kbcol]').length,
        ).toBeGreaterThan(0),
    )
    const lists = [
        ...canvasElement.querySelectorAll<HTMLElement>('[data-kbcol]'),
    ].map(col => col.lastElementChild as HTMLElement)
    for (const list of lists) {
        expect(list.scrollHeight).toBeLessThanOrEqual(list.clientHeight)
        expect(list.scrollWidth).toBeLessThanOrEqual(list.clientWidth)
    }
}

/** Grouped by `status` (required for kanban — without a `groupBy` the view renders a hint
 *  instead of a board) with `order` set so each card shows its `priority`/`tags` meta chips.
 *  No `basePath` -> read-only board (no drag/add composer, and no header `[✎][🗑]` — there is
 *  nothing it could write to), matching an embedded ```query kanban. */
export const Default: Story = {
    render: () => {
        const view = kanbanView()
        return (
            <KanbanView
                result={sampleViewResult(undefined, { view })}
                config={sampleBaseConfig({ view })}
                onChange={noop}
            />
        )
    },
    play: async ({ canvasElement }) => {
        await expectNoPhantomScroll(canvasElement)
    },
}

/** No rows and no pinned columns: the board says so, centred, instead of painting a blank lane.
 *  Read-only here (no `basePath`), so there is no add-column ghost beside it. */
export const Empty: Story = {
    render: () => {
        const view = kanbanView()
        return (
            <div style={{ height: '320px', display: 'flex', 'flex-direction': 'column' }}>
                <KanbanView
                    result={sampleViewResult([], { view })}
                    config={sampleBaseConfig({ view })}
                    onChange={noop}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        await waitFor(() =>
            expect(
                canvasElement.querySelector('[data-testid="query-empty"]')?.textContent,
            ).toBe('no matches'),
        )
        expect(canvasElement.querySelectorAll('[data-kbcol]').length).toBe(0)
    },
}

/** A `basePath` makes the board editable (per-column "+" add-card composer, draggable cards/
 *  headers) and `columns` pins declared column keys as visible even when empty — "Blocked" has
 *  no cards here but stays on the board. */
export const EditableWithPinnedColumns: Story = {
    render: () => {
        const view = kanbanView({
            groupOrder: ['Todo', 'Doing', 'Blocked', 'Done'],
        })
        return (
            <KanbanView
                result={sampleViewResult(undefined, { view })}
                config={sampleBaseConfig({ view })}
                basePath="stories/kanban-demo.md"
                onChange={noop}
            />
        )
    },
}

/** Hovering a column reveals its header's rename pencil and `[x]` delete (every column except
 *  the no-value "(empty)" lane) without moving the name, and clear of it at the header's right
 *  edge. The header carries no card count. The hover
 *  is the whole column, not just the header strip. `userEvent.hover` is synthetic (CSS `:hover`
 *  never sees it), so this exercises the `data-hover` half of the reveal; the `:hover` half was
 *  proven with real CDP pointer moves (round-2 item 9). */
const TRY_PATH = 'stories/kanban-try.md'
const TRY_BODY = [
    '---',
    'type: base',
    'view: kanban',
    'groupBy: status',
    'order: [priority, tags]',
    'columns: [Todo, Doing, Blocked, Done]',
    '---',
    '',
].join('\n')

export const HeaderActionsOnHover: Story = {
    // A real BaseView over a stateful fake store (the gallery's): rename, delete and Undo all
    // write, the version bumps, the board refetches — so trying the buttons by hand works.
    render: () => {
        setTransport(
            fakeTransport({
                rows: JSON.parse(JSON.stringify(SAMPLE_ROWS)),
                versioned: true,
                files: { [TRY_PATH]: TRY_BODY },
            }),
        )
        onCleanup(disarmFakeServerVersion)
        return (
            <div
                style={{
                    height: '520px',
                    display: 'flex',
                    'flex-direction': 'column',
                }}
            >
                <BaseView path={TRY_PATH} body={TRY_BODY} />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const col = await waitFor(() => {
            const el = canvasElement.querySelector<HTMLElement>(
                '[data-kbcol="Blocked"]',
            )
            expect(el).not.toBeNull()
            return el!
        })
        // Measure after the UI font lands — a late font swap re-measures the name.
        await document.fonts.ready
        // Four columns, four colours: the auto-coloured Blocked steps past the swatches the named
        // Todo / Doing / Done columns own instead of repeating Doing's teal.
        const resolved = ['Todo', 'Doing', 'Blocked', 'Done'].map(name => {
            const column = canvasElement.querySelector<HTMLElement>(
                `[data-kbcol="${name}"]`,
            )!
            const probe = document.createElement('i')
            probe.style.background = 'var(--kb-col-color)'
            column.appendChild(probe)
            const color = getComputedStyle(probe).backgroundColor
            probe.remove()
            return color
        })
        expect(new Set(resolved).size).toBe(4)
        const header = col.firstElementChild as HTMLElement
        const bar = within(col).getByRole('toolbar', { name: 'Column actions' })
        const name = within(header).getByText('Blocked')
        const rect = (el: Element) => el.getBoundingClientRect()

        // At rest: the bar is hidden, and the header shows no `// N` card count.
        expect(getComputedStyle(bar).opacity).toBe('0')
        expect(header.textContent).not.toContain('//')
        const nameLeft = rect(name).left

        await userEvent.hover(col)
        await waitFor(() => expect(getComputedStyle(bar).opacity).toBe('1'))
        expect(getComputedStyle(bar).pointerEvents).toBe('auto')
        expect(getComputedStyle(bar).visibility).toBe('visible')
        const rename = within(bar).getByLabelText('Rename column')
        const del = within(bar).getByLabelText('Delete column')
        for (const b of [rename, del]) {
            expect(rect(b).width).toBeGreaterThan(0)
            expect(rect(b).height).toBeGreaterThan(0)
        }
        // Revealing it moved nothing, and it sits clear of the name.
        expect(Math.abs(rect(name).left - nameLeft)).toBeLessThan(0.5)
        expect(rect(bar).left).toBeGreaterThanOrEqual(rect(name).right)

        await userEvent.unhover(col)
        await waitFor(() => expect(getComputedStyle(bar).opacity).toBe('0'))

        // A non-empty column offers BOTH rename and delete (round-3 item 3 — deleting it clears
        // the grouping value off its cards instead of refusing).
        const todo = canvasElement.querySelector<HTMLElement>(
            '[data-kbcol="Todo"]',
        )!
        await userEvent.hover(todo)
        const todoBar = within(todo).getByRole('toolbar', {
            name: 'Column actions',
        })
        await waitFor(() => expect(getComputedStyle(todoBar).opacity).toBe('1'))
        expect(within(todoBar).queryByLabelText('Delete column')).not.toBeNull()
        await userEvent.unhover(todo)
        await waitFor(() => expect(getComputedStyle(todoBar).opacity).toBe('0'))
        await expectNoPhantomScroll(canvasElement)
    },
}

/** No `groupBy` on the view — the board falls back to a `Callout` hint instead of columns.
 *  Asserted rather than left to a screenshot: the hint's copy renders, proving the fallback path
 *  is the real `Callout` component (its module class) and not a bare div. */
export const NoGroupBy: Story = {
    render: () => {
        const view = { type: 'kanban' as const }
        return (
            <KanbanView
                result={sampleViewResult(undefined, { view })}
                config={sampleBaseConfig({ view })}
                onChange={noop}
            />
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const hint = await canvas.findByText(/needs a "group by" property/)
        expect(hint.closest('[class*="callout"]')).not.toBeNull()
    },
}

// Captured by ColorPickerPickAndDismiss's render() and read back in its play().
let colorPickerPickAndDismissCalls: { path: string; body: unknown }[] = []

/** The column colour picker — `ui/ColorChip`: a swatch laid over the header's StatusDot opens a
 *  palette popover that is PORTALED (not a descendant of `canvasElement`), so queries for it go
 *  through `body`, not `canvas`. It lists an `auto` entry plus the five graph colours, each
 *  labelled by its token (`graph-1`). Needs `basePath` (`editable()`) for the trigger to exist.
 *  The first column ("Doing" — the data's own first-seen status value, no `groupOrder` pins it)
 *  has no override set, so no swatch shows the `selected` ring — only `auto` reads pressed.
 *
 *  play() proves: the panel opens anchored BELOW its trigger and stays open — this story's
 *  baseline shot IS the open panel. Picking and dismissing is ColorPickerPickAndDismiss below. */
export const ColorPickerOpen: Story = {
    render: () => {
        const view = kanbanView()
        setTransport(fakeTransport())
        return (
            <KanbanView
                result={sampleViewResult(undefined, { view })}
                config={sampleBaseConfig({ view })}
                basePath="stories/kanban-demo.md"
                onChange={noop}
            />
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const body = within(canvasElement.ownerDocument.body)
        const dot = canvas.getAllByLabelText('Choose colour')[0]!

        await userEvent.click(dot)
        const panel = await body.findByTestId('category-palette')
        // The panel fades in (--dur): visible once that first frame has passed.
        await waitFor(() => expect(panel).toBeVisible())
        // Anchored BELOW the trigger: the panel's top sits at/after the trigger's own bottom
        // edge — never overlapping or above it.
        const dotRect = dot.getBoundingClientRect()
        const panelRect = panel.getBoundingClientRect()
        expect(panelRect.top).toBeGreaterThanOrEqual(dotRect.bottom)

        const auto = await body.findByRole('button', { name: 'auto' })
        await waitFor(() => expect(auto).toBeVisible())
        expect(auto).toHaveAttribute('aria-pressed', 'true')
        const swatches = PALETTE_NAMES.map(name => {
            const el = body.getByRole('button', { name })
            expect(el).toBeVisible()
            expect(el).toHaveAttribute('title', name)
            return el
        })
        expect(swatches.length).toBe(5)
    },
}

/** Same board as ColorPickerOpen, but its play() carries the picker through to closed: picking
 *  a swatch calls the real column-colour setter (`api.setProperty` → POST `/set-property`,
 *  `groupColors`) and closes the popover, then reopening and pressing Escape dismisses it too
 *  (AnchoredPopover's own window keydown listener, not a handler KanbanView owns). Its baseline
 *  shot shows no picker — that is the point of this story, as opposed to ColorPickerOpen's. */
export const ColorPickerPickAndDismiss: Story = {
    render: () => {
        const view = kanbanView()
        const { transport, calls } = spiedTransport()
        colorPickerPickAndDismissCalls = calls
        setTransport(transport)
        return (
            <KanbanView
                result={sampleViewResult(undefined, { view })}
                config={sampleBaseConfig({ view })}
                basePath="stories/kanban-demo.md"
                onChange={noop}
            />
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const body = within(canvasElement.ownerDocument.body)
        const dot = canvas.getAllByLabelText('Choose colour')[0]!

        await userEvent.click(dot)
        await body.findByTestId('category-palette')
        const violet = body.getByRole('button', { name: 'graph-1' })

        // Picking a swatch calls the real setter and closes the popover. The first column here
        // (no explicit `groupOrder`) is "Doing" — the data's own first-seen status value, not
        // alphabetical or declaration order (ColorPickerOpenThirdColumn below pins order via
        // `groupOrder` instead, which is why that one CAN name its column).
        await userEvent.click(violet)
        expect(colorPickerPickAndDismissCalls).toContainEqual({
            path: '/set-property',
            body: {
                path: 'stories/kanban-demo.md',
                key: 'groupColors',
                value: { Doing: 'var(--graph-1)' },
            },
        })
        await waitFor(() =>
            expect(body.queryByTestId('category-palette')).toBeNull(),
        )

        // Escape dismisses it too (AnchoredPopover's own window keydown listener).
        await userEvent.click(dot)
        await body.findByTestId('category-palette')
        await userEvent.keyboard('{Escape}')
        await waitFor(() =>
            expect(body.queryByTestId('category-palette')).toBeNull(),
        )
    },
}

/** Same board, opened on the THIRD column ("Done") instead of the first — proves the popover
 *  anchors to the column it belongs to, not always the leftmost one. "Done" also matches a
 *  known status color (STATUS_COLOR), so no override is set yet none of the five swatches is
 *  "selected" either — that color didn't come from this palette. */
export const ColorPickerOpenThirdColumn: Story = {
    render: () => {
        const view = kanbanView({ groupOrder: ['Todo', 'Doing', 'Done'] })
        return (
            <KanbanView
                result={sampleViewResult(undefined, { view })}
                config={sampleBaseConfig({ view })}
                basePath="stories/kanban-demo.md"
                onChange={noop}
            />
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const body = within(canvasElement.ownerDocument.body)
        const dots = canvas.getAllByLabelText('Choose colour')
        expect(dots.length).toBeGreaterThanOrEqual(3)
        await userEvent.click(dots[2]!)
        const auto = await body.findByRole('button', { name: 'auto' })
        await waitFor(() => expect(auto).toBeVisible())
    },
}

// 12 rows, all in "Todo" — the column itself grows taller than the board, so it scrolls its OWN `.kanbanCards` instead
// of the header moving (see KanbanView.module.css's `.kanbanCards` comment).
const MANY_CARDS_ROWS = Array.from({ length: 12 }, () => ({
    note: { status: 'Todo', priority: 1, tags: [] as string[] },
}))

/** A column with 12+ cards: the column scrolls internally
 *  rather than growing past the board's own height. The host caps the board's height the way an
 *  editor pane does: without a cap the board grows to its tallest column and nothing ever
 *  overflows — this story's scroll assertion used to pass only on the 7px phantom overflow the
 *  trailing drop placeholder caused (round-2 item 8), not on real overflow. */
export const ManyCardsInOneColumn: Story = {
    render: () => {
        const view = kanbanView()
        return (
            <div
                style={{
                    height: '420px',
                    display: 'flex',
                    'flex-direction': 'column',
                }}
            >
                <KanbanView
                    result={sampleViewResult(MANY_CARDS_ROWS, { view })}
                    config={sampleBaseConfig({ view })}
                    onChange={noop}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const col = canvasElement.querySelector<HTMLElement>(
            '[data-kbcol="Todo"]',
        )!
        expect(col.firstElementChild!.textContent).not.toContain('//')
        const cardsEl = col.querySelector<HTMLElement>(
            '[class*="kanbanCards"]',
        )!
        expect(cardsEl.scrollHeight).toBeGreaterThan(cardsEl.clientHeight)
        expect(canvas.getAllByTestId('kanban-card').length).toBe(
            MANY_CARDS_ROWS.length,
        )
    },
}

/** A tasks-mode board (`mode: tasks`) grouped by status: each card's face is a TaskRow with no
 *  checkbox, since the lane already names the status, and the card is the same typed box as a
 *  note card. Run through the real BaseView with a stored tasks base. */
export const TasksBoard: Story = {
    render: () => {
        const path = 'boards/tasks-board.md'
        const body =
            '---\ntype: base\nmode: tasks\nview: kanban\ngroupBy: status\n' +
            'order:\n  - description\n  - status\n---\n\n' +
            '- description: ship the parser\n  status: todo\n' +
            '- description: fix the flake\n  status: todo\n' +
            '- description: write the docs\n  status: in-progress\n'
        setTransport(fakeTransport({ files: { [path]: body } }))
        return <BaseView path={path} body={body} />
    },
    play: async ({ canvasElement }) => {
        await waitFor(() =>
            expect(
                canvasElement.querySelectorAll('[data-testid="kanban-card"]'),
            ).toHaveLength(3),
        )
        for (const card of canvasElement.querySelectorAll<HTMLElement>(
            '[data-testid="kanban-card"]',
        )) {
            expect(getComputedStyle(card).borderTopStyle).toBe('none')
            expect(
                card.querySelector('[data-edges="top right bottom left"]'),
            ).not.toBeNull()
            // A kanban card's status is its lane: no checkbox.
            expect(card.querySelector('[role="checkbox"]')).toBeNull()
        }
    },
}

/** The Roadmap board: rows stored in one `.base.jsonl`, each a ticket with an id, a mode, a
 *  branch, a long `about` sentence and markdown `why` and `items`. The board the user opens daily;
 *  every card folds from the triangle left of its title, and tapping a card opens its editor. */
export const RoadmapBoard: Story = {
    render: () => {
        const { config, rows } = roadmapBase()
        // One card starts folded, so the board shows both states.
        setCardFolded(cardFoldKey(ROADMAP_PATH, 'cmd+f falls back to ai'), true)
        return (
            <KanbanView
                result={runView(config, rows)}
                {...{ config }}
                basePath={ROADMAP_PATH}
                ownsRows
                onChange={noop}
            />
        )
    },
    play: async ({ canvasElement }) => {
        await waitFor(() =>
            expect(canvasElement.querySelectorAll('.cm-editor').length).toBeGreaterThan(0),
        )
        expect(canvasElement.querySelector('input[type="checkbox"]')).toBeNull()
    },
}

/** Four hundred tickets over eight lanes, more than fit the window either way: scroll it sideways,
 *  scroll a lane, drag a card, tap one to edit it. Writes land and the board refetches, as in the
 *  app. `bench/kanbanScroll.ts` times this story. */
export const BigBoard: Story = {
    parameters: { layout: 'fullscreen' },
    render: () => {
        const body = roadmapBaseText(bigRoadmapRows(400), BIG_COLUMNS)
        setTransport(
            fakeTransport({ versioned: true, files: { [ROADMAP_PATH]: body } }),
        )
        onCleanup(disarmFakeServerVersion)
        return (
            <div
                style={{
                    height: '100vh',
                    display: 'flex',
                    'flex-direction': 'column',
                }}
            >
                <BaseView path={ROADMAP_PATH} {...{ body }} />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        await waitFor(() =>
            expect(canvasElement.querySelectorAll('[data-kbcol]')).toHaveLength(
                BIG_COLUMNS.length,
            ),
        )
    },
}

/** A board of notes grouped by status, over a stateful fake store, so a move writes the card's
 *  status and order and the board refetches, as in the app. */
const MOVE_PATH = 'stories/kanban-move.md'
const MOVE_BODY = [
    '---',
    'type: base',
    'source: notes',
    'view: kanban',
    'groupBy: status',
    'order: [priority, tags]',
    'columns: [Todo, Doing, Blocked, Done]',
    '---',
    '',
].join('\n')
const tryBoard = () => {
    setTransport(
        fakeTransport({
            rows: JSON.parse(JSON.stringify(SAMPLE_ROWS)),
            versioned: true,
            files: { [MOVE_PATH]: MOVE_BODY },
        }),
    )
    onCleanup(disarmFakeServerVersion)
    return (
        <div
            style={{
                height: '520px',
                display: 'flex',
                'flex-direction': 'column',
            }}
        >
            <BaseView path={MOVE_PATH} body={MOVE_BODY} />
        </div>
    )
}

/** The face of the card titled `title`, wherever it sits. */
const faceOf = (root: HTMLElement, title: string) =>
    waitFor(() => {
        const face = within(root)
            .getByText(title)
            .closest<HTMLElement>('[data-kbface]')
        expect(face).not.toBeNull()
        return face!
    })
/** The column key a card's face sits in. */
const columnOf = (face: HTMLElement) =>
    face.closest<HTMLElement>('[data-kbcol]')?.dataset.kbcol
/** A card face's title: its first edit target. */
const faceTitle = (el: Element | null) =>
    el?.querySelector('[data-edit-target]')?.textContent?.trim()
const titlesIn = (root: HTMLElement, col: string) =>
    [
        ...root.querySelectorAll<HTMLElement>(
            `[data-kbcol="${col}"] [data-kbface]`,
        ),
    ].map(faceTitle)

/** A card changes column from its edit modal: right-click it, pick a column in the **status**
 *  field under the title, press **done**. The modal no longer says the board declares no editable
 *  properties: the board's own column is the card's first field. Ends with the modal open again
 *  on the moved card, to try another pick. */
export const MoveFromCardDialog: Story = {
    render: tryBoard,
    play: async ({ canvasElement }) => {
        const body = within(document.body)
        let face = await faceOf(canvasElement, 'Draft the roadmap')
        expect(columnOf(face)).toBe('Todo')
        const openDialog = (el: HTMLElement) =>
            el.dispatchEvent(
                new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
            )
        openDialog(face)
        const field = await body.findByText('status')
        const trigger = await waitFor(() => {
            const el = document.querySelector<HTMLElement>(
                '[role="dialog"] [data-select-trigger]',
            )
            expect(el).not.toBeNull()
            return el!
        })
        expect(field).toBeTruthy()
        expect(trigger.textContent).toContain('Todo')
        expect(document.body.textContent).not.toContain(
            'declares no editable properties',
        )
        await userEvent.click(trigger)
        // The popover's row, not the column header or the trigger's own label.
        const option = await waitFor(() => {
            const el = body
                .getAllByText('Blocked')
                .find(
                    e =>
                        !e.closest('[data-kbcol]') &&
                        !e.closest('[data-select-trigger]'),
                )
            expect(el).toBeDefined()
            return el!
        })
        await userEvent.click(option)
        expect(trigger.textContent).toContain('Blocked')
        // Nothing moves until the modal closes.
        expect(columnOf(face)).toBe('Todo')
        await userEvent.click(body.getByText('done'))
        await waitFor(() =>
            expect(titlesIn(canvasElement, 'Blocked')).toContain(
                'Draft the roadmap',
            ),
        )
        face = await faceOf(canvasElement, 'Draft the roadmap')
        await waitFor(() => expect(document.activeElement).toBe(face))
        openDialog(face)
        await waitFor(() =>
            expect(
                document.querySelector('[role="dialog"] [data-select-trigger]')
                    ?.textContent,
            ).toContain('Blocked'),
        )
    },
}

/** Picking a card's column and then renaming it in one dialog keeps both: the move waits for
 *  the rename to land, then moves the card under its new name. Ends with "Draft the plan" in
 *  **Done**. */
export const RenameAndMoveFromCardDialog: Story = {
    render: tryBoard,
    play: async ({ canvasElement }) => {
        const body = within(document.body)
        const face = await faceOf(canvasElement, 'Draft the roadmap')
        face.dispatchEvent(
            new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
        )
        const input = await waitFor(() => {
            const el = document.querySelector<HTMLInputElement>(
                '[role="dialog"] input',
            )
            expect(el).not.toBeNull()
            return el!
        })
        const trigger = document.querySelector<HTMLElement>(
            '[role="dialog"] [data-select-trigger]',
        )!
        await userEvent.click(trigger)
        const option = await waitFor(() => {
            const el = body
                .getAllByText('Done')
                .find(
                    e =>
                        !e.closest('[data-kbcol]') &&
                        !e.closest('[data-select-trigger]'),
                )
            expect(el).toBeDefined()
            return el!
        })
        await userEvent.click(option)
        await userEvent.clear(input)
        await userEvent.type(input, 'Draft the plan')
        await userEvent.click(body.getByText('done'))
        await waitFor(
            () => {
                expect(titlesIn(canvasElement, 'Done')).toContain(
                    'Draft the plan',
                )
                expect(titlesIn(canvasElement, 'Todo')).not.toContain(
                    'Draft the plan',
                )
            },
            { timeout: 4000 },
        )
        const all = ['Todo', 'Doing', 'Blocked', 'Done'].flatMap(c =>
            titlesIn(canvasElement, c),
        )
        expect(all).not.toContain('Draft the roadmap')
    },
}

/** A focused card moves with the keyboard: Alt+Right / Alt+Left to the next column, Alt+Up /
 *  Alt+Down within its column, and the plain arrows move the focus between cards. Ends with
 *  "Draft the roadmap" focused in **Doing**, ready for more keys. */
export const MoveWithKeyboard: Story = {
    render: tryBoard,
    play: async ({ canvasElement }) => {
        const title = 'Draft the roadmap'
        const face = await faceOf(canvasElement, title)
        expect(columnOf(face)).toBe('Todo')
        const row = titlesIn(canvasElement, 'Todo').indexOf(title)
        const doingBefore = titlesIn(canvasElement, 'Doing').length
        face.focus()

        await userEvent.keyboard('{Alt>}{ArrowRight}{/Alt}')
        const moved = await waitFor(() => {
            const f = within(canvasElement)
                .getByText(title)
                .closest<HTMLElement>('[data-kbface]')!
            expect(columnOf(f)).toBe('Doing')
            return f
        })
        await waitFor(() => expect(document.activeElement).toBe(moved))
        // Same height in the target column, clamped to its length.
        const at = titlesIn(canvasElement, 'Doing').indexOf(title)
        expect(at).toBe(Math.min(row, doingBefore))

        // A plain arrow moves the focus, not the card.
        const below = titlesIn(canvasElement, 'Doing')[at + 1]
        await userEvent.keyboard('{ArrowDown}')
        await waitFor(() =>
            expect(faceTitle(document.activeElement)).toBe(below),
        )
        expect(titlesIn(canvasElement, 'Doing').indexOf(title)).toBe(at)

        // Alt+Up on the card below swaps it above ours.
        await userEvent.keyboard('{Alt>}{ArrowUp}{/Alt}')
        await waitFor(() =>
            expect(titlesIn(canvasElement, 'Doing')[at]).toBe(below),
        )
        await waitFor(() =>
            expect(faceTitle(document.activeElement)).toBe(below),
        )
        await userEvent.keyboard('{ArrowDown}')
        await waitFor(() =>
            expect(faceTitle(document.activeElement)).toBe(title),
        )
    },
}

/** Moving a card rewrites the order of every card in its lane. The cards that only shifted keep the
 *  note views they already drew, and a sideways wheel over a lane is left for the board. */
export const MoveKeepsOtherCards: Story = {
    render: () => {
        const body = roadmapBaseText(bigRoadmapRows(24), BIG_COLUMNS)
        setTransport(
            fakeTransport({ versioned: true, files: { [ROADMAP_PATH]: body } }),
        )
        onCleanup(disarmFakeServerVersion)
        return (
            <div
                style={{
                    height: '520px',
                    display: 'flex',
                    'flex-direction': 'column',
                }}
            >
                <BaseView path={ROADMAP_PATH} {...{ body }} />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const lane = await waitFor(() => {
            const el = canvasElement.querySelector<HTMLElement>(
                '[data-kbcol="landed"]',
            )!
            expect(el.querySelectorAll('.cm-editor').length).toBeGreaterThan(2)
            return el
        })
        const list = lane.lastElementChild as HTMLElement
        expect(getComputedStyle(list).overscrollBehaviorX).toBe('auto')

        const order = () => titlesIn(canvasElement, 'landed')
        const before = order()
        const views = [
            ...lane.querySelectorAll('[data-kbcard]'),
        ][1]!.querySelectorAll('.cm-editor')
        expect(views.length).toBeGreaterThan(0)
        ;(await faceOf(canvasElement, before[0]!)).focus()
        await userEvent.keyboard('{Alt>}{ArrowDown}{/Alt}')
        await waitFor(() =>
            expect(order().slice(0, 2)).toEqual([before[1], before[0]]),
        )
        // The refetch after the write is what hands every card a new row.
        await new Promise(done => setTimeout(done, 1200))
        expect(order().slice(0, 2)).toEqual([before[1], before[0]])
        for (const view of views) expect(view.isConnected).toBe(true)
    },
}
