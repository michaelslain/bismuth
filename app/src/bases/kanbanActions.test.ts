import { rowsAsked } from './rowVersions'
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { createSignal } from 'solid-js'
import type {
    BaseConfig,
    ResultGroup,
    Row,
    ViewConfig,
    ViewResult,
} from '../../../core/src/bases/types'
import { placeholderFile } from '../../../core/src/bases/types'
import { normalizeStoredTaskRow, taskToRow } from '../../../core/src/bases/taskRow'
import { extractTasks } from '../../../core/src/taskParse'
import { todayISO } from '../../../core/src/dates'
import { rowId } from './rowIdentity'
import { apiBase, httpTransport, setTransport, type Transport } from '../api'
import { toasts } from '../ui/toastStore'
import { refreshVaultTree } from '../treeStore'
import {
    createKanbanActions,
    type PendingAdd,
    type PendingMove,
} from './kanbanActions'
import type { DeletedMap } from './kanbanDelete'

// dropCard / deleteCard schedule their FLIP replay on the next frame; bun has no rAF.
if (!globalThis.requestAnimationFrame)
    globalThis.requestAnimationFrame = (cb: FrameRequestCallback) =>
        Number(setTimeout(() => cb(0), 0))

const originalBase = apiBase()
afterEach(() => setTransport(httpTransport(originalBase)))

// a rename tells the open tabs and the tree
const realWindow = globalThis.window
beforeAll(() => void (globalThis.window = new EventTarget() as unknown as Window & typeof globalThis))
afterAll(() => void (globalThis.window = realWindow))

type Call = { path: string; body: unknown }

/** What the vault's own list answers. */
let tree: { path: string; kind: 'file' }[] = []
const treeIs = (paths: string[]) => void (tree = paths.map(path => ({ path, kind: 'file' })))

/** A Transport that records every write and answers `/delete` with a trash path. */
function install(calls: Call[], failPath?: string, failPut?: string): void {
    const nope = () => Promise.reject(new Error('not stubbed'))
    setTransport({
        getJson: path => (path.startsWith('/tree') ? Promise.resolve(tree as never) : nope()),
        getText: nope,
        post: (path, body) => {
            calls.push({ path, body })
            if (path === failPath) return Promise.reject(new Error('boom'))
            return Promise.resolve(new Response('{}'))
        },
        put: (path, body) => {
            calls.push({ path, body })
            if (failPut && path.startsWith(failPut))
                return Promise.reject(new Error('boom'))
            return Promise.resolve(new Response('{}'))
        },
        postJson: <T>(path: string, body: unknown) => {
            calls.push({ path, body })
            if (path === failPath) return Promise.reject(new Error('boom'))
            return Promise.resolve({ trashPath: '.trash/a.md' } as T)
        },
        writeFileChecked: nope,
        uploadAsset: nope,
        fetchAsset: nope,
        convertHeic: nope,
        stageTmpFile: nope,
        assetUrl: (t: string) => t,
        eventsUrl: () => '',
        base: () => originalBase,
    } as Transport)
}

const row = (name: string, status: string): Row => ({
    file: placeholderFile(name, `board/${name}.md`),
    note: { status },
    formula: {},
})

const GROUPS: ResultGroup[] = [
    { key: 'Todo', rows: [row('a', 'Todo'), row('b', 'Todo')] },
    { key: 'Done', rows: [] },
]

