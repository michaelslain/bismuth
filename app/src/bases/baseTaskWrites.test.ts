import { afterEach, describe, expect, test } from 'bun:test'
import { api, apiBase, httpTransport, setTransport, type Transport } from '../api'
import { applyTaskToggle } from '../../../core/src/taskStatus'
import { extractTasks } from '../../../core/src/taskParse'
import { taskToRow } from '../../../core/src/bases/taskRow'
import { todayISO } from '../../../core/src/dates'
import { createTaskWrites, type TaskWriteDeps } from './baseTaskWrites'
import { setNoteTaskStatus } from './taskCancel'
import type { Row, ViewConfig, BaseConfig } from '../../../core/src/bases/types'

const scanned = { file: { path: 'notes/a.md', name: 'a' }, note: { line: 4, statusChar: ' ' } } as unknown as Row
const stored = {
    file: { path: 'boards/t.md', name: 't' },
    index: 1,
    note: { description: 'x', status: 'todo' },
} as unknown as Row
const orphan = { file: { path: 'boards/t.md', name: 't' }, note: { description: 'x' } } as unknown as Row

function setup(over: Partial<TaskWriteDeps> = {}) {
    const log: string[] = []
    const deps: TaskWriteDeps = {
        setNoteTask: async (row, c) => void log.push(`toggle ${row.file.path} ${row.note.line} ${c ?? ''}`),
        api: {
            rowUpdate: async (p, i) => void log.push(`update ${p} ${i}`),
            rowUpdateMany: async (p, u) => void log.push(`write ${p} ${u.map(x => x.index).join(' ')}`),
            rowCreate: async p => void log.push(`create ${p}`),
        },
        appendTaskLine: async (f, t) => (log.push(`append ${f} ${t}`), f),
        openStatusMenu: (_x, _y, _cur, pick) => pick('x'),
        toast: m => log.push(`toast ${m}`),
        refetchAll: async () => void log.push('refetchAll'),
        refetchRows: async () => void log.push('refetchRows'),
        today: () => '2026-09-28',
        editPath: () => 'boards/t.md',
        config: () => ({ view: { type: 'table' } }) as unknown as BaseConfig,
        view: () => ({ type: 'table', name: 'T' }) as unknown as ViewConfig,
        ownsRows: () => true,
        rowCount: () => 0,
        ...over,
    }
    return { log, w: createTaskWrites(deps) }
}
const settle = () => new Promise(r => setTimeout(r, 0))
const ev = () => ({ stopPropagation() {}, preventDefault() {}, clientX: 1, clientY: 2 }) as unknown as MouseEvent

describe('createTaskWrites', () => {
    test('toggling a scanned task line writes the note and refetches rows only', async () => {
        const { log, w } = setup()
        w.toggleTaskRow(scanned, ev())
        await settle()
        expect(log).toEqual(['toggle notes/a.md 4 ', 'refetchRows'])
    })
    test('toggling a stored row rewrites that row and refetches everything', async () => {
        const { log, w } = setup()
        w.toggleTaskRow(stored, ev())
        await settle()
        expect(log[0]).toBe('update boards/t.md 1')
        expect(log.at(-1)).toBe('refetchAll')
    })
    test('a row with no index gets no write', async () => {
        const { log, w } = setup()
        w.toggleTaskRow(orphan, ev())
        await settle()
        expect(log).toEqual([])
    })
    test('a rejected write becomes a legible toast', async () => {
        const { log, w } = setup({
            setNoteTask: async () => {
                throw new Error('nope')
            },
            api: {
                rowUpdate: async () => {},
                rowUpdateMany: async () => {},
                rowCreate: async () => {},
            },
        })
        w.toggleTaskRow(scanned, ev())
        await settle()
        expect(log[0]).toBe('toast Could not save the task: nope')
    })
    test('the status menu writes the picked char on a scanned row', async () => {
        const { log, w } = setup()
        w.setTaskRowStatus(scanned, ev())
        await settle()
        expect(log[0]).toBe('toggle notes/a.md 4 x')
    })
    test('a cancel with an undo raises the toast, and the undo refetches', async () => {
        const undos: (() => Promise<void>)[] = []
        const { log, w } = setup({
            cancel: async row => {
                log.push(`cancel ${row.file.path}`)
                return async () => void log.push('undone')
            },
            undoToast: (m, undo) => (log.push(`undo toast ${m}`), undos.push(undo)),
        })
        w.setTaskChar(scanned, '-')
        await settle()
        expect(log).toEqual(['cancel notes/a.md', 'undo toast cancelled a', 'refetchRows'])
        await undos[0]()
        expect(log.slice(3)).toEqual(['undone', 'refetchRows'])
        w.setTaskChar(stored, '-')
        await settle()
        expect(log.slice(5)).toEqual(['cancel boards/t.md', 'undo toast cancelled x', 'refetchAll'])
        w.setTaskChar(orphan, '-')
        w.setTaskChar(scanned, '/')
        await settle()
        expect(log.slice(8)).toEqual(['toggle notes/a.md 4 /', 'refetchRows'])
    })
    test('a cancel that fails says so and offers no undo', async () => {
        const { log, w } = setup({
            cancel: async () => {
                throw new Error('nope')
            },
            undoToast: () => void log.push('undo toast'),
        })
        w.setTaskChar(scanned, '-')
        await settle()
        expect(log).toEqual(['toast Could not set the status: nope', 'refetchRows'])
    })
    test('add task on an owned base creates a row and refetches all', async () => {
        const { log, w } = setup()
        await w.addTask()
        expect(log[0]).toBe('create boards/t.md')
        expect(log.at(-1)).toBe('refetchAll')
    })
    test('add task on a sourced view appends to its taskFile, or does nothing without one', async () => {
        const withFile = setup({
            ownsRows: () => false,
            view: () => ({ type: 'list', name: 'L', taskFile: 'inbox.md' }) as unknown as ViewConfig,
        })
        await withFile.w.addTask()
        expect(withFile.log[0]).toBe('append inbox.md New task')
        expect(withFile.log.at(-1)).toBe('refetchRows')
        const without = setup({ ownsRows: () => false })
        await without.w.addTask()
        expect(without.log).toEqual([])
    })
    test('a view with its own menu and no click event toggles and sets the box through the same writes', async () => {
        const { log, w } = setup()
        w.toggleTask(scanned)
        w.setTaskChar(scanned, '/')
        w.setTaskChar(stored, 'x')
        await settle()
        expect(log).toContain('toggle notes/a.md 4 ')
        expect(log).toContain('toggle notes/a.md 4 /')
        expect(log).toContain('update boards/t.md 1')
    })
    test('a stored task and the next occurrence it spawns are one write', async () => {
        const { log, w } = setup()
        w.writeStored({ path: 'boards/t.md', index: 1, was: {} }, { note: {}, next: {} })
        await settle()
        expect(log).toEqual(['write boards/t.md 1 ', 'refetchAll'])
    })
    test('a refused write goes to failureToast with its error when one is given', async () => {
        const said: unknown[] = []
        const { w } = setup({
            api: {
                rowUpdate: async () => {
                    throw new Error('nope')
                },
                rowUpdateMany: async () => {},
                rowCreate: async () => {},
            },
            failureToast: (message, err) => said.push(message, (err as Error).message),
        })
        w.writeStored({ path: 'boards/t.md', index: 1, was: {} }, { note: {} })
        await settle()
        expect(said).toEqual(['Could not save the task: nope', 'nope'])
    })
})

