// A `links` row's `file` is the REAL note the problem is in. Every write below would be keyed off
// `row.file.path` and corrupt, move or trash that note, so each must reach the api zero times.
import { afterEach, expect, mock, test } from 'bun:test'
import { createSignal } from 'solid-js'
import type { BaseConfig, ResultGroup, Row, ViewConfig, ViewResult } from '../../../core/src/bases/types'
import { placeholderFile } from '../../../core/src/bases/types'
import { apiBase, httpTransport, setTransport, type Transport } from '../api'
import { isProblemRow } from './taskWrite'
import { rowId } from './rowIdentity'
import { commitDelete, commitMeta, commitRename } from './rowWrites'
import { writeStatus } from './kanbanRollback'
import { createKanbanActions, type PendingAdd, type PendingMove } from './kanbanActions'
import type { DeletedMap } from './kanbanDelete'
import { isWritableTask, taskRowRef, type PlacedTask } from '../calendar/taskPlacement'
import { classifyQueryLine } from '../editor/queryComplete'

if (!globalThis.requestAnimationFrame)
    globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => Number(setTimeout(() => cb(0), 0))

const originalBase = apiBase()
afterEach(() => setTransport(httpTransport(originalBase)))

/** Records every request the api makes. */
function install(calls: string[]): void {
    const nope = () => Promise.reject(new Error('not stubbed'))
    setTransport({
        getJson: nope,
        getText: nope,
        post: (path: string) => {
            calls.push(path)
            return Promise.resolve(new Response('{}'))
        },
        put: (path: string) => {
            calls.push(path)
            return Promise.resolve(new Response('{}'))
        },
        postJson: <T>(path: string) => {
            calls.push(path)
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

const problem = (name: string, kind = 'broken link'): Row => ({
    file: placeholderFile(name, `notes/${name}.md`),
    note: { problem: kind, link: 'Gone', line: 3 },
    formula: {},
    linkFix: { id: `id-${name}`, problem: 'broken link', target: 'Gone', ignored: false },
})
const note = (name: string): Row => ({
    file: placeholderFile(name, `notes/${name}.md`),
    note: { status: 'a' },
    formula: {},
})
const view: ViewConfig = { type: 'kanban', groupBy: { property: 'problem' } }
const config: BaseConfig = { view, properties: {} }

function harness(groups: ResultGroup[]) {
    const [colOrder, setColOrder] = createSignal<string[] | null>(null)
    const [removed, setRemoved] = createSignal<Set<string>>(new Set())
    const [pending, setPending] = createSignal<Record<string, PendingMove>>({})
    const [pendingAdds, setPendingAdds] = createSignal<PendingAdd[]>([])
    const [, setDeleted] = createSignal<DeletedMap>(new Map())
    const result: ViewResult = { view, groups, columns: [], summaries: {} }
    return createKanbanActions({
        basePath: () => 'b.md',
        config: () => config,
        result: () => result,
        ownsRows: () => false,
        tasks: () => false,
        editable: () => true,
        sortedRows: g => g.rows,
        onChange: () => {},
        groupBy: () => view.groupBy,
        groupColors: () => ({}),
        titleCol: () => 'file.name',
        autoColor: k => k,
        columnKeys: () => (colOrder() ?? groups.map(g => g.key)).filter(k => !removed().has(k)),
        groupByKey: k => groups.find(g => g.key === k) ?? { key: k, rows: [] },
        effOrder: (r, g) => g.rows.indexOf(r),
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
        drag: () => ({ snapshotRects: () => {}, playFlip: () => {}, snapshotColRects: () => {}, playColFlip: () => {} }),
        closeColorPicker: () => {},
        draft: () => 'new card',
        setDraft: () => {},
    })
}

test('isProblemRow is true only for a row with a linkFix handle', () => {
    expect(isProblemRow(problem('a'))).toBe(true)
    expect(isProblemRow(note('a'))).toBe(false)
})

test('rowWrites: rename, property edit and delete write nothing for a problem row', async () => {
    const calls: string[] = []
    install(calls)
    const r = problem('a')
    expect(await commitRename(r, view, 'Other')).toBe('notes/a.md')
    await commitMeta(r, 'status', 'done')
    await commitDelete(r)
    expect(calls).toEqual([])
})

test('rowWrites: the same calls DO write for a note row (the guard is the difference)', async () => {
    const calls: string[] = []
    install(calls)
    // a rename tells the open tabs and the tree. Only here: a module first loaded beside a window reads its address
    const realWindow = globalThis.window
    globalThis.window = new EventTarget() as unknown as Window & typeof globalThis
    try {
        await commitRename(note('a'), view, 'Other')
    } finally {
        globalThis.window = realWindow
    }
    await commitDelete(note('a'))
    expect(calls).toContain('/move')
    expect(calls).toContain('/delete')
})

test('writeStatus skips problem rows', async () => {
    const calls: string[] = []
    install(calls)
    await writeStatus([problem('a'), problem('b')], 'problem', 'x')
    await writeStatus([problem('a')], 'problem', undefined)
    expect(calls).toEqual([])
})

test('kanban: drop, column rename, column delete, card add, rename, meta and delete write nothing', async () => {
    const calls: string[] = []
    install(calls)
    const a = problem('a')
    const b = problem('b')
    const groups: ResultGroup[] = [
        { key: 'broken link', rows: [a, b] },
        { key: 'lonely note', rows: [] },
    ]
    const h = harness(groups)
    await h.dropCard({ id: rowId(a), insertAt: 0, targetKey: 'lonely note', from: 'broken link' } as never)
    await h.dropCard({ id: rowId(b), insertAt: 0, targetKey: 'lonely note', from: 'broken link' } as never)
    await h.renameColumn('broken link', 'x')
    await h.deleteColumn('broken link')
    await h.addCard('broken link')
    await h.renameCard(a, 'Other')
    await h.setMetaProperty(a, 'status', 'done')
    await h.deleteCard(a)
    expect(calls).toEqual([])
})

test('the row editor opens nothing for a problem row', async () => {
    const mounted: unknown[] = []
    const real = await import('../ui/mountModal')
    mock.module('../ui/mountModal', () => ({ ...real, mountModal: (f: unknown) => void mounted.push(f) }))
    try {
        const { openRowEditor } = await import('./openRowEditor')
        // a lonely note has no `line`, which is what would otherwise keep the editor shut
        const lonely: Row = { ...problem('a'), note: { problem: 'lonely note' } }
        openRowEditor({ row: lonely, config, view })
        expect(mounted).toEqual([])
        openRowEditor({ row: note('a'), config, view })
        expect(mounted).toHaveLength(1)
    } finally {
        mock.module('../ui/mountModal', () => real) // bun mocks are process-wide: put the real one back
    }
})

test('calendar: a problem row has no drag handle and is not writable', () => {
    const task = { row: problem('a'), field: 'due' } as unknown as PlacedTask
    expect(taskRowRef(task)).toBeNull()
    expect(isWritableTask(task)).toBe(false)
})

test('queryComplete offers a source value after `source:`', () => {
    expect(classifyQueryLine('source: li')).toEqual({ kind: 'source', from: 8, query: 'li' })
})

test('task writes on a problem row make zero api calls; a line row beside it does write', async () => {
    const calls: string[] = []
    install(calls)
    const { isEditableTask, updateTask, deleteTask, moveTask } = await import('./taskEdit')
    const { saveTaskEdit, deleteTaskUndoable } = await import('./taskEditSave')
    const { createTaskWrites } = await import('./baseTaskWrites')
    const bad = problem('a')
    const ev = { stopPropagation() {}, preventDefault() {}, clientX: 0, clientY: 0 }
    expect(isEditableTask(bad)).toBe(false)
    await expect(updateTask(bad, { description: 'x' })).rejects.toThrow('task is not editable')
    await expect(deleteTask(bad)).rejects.toThrow('task is not editable')
    await expect(moveTask(bad, 'b')).rejects.toThrow('task is not editable')
    const fields = { description: 'a', statusChar: ' ', due: null, scheduled: null, priority: null, category: '', destPath: 'notes/a.md' }
    await expect(saveTaskEdit(bad, fields, { ...fields, statusChar: 'x' }, { categoryField: 'category' })).rejects.toThrow('task is not editable')
    await expect(deleteTaskUndoable(bad)).rejects.toThrow('task is not editable')
    const w = createTaskWrites({
        api: (await import('../api')).api,
        toast: () => {},
        refetchRows: () => {},
        refetchAll: () => {},
        today: () => '2026-01-01',
        openStatusMenu: () => {},
    } as never)
    w.toggleTaskRow(bad, ev as never)
    w.setTaskRowStatus(bad, ev as never)
    await new Promise(r => setTimeout(r, 10))
    expect(calls).toEqual([])
    // control: a plain task line does write
    const ok: Row = { ...note('a'), note: { description: 'd', line: 3 } }
    expect(isEditableTask(ok)).toBe(true)
    await moveTask(ok, 'b')
    expect(calls.length).toBeGreaterThan(0)
})