/** Real Solid signals stand in for the view's overlay state; every dep is an accessor. */
function harness(
    over: {
        groupColors?: Record<string, string>
        groups?: ResultGroup[]
        sortedRows?: (g: ResultGroup) => Row[]
        draft?: string
        ownsRows?: boolean
        tasks?: boolean
        onChange?: () => Promise<boolean | void>
        titleCol?: string
    } = {},
) {
    const groups = over.groups ?? GROUPS
    const [basePath, setBasePath] = createSignal<string | undefined>('b.md')
    const [colOrder, setColOrder] = createSignal<string[] | null>(null)
    const [removed, setRemoved] = createSignal<Set<string>>(new Set())
    const [pending, setPending] = createSignal<Record<string, PendingMove>>({})
    const [pendingAdds, setPendingAdds] = createSignal<PendingAdd[]>([])
    const [deleted, setDeleted] = createSignal<DeletedMap>(new Map())
    let changed = 0
    const drafts: string[] = []
    const view: ViewConfig = { type: 'kanban', groupBy: { property: 'status' } }
    const config: BaseConfig = { view, properties: {} }
    let result: ViewResult = { view, groups, columns: [], summaries: {} }
    const keys = () =>
        (colOrder() ?? groups.map(g => g.key)).filter(k => !removed().has(k))
    const actions = createKanbanActions({
        basePath,
        config: () => config,
        result: () => result,
        ownsRows: () => over.ownsRows ?? false,
        tasks: () => over.tasks ?? false,
        editable: () => true,
        sortedRows: over.sortedRows ?? (g => g.rows),
        onChange: () => {
            changed++
            return over.onChange?.()
        },
        groupBy: () => result.view.groupBy,
        groupColors: () => over.groupColors ?? {},
        titleCol: () => over.titleCol ?? 'file.name',
        autoColor: k => `auto:${k}`,
        columnKeys: keys,
        groupByKey: k => groups.find(g => g.key === k) ?? { key: k, rows: [] },
        effOrder: (_r, g) => g.rows.indexOf(_r),
        overlay: {
            pending,
            setPending,
            pendingAdds,
            setPendingAdds,
            pendingColOrder: colOrder,
            setPendingColOrder: setColOrder,
            pendingRemovedCols: removed,
            setPendingRemovedCols: setRemoved,
            setDeletedIds: setDeleted,
        },
        drag: () => ({
            snapshotRects: () => {},
            playFlip: () => {},
            snapshotColRects: () => {},
            playColFlip: () => {},
        }),
        closeColorPicker: () => {},
        draft: () => over.draft ?? '',
        setDraft: v => void drafts.push(v),
    })
    return {
        actions,
        setBasePath,
        colOrder,
        removed,
        pending,
        pendingAdds,
        deleted,
        drafts,
        changes: () => changed,
        /** The rows a save brought; `left` is what still waits for a match then. */
        newRows: (left?: Record<string, PendingMove>) => {
            result = { ...result }
            if (left) setPending(left)
        },
    }
}

test('renameColumn writes columns, then moves every card in one batch', async () => {
    const calls: Call[] = []
    install(calls)
    const h = harness()
    await h.actions.renameColumn('Todo', 'Backlog')
    expect(calls[0]).toEqual({
        path: '/set-property',
        body: {
            path: 'b.md',
            key: 'columns',
            value: ['Backlog', 'Done'],
        },
    })
    const batch = calls.find(c => c.path === '/set-properties')!
    expect((batch.body as { writes: unknown[] }).writes).toHaveLength(2)
    expect(h.changes()).toBe(1)
})

test('a failed rename rolls the overlay back and toasts', async () => {
    const calls: Call[] = []
    install(calls, '/set-property')
    const h = harness()
    const before = toasts().length
    await h.actions.renameColumn('Todo', 'Backlog')
    expect(h.removed().size).toBe(0)
    expect(h.pending()).toEqual({})
    expect(toasts()[before]!.message).toContain('Rename column failed')
})

test('deleteColumn drops the key, clears the status off each card and offers undo', async () => {
    const calls: Call[] = []
    install(calls)
    const h = harness()
    const before = toasts().length
    await h.actions.deleteColumn('Todo')
    expect(calls.filter(c => c.path === '/delete-property')).toHaveLength(2)
    expect(h.removed().has('Todo')).toBe(true)
    expect(toasts()[before]!.message).toBe('deleted column Todo')
    expect(toasts()[before]!.action?.label).toBe('undo')
})

test('renameCard to a taken name moves to the suffixed path instead of colliding', async () => {
    const calls: Call[] = []
    install(calls)
    const h = harness()
    const target = await h.actions.renameCard(row('b', 'Todo'), 'a')
    expect(target).toBe('board/a 2.md')
    expect(calls.find(c => c.path === '/move')?.body).toEqual({
        from: 'board/b.md',
        to: 'board/a 2.md',
    })
})

test('renameCard still takes the next free name when the vault list holds the taken one', async () => {
    const calls: Call[] = []
    install(calls)
    treeIs(['board/a.md', 'board/b.md'])
    await refreshVaultTree()
    try {
        expect(await harness().actions.renameCard(row('b', 'Todo'), 'a')).toBe('board/a 2.md')
        expect(calls.filter(c => c.path === '/move')).toHaveLength(1)
    } finally {
        treeIs([])
        await refreshVaultTree()
    }
})