describe('a tick on a task that lives in a note', () => {
    const originalBase = apiBase()
    afterEach(() => setTransport(httpTransport(originalBase)))

    const PATH = 'home.md'
    let note: string
    let writes: number
    // A vault of one note: it takes a checked write of the whole text, and a toggle by line.
    function vault(text: string) {
        note = text
        writes = 0
        setTransport({
            getText: async () => note,
            writeFileChecked: async (_p: string, contents: string, base: string) => {
                if (note !== base) return { conflict: true, current: note }
                writes++
                note = contents
                return { conflict: false }
            },
            post: async (_path: string, body: { line: number; status?: string }) => {
                writes++
                note = applyTaskToggle(note, body.line, body.status, todayISO())
                return new Response('ok')
            },
        } as unknown as Transport)
    }
    const rowsOf = (text: string) => extractTasks(text, PATH).map(taskToRow)
    const real = () => setup({ api, setNoteTask: setNoteTaskStatus })
    const landed = () => new Promise(r => setTimeout(r, 5))
    const done = `[done ${todayISO()}]`

    test('marks the task the row shows when a line was inserted above it', async () => {
        const text = '- [ ] sweep\n- [ ] water\n- [ ] call\n'
        const water = rowsOf(text)[1]
        vault(`- [ ] new first\n${text}`)
        const { w } = real()
        w.toggleTaskRow(water, ev())
        await landed()
        expect(note).toBe(`- [ ] new first\n- [ ] sweep\n- [ ] call\n- [x] water ${done}\n`)
    })

    test('writes nothing and says so when the task is gone', async () => {
        const text = '- [ ] sweep\n- [ ] water\n- [ ] call\n'
        const water = rowsOf(text)[1]
        const now = '- [ ] sweep\n- [ ] call\n'
        vault(now)
        const { log, w } = real()
        w.toggleTaskRow(water, ev())
        await landed()
        expect(note).toBe(now)
        expect(writes).toBe(0)
        expect(log).toEqual(['toast Could not save the task: the task was changed since', 'refetchRows'])
    })

    test('a status pick goes to the task the row shows too', async () => {
        const text = '- [ ] sweep\n- [ ] water\n'
        const water = rowsOf(text)[1]
        vault(`intro\n\n${text}`)
        const { w } = real()
        w.setTaskChar(water, '/')
        await landed()
        expect(note).toBe('intro\n\n- [ ] sweep\n- [/] water\n')
    })

    test('does what the box that was seen asks: an open one is ticked, a done one unticked', async () => {
        const open = '- [ ] water\n'
        const ticked = `- [x] water ${done}\n`
        vault(open)
        const { log, w } = real()
        w.toggleTaskRow(rowsOf(open)[0], ev())
        await landed()
        expect(note).toBe(ticked)
        // The same rows again, still showing an open box: never an untick.
        w.toggleTaskRow(rowsOf(open)[0], ev())
        await landed()
        expect(note).toBe(ticked)
        expect(log).toContain('toast Could not save the task: the task was changed since')
        w.toggleTaskRow(rowsOf(ticked)[0], ev())
        await landed()
        expect(note).toBe(open)
    })
})