test('setColColor(null) clears the override, a value writes it', async () => {
    const calls: Call[] = []
    install(calls)
    const h = harness({ groupColors: { Todo: 'var(--graph-1)' } })
    await h.actions.setColColor('Todo', null)
    expect(calls[0]!.path).toBe('/delete-property')
    await h.actions.setColColor('Done', 'var(--graph-2)')
    expect(calls[1]).toEqual({
        path: '/set-property',
        body: {
            path: 'b.md',
            key: 'groupColors',
            value: { Todo: 'var(--graph-1)', Done: 'var(--graph-2)' },
        },
    })
})

test('deps are accessors: a basePath that changes after creation is read live', async () => {
    const calls: Call[] = []
    install(calls)
    const h = harness()
    h.setBasePath(undefined)
    await h.actions.setColColor('Todo', 'var(--graph-0)')
    expect(calls).toEqual([])
    h.setBasePath('other.md')
    await h.actions.setColColor('Todo', 'var(--graph-0)')
    expect((calls[0]!.body as { path: string }).path).toBe('other.md')
})

/** Bounded poll on a condition — the undo paths are fire-and-forget, so wait for their effect. */
async function until(cond: () => boolean): Promise<void> {
    for (let i = 0; i < 100 && !cond(); i++)
        await new Promise(res => setTimeout(res, 5))
    expect(cond()).toBe(true)
}

const ORDERED = (name: string, status: string): Row => row(name, status)

test('dropCard places the card by sortedRows (not raw row order) and writes status + every order', async () => {
    const calls: Call[] = []
    install(calls)
    const a = row('a', 'Todo')
    const x = ORDERED('x', 'Done')
    const y = ORDERED('y', 'Done')
    const groups: ResultGroup[] = [
        { key: 'Todo', rows: [a] },
        { key: 'Done', rows: [x, y] },
    ]
    // The view's DISPLAY order is y, x — the index a drop lands at is an index into THAT.
    const h = harness({ groups, sortedRows: g => [...g.rows].reverse() })
    await h.actions.dropCard({
        id: 'board/a.md',
        insertAt: 1,
        targetKey: 'Done',
        from: 'Todo',
    })
    expect(calls).toEqual([
        {
            path: '/set-properties',
            body: {
                writes: [
                    { path: 'board/a.md', key: 'status', value: 'Done' },
                    { path: 'board/a.md', key: 'order', value: 1 },
                    { path: 'board/y.md', key: 'order', value: 0 },
                    { path: 'board/x.md', key: 'order', value: 2 },
                ],
            },
        },
    ])
    expect(h.pending()['board/a.md']).toEqual({ key: 'Done', order: 1 })
})

test('dropCard within the same column writes no status, only orders', async () => {
    const calls: Call[] = []
    install(calls)
    const h = harness()
    await h.actions.dropCard({
        id: 'board/a.md',
        insertAt: 1,
        targetKey: 'Todo',
        from: 'Todo',
    })
    const writes = (calls[0]!.body as {
        writes: { path: string; key: string; value: unknown }[]
    }).writes
    expect(writes.some(w => w.key === 'status')).toBe(false)
    expect(writes[0]).toEqual({ path: 'board/a.md', key: 'order', value: 1 })
})

test('dropCard on stored rows writes the column status onto every card it writes', async () => {
    // A card moved into Doing a moment ago still holds status Todo in the server rows until the
    // refetch lands; a second move in Doing leaves its status alone (quickDrags.test.ts reads the file after).
    const calls: Call[] = []
    install(calls)
    const stored = (name: string, index: number, status: string): Row => ({
        file: placeholderFile('board', 'board.base.jsonl'),
        index,
        note: { title: name, status },
        formula: {},
    })
    const moved = stored('a', 0, 'Todo')
    const b = stored('b', 1, 'Doing')
    const groups: ResultGroup[] = [
        { key: 'Todo', rows: [] },
        { key: 'Doing', rows: [moved, b] },
    ]
    const h = harness({ groups })
    await h.actions.dropCard({
        id: 'board.base.jsonl#1',
        insertAt: 0,
        targetKey: 'Doing',
        from: 'Doing',
    })
    expect(calls).toEqual([
        {
            path: '/rows/update',
            body: {
                file: 'board.base.jsonl',
                updates: [
                    { index: 1, note: { title: 'b', status: 'Doing', order: 0 }, was: { title: 'b', status: 'Doing' } },
                    { index: 0, note: { title: 'a', status: 'Todo', order: 1 }, was: { title: 'a', status: 'Todo' } },
                ],
            },
        },
    ])
})

test('addCard writes a note file under the board folder with the column status and a trailing order, and shows it at once', async () => {
    const calls: Call[] = []
    install(calls)
    const h = harness({ draft: 'New card' })
    await h.actions.addCard('Todo')
    const put = calls.find(c => c.path === '/file')!
    const body = put.body as { path: string; contents: string }
    expect(body.path).toBe('board/New card.md')
    expect(body.contents).toContain('status: Todo')
    expect(body.contents).toContain('order: 3')
    expect(h.pendingAdds()).toHaveLength(1)
    expect(h.pendingAdds()[0]!.col).toBe('Todo')
    expect(h.drafts).toEqual([''])
})

test('addCard with an empty draft writes nothing', async () => {
    const calls: Call[] = []
    install(calls)
    const h = harness({ draft: '   ' })
    await h.actions.addCard('Todo')
    expect(calls).toEqual([])
    expect(h.pendingAdds()).toHaveLength(0)
})

test('addColumn appends the key to columns and shows it before the refetch', async () => {
    const calls: Call[] = []
    install(calls)
    const h = harness()
    await h.actions.addColumn('Review')
    expect(calls[0]).toEqual({
        path: '/set-property',
        body: {
            path: 'b.md',
            key: 'columns',
            value: ['Todo', 'Done', 'Review'],
        },
    })
    expect(h.colOrder()).toEqual(['Todo', 'Done', 'Review'])
})

test('deleteCard trashes the file, hides the card, and Undo restores it from the trash path', async () => {
    const calls: Call[] = []
    install(calls)
    const h = harness()
    const before = toasts().length
    await h.actions.deleteCard(row('a', 'Todo'))
    expect(calls.find(c => c.path === '/delete')?.body).toEqual({
        path: 'board/a.md',
    })
    expect(h.deleted().has('board/a.md')).toBe(true)
    const t = toasts()[before]!
    expect(t.action).toBeDefined()
    await t.action!.onClick()
    await until(() => calls.some(c => c.path === '/restore'))
    expect(calls.find(c => c.path === '/restore')?.body).toEqual({
        trashPath: '.trash/a.md',
        to: 'board/a.md',
    })
})

test('undoing deleteColumn un-hides the column at its old index and rewrites columns', async () => {
    const calls: Call[] = []
    install(calls)
    const h = harness()
    const before = toasts().length
    await h.actions.deleteColumn('Todo')
    expect(h.removed().has('Todo')).toBe(true)
    const t = toasts()[before]!
    expect(t.action?.label).toBe('undo')
    await t.action!.onClick()
    await until(() => !h.removed().has('Todo'))
    await until(
        () => calls.filter(c => c.path === '/set-property').length === 2,
    )
    const restore = calls.filter(c => c.path === '/set-property')[1]!
    expect(restore.body).toEqual({
        path: 'b.md',
        key: 'columns',
        value: ['Todo', 'Done'],
    })
})

test('a new card copies only the stored keys the rows share', async () => {
    const calls: Call[] = []
    install(calls)
    const stored = (index: number): Row => ({
        file: placeholderFile('b', 'b.md'),
        note: { title: `t${index}`, status: 'todo', board: 'x', resolved: false, tags: [] },
        formula: {},
        index,
        derived: ['resolved', 'tags'],
    })
    const h = harness({
        groups: [{ key: 'todo', rows: [stored(0), stored(1)] }],
        draft: 'new',
        ownsRows: true,
        titleCol: 'title',
    })
    await h.actions.addCard('todo')
    const front = h.pendingAdds()[0]!.row.note
    expect(front.board).toBe('x')
    expect(Object.keys(front)).not.toContain('resolved')
    expect(Object.keys(front)).not.toContain('tags')
})

test('a failed card drop rolls the board back and toasts', async () => {
    install([], '/set-properties')
    const h = harness()
    const before = toasts().length
    await h.actions.dropCard({ id: 'board/a.md', insertAt: 0, targetKey: 'Done', from: 'Todo' })
    expect(h.pending()).toEqual({})
    expect(toasts()[before]!.message).toContain('Move card failed')
})

test('a failed column reorder rolls the order back and toasts', async () => {
    install([], '/set-property')
    const h = harness()
    const before = toasts().length
    await h.actions.reorderColumns('Done', 'Todo', false)
    expect(h.colOrder()).toBeNull()
    expect(toasts()[before]!.message).toContain('Move column failed')
})

test('a failed column colour write toasts and does not refetch', async () => {
    install([], '/set-property')
    const h = harness()
    const before = toasts().length
    await h.actions.setColColor('Todo', 'var(--graph-2)')
    expect(toasts()[before]!.message).toContain('Column color failed')
    expect(h.changes()).toBe(0)
})

test('a failed new note card is removed and toasts', async () => {
    install([], undefined, '/file')
    const h = harness({ draft: 'new' })
    const before = toasts().length
    await h.actions.addCard('Todo')
    expect(h.pendingAdds()).toEqual([])
    expect(toasts()[before]!.message).toContain('Add card failed')
})

// ── Dropping a task on a status column ─────────────────────────────────────────────────────────
const storedTask = (index: number, note: Record<string, unknown>): Row =>
    normalizeStoredTaskRow({ file: placeholderFile('b', 'b.md'), note, formula: {}, index })
const rent = (over: Record<string, unknown> = {}) =>
    storedTask(0, { description: 'rent', status: 'todo', due: '2026-09-12', recurrence: 'every month', ...over })
type Updates = { file: string; updates: { index: number | null; note: Record<string, unknown>; was?: unknown }[] }

/** Drop `row` from column `from` onto `targetKey`, beside `others`; the writes it made. */
async function dropTask(row: Row, from: string, targetKey: string, others: Row[] = [], tasks = true) {
    rowsAsked()() // each case starts from rows just fetched
    const calls: Call[] = []
    install(calls)
    const h = harness({
        groups: [{ key: from, rows: [row] }, { key: targetKey, rows: others }],
        ownsRows: true,
        tasks,
    })
    await h.actions.dropCard({ id: rowId(row), insertAt: 0, targetKey, from })
    return { calls, h, updates: (calls[0]?.body as Updates | undefined)?.updates ?? [] }
}

test('a repeating task dropped on done or cancelled writes its next occurrence in the same write', async () => {
    const done = await dropTask(rent({ order: 4 }), 'todo', 'done')
    expect(done.calls.map(c => c.path)).toEqual(['/rows/update'])
    expect(done.updates).toEqual([
        {
            index: 0,
            note: {
                description: 'rent',
                status: 'done',
                due: '2026-09-12',
                recurrence: 'every month',
                done: todayISO(),
                order: 0,
            },
            was: { description: 'rent', status: 'todo', due: '2026-09-12', recurrence: 'every month', order: 4 },
        },
        {
            index: null,
            note: { description: 'rent', status: 'todo', due: '2026-10-12', recurrence: 'every month', order: 4 },
        },
    ])
    const cancelled = await dropTask(rent(), 'todo', 'cancelled')
    expect(cancelled.updates.map(u => [u.index, u.note.status, u.note.due, u.note.done])).toEqual([
        [0, 'cancelled', '2026-09-12', undefined],
        [null, 'todo', '2026-10-12', undefined],
    ])
})

test('a drop that resolves nothing new writes no next occurrence', async () => {
    const status = async (row: Row, from: string, to: string) =>
        (await dropTask(row, from, to)).updates.map(u => [u.index, u.note.status, u.note.done])
    // Already resolved: whatever resolved it wrote the next one.
    expect(await status(rent({ status: 'done', done: '2026-09-01' }), 'done', 'cancelled')).toEqual([
        [0, 'cancelled', undefined],
    ])
    // Dropped again before the refetch: the row still says todo, the column it came from does not.
    expect(await status(rent(), 'done', 'cancelled')).toEqual([[0, 'cancelled', undefined]])
    expect(await status(rent(), 'todo', 'in-progress')).toEqual([[0, 'in-progress', undefined]])
    expect(await status(rent({ status: 'done', done: '2026-09-01' }), 'done', 'todo')).toEqual([
        [0, 'todo', undefined],
    ])
    expect(await status(rent({ recurrence: undefined }), 'todo', 'done')).toEqual([[0, 'done', todayISO()]])
    // A column of the person's own is written by its name.
    expect(await status(rent(), 'todo', 'waiting')).toEqual([[0, 'waiting', undefined]])
})

test('a neighbour in the column gets its place and nothing else', async () => {
    const stale = storedTask(1, { description: 'gym', status: 'todo', due: '2026-09-12', recurrence: 'every week' })
    const { updates } = await dropTask(rent(), 'todo', 'done', [stale])
    expect(updates.map(u => [u.index, u.note.description, u.note.status])).toEqual([
        [0, 'rent', 'done'],
        [1, 'gym', 'todo'],
        [null, 'rent', 'todo'],
    ])
})

test('a board that is not tasks writes the column value alone', async () => {
    const { updates } = await dropTask(rent(), 'todo', 'done', [], false)
    expect(updates).toHaveLength(1)
    expect(updates[0]!.note).not.toHaveProperty('done')
})

/** The task at `line` of `text` as a board row. */
const taskIn = (text: string, line: number): Row =>
    taskToRow(extractTasks(text, 'home.md').find(t => t.line === line)!)
const HOME = '---\nstatus: mine\n---\n- [ ] milk\n- [ ] rent [due 2026-09-12] [every month]\n- [ ] gym\n'
const noteTask = taskIn(HOME, 4)

/** One note on disk, written only by a write that names the text it replaces. */
function installNote(text: string, refuse = false) {
    const disk = { text }
    const nope = () => Promise.reject(new Error('unexpected write'))
    setTransport({
        post: nope,
        put: nope,
        postJson: nope,
        getText: async () => disk.text,
        writeFileChecked: async (_p: string, contents: string, base: string) => {
            if (refuse) throw new Error('boom')
            if (base !== disk.text) return { conflict: true, current: disk.text }
            disk.text = contents
            return { conflict: false }
        },
    } as unknown as Transport)
    return disk
}
const noteBoard = (rows: Row[], onChange?: () => Promise<void>) =>
    harness({ groups: [{ key: 'todo', rows }, { key: 'done', rows: [] }], tasks: true, onChange })

test("a note's task dropped on a status column is written on its line, never in the note's properties", async () => {
    const disk = installNote(HOME)
    let shown: PendingMove[] = []
    const h = noteBoard([noteTask], async () => {
        await Promise.resolve()
        shown = Object.values(h.pending())
    })
    await h.actions.dropCard({ id: rowId(noteTask), insertAt: 0, targetKey: 'cancelled', from: 'todo' })
    expect(disk.text).toBe(
        '---\nstatus: mine\n---\n- [ ] milk\n- [ ] rent [due 2026-10-12] [every month]\n- [ ] gym\n- [-] rent [due 2026-09-12] [every month]\n',
    )
    // The card stays where it was dropped until the refetch is over, and not a moment longer.
    expect(shown).toEqual([{ key: 'cancelled', order: -0.5 }])
    expect(h.pending()).toEqual({})
})

test("drops made from rows older than the note never touch another task", async () => {
    const disk = installNote(HOME)
    const milk = taskIn(HOME, 3)
    const h = noteBoard([milk, noteTask])
    await h.actions.dropCard({ id: rowId(milk), insertAt: 0, targetKey: 'done', from: 'todo' })
    await h.actions.dropCard({ id: rowId(noteTask), insertAt: 0, targetKey: 'done', from: 'todo' })
    const today = todayISO()
    const after = disk.text.split('\n').slice(3, 7)
    expect(after).toContain('- [ ] gym')
    expect(after).toContain('- [ ] rent [due 2026-10-12] [every month]')
    expect(after.filter(l => l.startsWith('- [x]')).sort()).toEqual([
        `- [x] milk [done ${today}]`,
        `- [x] rent [due 2026-09-12] [every month] [done ${today}]`,
    ])
    // The same card again: its line reads differently now, so nothing is written.
    const before = disk.text
    const n = toasts().length
    await h.actions.dropCard({ id: rowId(noteTask), insertAt: 0, targetKey: 'cancelled', from: 'done' })
    expect(disk.text).toBe(before)
    expect(toasts()[n]!.message).toContain('changed since')
})

test("a note's task writes nothing where its line has no place for the column", async () => {
    expect((await dropTask(noteTask, 'todo', 'todo')).calls).toEqual([])
    for (const to of ['waiting', 'other', '']) {
        const before = toasts().length
        expect((await dropTask(noteTask, 'todo', to)).calls).toEqual([])
        expect(toasts()[before]!.message).toContain('move unavailable')
    }
})

test("a failed drop of a note's task rolls back and toasts", async () => {
    installNote(HOME, true)
    const h = noteBoard([noteTask])
    const before = toasts().length
    await h.actions.dropCard({ id: rowId(noteTask), insertAt: 0, targetKey: 'done', from: 'todo' })
    expect(h.pending()).toEqual({})
    expect(toasts()[before]!.message).toContain('Move card failed')
})

test("renaming or deleting a column of notes' tasks writes nothing", async () => {
    const calls: Call[] = []
    install(calls)
    const h = harness({ groups: [{ key: 'todo', rows: [noteTask] }, { key: 'done', rows: [] }] })
    await h.actions.renameColumn('todo', 'open')
    await h.actions.deleteColumn('todo')
    expect(calls).toEqual([])
    expect(h.colOrder()).toBeNull()
})

test('a drop ends once its rows are here, even when the card then reads another column', async () => {
    install([])
    const refetched: (() => void)[] = []
    const h = harness({ onChange: () => new Promise<void>(r => void refetched.push(r)) })
    const [a, b] = GROUPS[0].rows
    await h.actions.dropCard({ id: rowId(a), from: 'Todo', targetKey: 'Done', insertAt: 0 })
    // shown where it was put until the rows are here: a tick meanwhile may have made its status another
    await Bun.sleep(120)
    expect(h.pending()[rowId(a)]).toEqual({ key: 'Done', order: 0 })
    expect(refetched).toHaveLength(0)
    h.newRows()
    await until(() => refetched.length === 1)
    await h.actions.dropCard({ id: rowId(b), from: 'Todo', targetKey: 'Done', insertAt: 0 })
    refetched[0]()
    // a later drop is not ended by the refetch of an earlier one
    await until(() => h.pending()[rowId(a)] === undefined)
    expect(Object.keys(h.pending())).toEqual([rowId(b)])
    h.newRows()
    await until(() => refetched.length === 2)
    refetched[1]()
    await until(() => Object.keys(h.pending()).length === 0)
})

test('a drop whose rows read as it was made asks for them no second time', async () => {
    install([])
    const h = harness({ onChange: async () => {} })
    await h.actions.dropCard({ id: rowId(GROUPS[0].rows[0]), from: 'Todo', targetKey: 'Done', insertAt: 0 })
    h.newRows({}) // the board ends the entries that match
    await Bun.sleep(150)
    expect(h.changes()).toBe(0)
})

test('a drop whose rows never come asks for them, and stays as put when that fails', async () => {
    install([])
    const h = harness({ onChange: async () => false })
    const id = rowId(GROUPS[0].rows[0])
    await h.actions.dropCard({ id, from: 'Todo', targetKey: 'Done', insertAt: 0 })
    await Bun.sleep(2200)
    expect(h.changes()).toBe(1)
    expect(h.pending()[id]).toEqual({ key: 'Done', order: 0 })
})

test('a second drag back before the rows reload writes every order it shows', async () => {
    const calls: Call[] = []
    install(calls)
    const at = (name: string, order: number): Row => ({ ...row(name, 'Todo'), note: { status: 'Todo', order } })
    const [a, b] = [at('a', 0), at('b', 1)]
    let shown = [a, b]
    const h = harness({
        groups: [{ key: 'Todo', rows: [a, b] }],
        sortedRows: () => shown,
        onChange: () => new Promise<void>(() => {}),
    })
    await h.actions.dropCard({ id: rowId(a), from: 'Todo', targetKey: 'Todo', insertAt: 1 })
    shown = [b, a]
    await h.actions.dropCard({ id: rowId(a), from: 'Todo', targetKey: 'Todo', insertAt: 0 })
    const saved: Record<string, unknown> = {}
    for (const c of calls)
        for (const w of (c.body as { writes: { path: string; value: unknown }[] }).writes) saved[w.path] = w.value
    expect(saved).toEqual({ 'board/a.md': 0, 'board/b.md': 1 })
})
