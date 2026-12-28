import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { apiBase, httpTransport, setTransport, type Transport } from '../api'
import { applyTaskToggle } from '../../../core/src/taskStatus'
import { extractTasks } from '../../../core/src/taskParse'
import { todayISO } from '../../../core/src/dates'
import { taskToRow, normalizeStoredTaskRow } from '../../../core/src/bases/taskRow'
import { parseBaseFile } from '../../../core/src/bases/parse'
import { deleteRow } from '../../../core/src/bases/rowOps'
import type { Row } from '../../../core/src/bases/types'
import { reconcileRows } from './reconcileRows'
import {
    cancelTaskLine,
    cancelTaskUndoable,
    noteTaskLine,
    setNoteTaskStatus,
    uncancelTaskLine,
} from './taskCancel'

const TODAY = '2026-12-27'
const NOTE = 'home.md'
const BASE = 'Tasks.base.jsonl'
const meta = { name: 'Tasks', path: BASE }

const originalBase = apiBase()
afterEach(() => setTransport(httpTransport(originalBase)))

// A stateful fake vault: one text per path, written only by a write that names what it replaces.
let files: Record<string, string>
/** Runs once, just before the next checked write is compared with the file. */
let beforeWrite: (() => void) | undefined
beforeEach(() => {
    files = {}
    beforeWrite = undefined
    setTransport({
        // Every write is the checked whole text: a route that goes by line or index is a failure here.
        post: async (path: string) => {
            throw new Error(`unexpected ${path}`)
        },
        getText: async (path: string) => files[decodeURIComponent(path.split('path=')[1])],
        writeFileChecked: async (path: string, contents: string, base: string) => {
            beforeWrite?.()
            beforeWrite = undefined
            if (files[path] !== base) return { conflict: true, current: files[path] }
            files[path] = contents
            return { conflict: false }
        },
    } as unknown as Transport)
})

const rowAt = (line: number): Row => taskToRow(extractTasks(files[NOTE], NOTE).find(t => t.line === line)!)

const TEXT = [
    '# Home',
    '',
    '- [ ] sweep',
    '- [/] water plants [every week] [due 2026-12-24] #garden',
    '    - [ ] the ferns',
    '    the ones by the window',
    '- [ ] call the bank',
    '- [x] pay rent [done 2026-12-01]',
    '',
    'Notes below.',
    '',
].join('\n')

describe('cancelling a task line', () => {
    test('writes the next occurrence, and undo gives the note back byte for byte', async () => {
        for (const text of [TEXT, TEXT.replaceAll('\n', '\r\n')]) {
            files[NOTE] = text
            const undo = await cancelTaskUndoable(rowAt(3))
            expect(files[NOTE]).toContain('- [ ] water plants [every week] [due 2026-12-31] #garden')
            expect(files[NOTE]).toContain('- [-] water plants [every week] [due 2026-12-24] #garden')
            await undo()
            expect(files[NOTE]).toBe(text)
        }
    })
    test('undo keeps what was written to the note since, wherever it was', async () => {
        files[NOTE] = TEXT
        const undo = await cancelTaskUndoable(rowAt(3))
        const bank = files[NOTE].split('\n').indexOf('- [ ] call the bank')
        files[NOTE] = `new first line\n${applyTaskToggle(files[NOTE], bank, '-', TODAY)}one more\n`
        await undo()
        expect(files[NOTE]).toBe(
            [
                'new first line',
                '# Home',
                '',
                '- [ ] sweep',
                '- [/] water plants [every week] [due 2026-12-24] #garden',
                '    - [ ] the ferns',
                '    the ones by the window',
                '- [-] call the bank',
                '- [x] pay rent [done 2026-12-01]',
                '',
                'Notes below.',
                'one more',
                '',
            ].join('\n'),
        )
    })
    test('two cancels undone in the order they were made both come back', async () => {
        files[NOTE] = TEXT
        const first = await cancelTaskUndoable(rowAt(2))
        const second = await cancelTaskUndoable(rowAt(files[NOTE].split('\n').indexOf('- [ ] call the bank')))
        await first()
        await second()
        expect(files[NOTE]).not.toContain('[-]')
        expect(files[NOTE].split('\n').sort()).toEqual(TEXT.split('\n').sort())
    })
    test('a write that lands between the undo reading and writing is kept', async () => {
        files[NOTE] = TEXT
        const undo = await cancelTaskUndoable(rowAt(2))
        beforeWrite = () => void (files[NOTE] += 'jotted\n')
        await undo()
        expect(files[NOTE]).toBe(`${TEXT}jotted\n`)
    })
    test('a next occurrence ticked since is the person’s own and stays', async () => {
        files[NOTE] = '- [ ] floss [every day] [due 2026-12-27]\n'
        const undo = await cancelTaskUndoable(rowAt(0))
        files[NOTE] = files[NOTE].replace('- [ ] floss', '- [x] floss')
        await undo()
        expect(files[NOTE]).toBe('- [x] floss [every day] [due 2026-12-28]\n- [ ] floss [every day] [due 2026-12-27]\n')
    })
    test('a cancelled task edited or removed since is left alone, and undo says why', async () => {
        files[NOTE] = TEXT
        const undo = await cancelTaskUndoable(rowAt(2))
        files[NOTE] = files[NOTE].replace('- [-] sweep', '- [-] sweep the porch')
        const now = files[NOTE]
        await expect(undo()).rejects.toThrow('the task was changed since')
        expect(files[NOTE]).toBe(now)
    })
})

describe('finding the task again', () => {
    const cancel = (text: string, line: number) => cancelTaskLine(text, { line }, TODAY)
    const at = (text: string, line: string) => text.split('\n').indexOf(line)

    test('writes what the server writes for the same status', () => {
        for (const text of [TEXT, TEXT.replaceAll('\n', '\r\n'), `- [x] a\n- [ ] b\n\n${TEXT}`])
            for (const { line } of extractTasks(text, NOTE))
                expect(cancel(text, line).after).toBe(applyTaskToggle(text, line, '-', TODAY))
    })
    test('an older cancelled copy and one quoted in a code block are not taken for it', () => {
        const before = '```\n- [-] sweep\n```\n\n- [-] sweep\n    older\n- [ ] sweep\n    mine\n'
        const done = cancel(before, 6)
        expect(uncancelTaskLine(done.after, done)).toBe(before)
        expect(uncancelTaskLine(`${done.after}x\n`, done)).toBe(
            `${before}x\n`,
        )
        expect(() => uncancelTaskLine(`${before}x\n`, done)).toThrow('changed since')
    })
    test('of the same task cancelled in two lists, the one in its own list comes back', () => {
        const before = 'mon\n- [-] call\n\ntue\n- [ ] call\n'
        const done = cancel(before, 4)
        expect(uncancelTaskLine(`new\n${done.after}`, done)).toBe(`new\n${before}`)
    })
    test('an older task that reads as the next occurrence stays when that one was ticked', () => {
        const next = '- [ ] rent [every month] [due 2027-01-27]'
        const done = cancel(`${next}\n\n- [ ] rent [every month] [due 2026-12-27]\n`, 2)
        const lines = done.after.split('\n')
        lines[lines.lastIndexOf(next)] = '- [x] rent [every month] [due 2027-01-27]'
        expect(uncancelTaskLine(lines.join('\n'), done).split('\n')).toContain(next)
    })
    test('a code block under the task moves with it whole', () => {
        const before = '- [ ] A\n    ```\n    one\n\n    two\n    ```\n- [ ] B\n'
        const done = cancel(before, 0)
        expect(uncancelTaskLine(`${done.after}end\n`, done)).toBe(`${before}end\n`)
    })
    test('text added above never takes the task into itself', () => {
        const before = '- [ ] A\n- [ ] B\n'
        const done = cancel(before, 0)
        const top = '---\ntags: x\n---\none\n\ntwo\n\n'
        expect(uncancelTaskLine(top + done.after, done)).toBe(top + before)
    })
    test('with nothing it stood beside left, it is reopened over the finished tasks', () => {
        const done = cancel('- [ ] B\n- [ ] A\n- [x] C\n', 0)
        expect(uncancelTaskLine('- [ ] Z\n- [-] B\n- [x] C\n', done)).toBe('- [ ] Z\n- [ ] B\n- [x] C\n')
    })
    test('a task the cancel did not move stays under its finished neighbour', () => {
        for (const before of ['- [ ] p\n    - [x] one\n    - [ ] two\n', '- [x] A\n- [ ] B\n', '- [ ] A\n- [x] B\n- [x] C\n']) {
            const line = before.split('\n').length - 2
            const done = cancel(before, line)
            expect(uncancelTaskLine(`${done.after}end\n`, done)).toBe(`${before}end\n`)
        }
    })
    test('beside two tasks that read the same, it goes back under the right one', () => {
        const before = '- [ ] x\n- [ ] y\n- [ ] x\n- [ ] T\n- [ ] z\n'
        const done = cancel(before, 3)
        expect(uncancelTaskLine(`${done.after}end\n`, done)).toBe(`${before}end\n`)
    })
    // Cancels the given lines one after the other, then takes them back in `order`.
    const undoAll = (text: string, lines: number[], order: number[], edit = (t: string) => t) => {
        let now = text
        const all = lines.map(l => {
            const done = cancel(now, l)
            now = done.after
            return done
        })
        now = edit(now)
        for (const i of order) now = uncancelTaskLine(now, all[i])
        return now
    }
    test('two cancelled tasks that read the same come back in either order', () => {
        const rent = (due: string) => `- [ ] rent [every month] [due ${due}]`
        for (const [text, lines] of [
            ['mon\n- [ ] call\n\ntue\n- [/] call\n', [4, 1]],
            ['mon\n- [ ] call\n\ntue\n- [/] call\n', [1, 4]],
            [`mon\n${rent('2026-12-27')}\n    - [ ] s1\n\ntue\n${rent('2026-12-27')}\n    - [ ] s2\n`, [5, 1]],
        ] as [string, number[]][])
            for (const order of [[0, 1], [1, 0]]) expect(undoAll(text, lines, order)).toBe(text)
        // Side by side in one list the older undo leaves nothing to tell the other by, so it refuses.
        const twins = '- [ ] x\n- [ ] x\n- [ ] z\n'
        expect(undoAll(twins, [0, 0], [1, 0])).toBe(twins)
        expect(() => undoAll(twins, [0, 0], [0, 1])).toThrow('changed since')
    })
    test('a task cancelled after it moves past it, and both still come back', () => {
        const text = '- [/] a\n    one\n- [ ] w [every day] [due 2026-12-27]\n    two\n- [ ] z\n'
        const top = (t: string) => `top\n\n${t}`
        expect(undoAll(text, [2, 0], [1, 0], top)).toBe(top(text))
        // Oldest first, neither knows the other stood there: the two can swap, each with its own line.
        expect(undoAll(text, [2, 0], [0, 1], top)).toBe(
            top('- [ ] w [every day] [due 2026-12-27]\n    two\n- [/] a\n    one\n- [ ] z\n'),
        )
    })
    test('the person’s own task that reads as the next occurrence stays in its list', () => {
        const w = (due: string) => `- [ ] w [every week] [due ${due}]`
        const text = `a\n${w('2027-01-03')}\n\nb\n${w('2026-12-27')}\n`
        const a = cancel(text, 1)
        const b = cancel(a.after, 5)
        expect(uncancelTaskLine(uncancelTaskLine(b.after, a), b)).toBe(text)

        const under = `${w('2027-01-03')}\n    - [ ] s\n\n${w('2026-12-27')}\n`
        const done = cancel(under, 3)
        const lines = done.after.split('\n').filter(l => l !== '    - [ ] s')
        lines[lines.lastIndexOf(w('2027-01-03'))] = '- [x] ticked'
        expect(uncancelTaskLine(lines.join('\n'), done)).toBe(
            `${w('2027-01-03')}\n\n- [x] ticked\n${w('2026-12-27')}\n`,
        )
        const top = cancel(`todo\n${w('2026-12-27')}\n`, 1)
        expect(uncancelTaskLine(`${w('2027-01-03')}\n\n${top.after}`, top)).toBe(
            `${w('2027-01-03')}\n\ntodo\n${w('2026-12-27')}\n`,
        )

        // The written occurrence deleted and a line added: what is left could be either, so it stays.
        const beside = cancel(`h\n\n${w('2027-01-03')}\n${w('2026-12-27')}\n`, 3)
        const one = `h\n\n\n${w('2027-01-03')}\n${w('2026-12-27').replace('[ ]', '[-]')}\n`
        expect(uncancelTaskLine(one, beside).split('\n')).toContain(w('2027-01-03'))

        // Two lists joined by hand, and the occurrence the cancel wrote deleted with the gap.
        const joined = cancel(`mon\n${w('2027-01-03')}\n- [ ] a\n\n${w('2026-12-27')}\n- [ ] b\n`, 4)
        const kept = joined.after.replace(`\n\n${w('2027-01-03')}`, '')
        expect(uncancelTaskLine(kept, joined).split('\n')).toContain(w('2027-01-03'))
    })
    test('a cancelled task that was deleted never brings back an older one that reads the same', () => {
        for (const [before, line, disk] of [
            ['h2\n- [ ] a\n- [-] a\n', 1, 'h2\n- [-] a\n'],
            ['mon\n- [ ] call\n- [-] call\n- [x] pay\nend', 1, 'mon\n- [-] call\nend'],
            ['mon\n- [ ] call\n\n- [-] call\n', 1, 'mon\n- [-] call\n'],
            ['- [ ] b\n- [ ] call\n\n- [ ] c\n- [-] call\n    older\n', 1, '- [ ] b\n- [ ] c\n- [-] call\n    older\n'],
            ['- [ ] w\n- [ ] b\n\n- [-] b\n', 1, '- [ ] w\n- [-] b\n'],
        ] as [string, number, string][])
            expect(() => uncancelTaskLine(disk, cancel(before, line))).toThrow('changed since')
    })
    test('the other of two tasks with the same words is not the one reopened', () => {
        const text = 'mon\n- [ ] call\n    - [ ] text\n- [ ] bank\n- [/] call\n\ntue\n- [ ] mum\n    - [ ] text\n'
        const bare = cancel(text, 4)
        const now = cancel(bare.after, 1).after
        let undone = now
        try {
            undone = uncancelTaskLine(now, bare)
        } catch {}
        expect(undone).not.toContain('- [/] call\n    - [ ] text')
    })
    test('with the lines under both changed, the task cancelled is still the one that comes back', () => {
        const done = cancel('mon\n- [-] call\n    - [ ] old\n\ntue\n- [ ] call\n', 5)
        expect(uncancelTaskLine('mon\n- [-] call\n\ntue\n- [-] call\n    - [ ] new\n', done)).toBe(
            'mon\n- [-] call\n\ntue\n- [ ] call\n    - [ ] new\n',
        )
    })
    test('a sub-task keeps its place when the list around it was sorted', () => {
        const done = cancel('- [x] P\n    - [x] a\n    - [ ] s\n    - [x] b\n- [ ] Q\n', 2)
        expect(uncancelTaskLine(`${done.after}end\n`, done)).toBe(
            '- [ ] Q\n- [x] P\n    - [x] a\n    - [ ] s\n    - [x] b\nend\n',
        )
    })
    test('CRLF stays CRLF beside other edits', () => {
        const before = TEXT.replaceAll('\n', '\r\n')
        const done = cancel(before, 3)
        expect(uncancelTaskLine(`x\r\n${done.after}`, done)).toBe(`x\r\n${before}`)
    })
    test('a line added above before the cancel does not cancel another task', async () => {
        files[NOTE] = '- [ ] one\n- [ ] two\n'
        const two = rowAt(1)
        files[NOTE] = `- [ ] zero\n${files[NOTE]}`
        await cancelTaskUndoable(two)
        expect(at(files[NOTE], '- [-] two')).toBe(2)
        expect(at(files[NOTE], '- [ ] one')).toBe(1)
        const gone = rowAt(1)
        files[NOTE] = files[NOTE].replace('one', 'uno')
        await expect(cancelTaskUndoable(gone)).rejects.toThrow('the task was changed since')
    })
})

describe('cancelling a task stored in a base', () => {
    const rows = () => parseBaseFile(files[BASE], meta).rows.map(normalizeStoredTaskRow)
    const START = [
        '{"type":"base","view":"calendar","mode":"tasks"}',
        '{"description":"sweep","due":"2026-12-27"}',
        '{"description":"rent","status":"in-progress","due":"2026-12-27","recurrence":"every month","placed":"shelf 3"}',
        '{"description":"bank","scheduled":"2026-12-28"}',
        '',
    ].join('\n')
    test('writes the next occurrence, and undo gives the rows back', async () => {
        files[BASE] = START
        const undo = await cancelTaskUndoable(rows()[1])
        expect(rows().map(r => [r.note.description, r.note.status, r.note.due])).toEqual([
            ['sweep', 'todo', '2026-12-27'],
            ['rent', 'cancelled', '2026-12-27'],
            ['bank', 'todo', undefined],
            ['rent', 'todo', '2027-01-27'],
        ])
        await undo()
        expect(parseBaseFile(files[BASE], meta).rows).toEqual(parseBaseFile(START, meta).rows)
    })
    test('undo finds the row after others moved, and refuses once it was edited', async () => {
        files[BASE] = START
        const undo = await cancelTaskUndoable(rows()[1])
        files[BASE] = deleteRow(files[BASE], meta, 0)
        await undo()
        expect(rows().map(r => [r.note.description, r.note.status])).toEqual([
            ['rent', 'in-progress'],
            ['bank', 'todo'],
        ])
        const again = await cancelTaskUndoable(rows()[1])
        files[BASE] = files[BASE].replace('"bank"', '"the bank"')
        const now = files[BASE]
        await expect(again()).rejects.toThrow('the task was changed since')
        expect(files[BASE]).toBe(now)
    })
    test('another writer in the middle of a cancel or an undo loses nothing', async () => {
        files[BASE] = START
        beforeWrite = () => void (files[BASE] = deleteRow(files[BASE], meta, 0))
        const undo = await cancelTaskUndoable(rows()[1])
        expect(rows().map(r => [r.note.description, r.note.status])).toEqual([
            ['rent', 'cancelled'],
            ['bank', 'todo'],
            ['rent', 'todo'],
        ])
        files[BASE] = files[BASE].replace('"bank"', '"the bank"')
        beforeWrite = () => void (files[BASE] += '{"description":"mine"}\n')
        await undo()
        expect(rows().map(r => [r.note.description, r.note.status])).toEqual([
            ['rent', 'in-progress'],
            ['the bank', 'todo'],
            ['mine', 'todo'],
        ])
    })
    test('rows that read the same are never taken for the ones the cancel wrote', async () => {
        const jan = '{"description":"rent","status":"todo","due":"2027-01-27","recurrence":"every month"}'
        const dec = '{"description":"rent","status":"todo","due":"2026-12-27","recurrence":"every month"}'
        const old = dec.replace('todo', 'cancelled')
        files[BASE] = ['{"type":"base"}', jan, old, dec, ''].join('\n')
        const undo = await cancelTaskUndoable(rows()[2])
        const last = files[BASE].trimEnd().split('\n').at(-1)!
        expect(last).toBe(jan)
        files[BASE] = files[BASE].slice(0, files[BASE].lastIndexOf(last)) + `${jan.replace('todo', 'done')}\n`
        await undo()
        expect(rows().map(r => [r.note.due, r.note.status])).toEqual([
            ['2027-01-27', 'todo'],
            ['2026-12-27', 'cancelled'],
            ['2026-12-27', 'todo'],
            ['2027-01-27', 'done'],
        ])
        const again = await cancelTaskUndoable(rows()[2])
        const lines = files[BASE].split('\n')
        lines[3] = lines[3].replace('"rent"', '"the rent"')
        const now = (files[BASE] = lines.join('\n'))
        await expect(again()).rejects.toThrow('the task was changed since')
        expect(files[BASE]).toBe(now)
    })
    test('a markdown base gets its rows back too', async () => {
        const path = 'Tasks.md'
        files[path] = '---\ntype: base\nview: calendar\nmode: tasks\n---\n- description: rent\n  due: 2026-12-27\n  recurrence: every month\n- description: bank\n'
        const read = () => parseBaseFile(files[path], { name: 'Tasks', path }).rows
        const start = read()
        const undo = await cancelTaskUndoable(normalizeStoredTaskRow(start[0]))
        expect(read().map(r => r.note.status)).toEqual(['cancelled', undefined, 'todo'])
        files[path] += '- description: mine\n'
        await undo()
        expect(read().map(r => r.note)).toEqual([...start.map(r => r.note), { description: 'mine' }])
    })
    test('two rows that read the same once cancelled: newest first both come back, else no wrong one', async () => {
        const start = '{"type":"base"}\n{"description":"call","status":"todo"}\n{"description":"call","status":"in-progress"}\n'
        files[BASE] = start
        const status = () => rows().map(r => r.note.status)
        const second = await cancelTaskUndoable(rows()[1])
        const first = await cancelTaskUndoable(rows()[0])
        await first()
        await second()
        expect(status()).toEqual(['todo', 'in-progress'])
        const older = await cancelTaskUndoable(rows()[1])
        const newer = await cancelTaskUndoable(rows()[0])
        await older()
        expect(status()).toEqual(['cancelled', 'in-progress'])
        await expect(newer()).rejects.toThrow('the task was changed since')
        expect(status()).toEqual(['cancelled', 'in-progress'])
    })
})

describe('finding a task line again', () => {
    test('a tick keeps every other byte of a CRLF note', async () => {
        const text = '# Home\r\n\r\n- [ ] sweep\r\n\r\ntail \r\n'
        files[NOTE] = text
        const row = rowAt(2)
        files[NOTE] = `new\r\n${text}`
        await setNoteTaskStatus(row, '/')
        expect(files[NOTE]).toBe(`new\r\n${text.replace('[ ]', '[/]')}`)
    })
    test('refuses when two lines read the same and neither is where it was', () => {
        expect(() => noteTaskLine('x\n- [ ] a\n- [ ] a\n', { line: 0, raw: '- [ ] a' })).toThrow('the task was changed since')
    })
    test('refuses once another line reads the same as a task that was alone', async () => {
        files[NOTE] = '## Today\n- [ ] review\n'
        const today = rowAt(1)
        const now = `## Old\n- [ ] review\n\n${files[NOTE]}`
        files[NOTE] = now
        await expect(setNoteTaskStatus(today)).rejects.toThrow('the task was changed since')
        expect(files[NOTE]).toBe(now)
    })
    describe('of two tasks that read the same', () => {
        const TWINS = '## Mon\n- [ ] water plants\n\n## Tue\n- [ ] water plants\n'
        const mondayDone = TWINS.replace('- [ ] water plants', `- [x] water plants [done ${todayISO()}]`)
        beforeEach(() => void (files[NOTE] = TWINS))
        test('two clicks on one never tick the other', async () => {
            const monday = rowAt(1)
            await setNoteTaskStatus(monday)
            await expect(setNoteTaskStatus(monday)).rejects.toThrow('the task was changed since')
            expect(files[NOTE]).toBe(mondayDone)
        })
        test('the picked one is ticked after lines came in above, also where the other now stands on its line', async () => {
            for (const above of ['new\n', 'a\nb\nc\n']) {
                files[NOTE] = TWINS
                const tuesday = rowAt(4)
                files[NOTE] = above + TWINS
                await setNoteTaskStatus(tuesday)
                expect(files[NOTE]).toBe(`${above}## Mon\n- [ ] water plants\n\n## Tue\n- [x] water plants [done ${todayISO()}]\n`)
            }
        })
        test('an editor open on one never writes to the other after the rows refresh', async () => {
            const read = () => extractTasks(files[NOTE], NOTE).map(taskToRow)
            const shown = reconcileRows(undefined, read())
            const monday = shown[0]
            files[NOTE] = mondayDone
            reconcileRows(shown, read())
            await expect(setNoteTaskStatus(monday)).rejects.toThrow('the task was changed since')
            expect(files[NOTE]).toBe(mondayDone)
        })
        test('a cancel of one that changed since leaves the other', async () => {
            const monday = rowAt(1)
            files[NOTE] = TWINS.replace('water plants', 'water all plants')
            await expect(cancelTaskUndoable(monday)).rejects.toThrow('the task was changed since')
            expect(files[NOTE]).toContain('## Tue\n- [ ] water plants\n')
        })
    })
    test('never takes a copy quoted in a code block for the task', () => {
        const text = '```\n- [ ] a\n```\n- [ ] a\n'
        expect(noteTaskLine(text, { line: 1, raw: '- [ ] a' })).toBe(3)
    })
})

describe('a twin that went as another one came', () => {
    const picks = (text: string) =>
        extractTasks(text, NOTE).map(t => ({ line: t.line, raw: t.raw, twin: t.twin }))
    const refuses = (before: string, after: string, which: number) =>
        expect(() => noteTaskLine(after, picks(before)[which])).toThrow('the task was changed since')

    test('is not taken for the task that was shown', () => {
        const before = '## Mon\n- [ ] water\n\n## Tue\n- [ ] water\n  - balcony\n'
        refuses(before, '## Mon\n- [x] water\n\n## Tue\n- [ ] water\n  - balcony\n\n## Wed\n- [ ] water\n', 0)
        // ticked and unticked, the first sinks under the second
        refuses('- [ ] call\n  - front\n- [ ] call\n  - back\n', '- [ ] call\n  - back\n- [ ] call\n  - front\n', 0)
    })
    test('while the twins stand where they stood, lines added elsewhere change nothing', () => {
        const before = '## Mon\n- [ ] water\n\n## Tue\n- [ ] water\n'
        const after = `intro\r\n\r\n${before.replaceAll('\n', '\r\n')}\r\n## Wed\r\n`
        expect(noteTaskLine(after, picks(before)[0])).toBe(3)
        expect(() => noteTaskLine(after, picks(before)[1])).toThrow('changed since')
        expect(noteTaskLine(`intro\n\n${before}`, picks(before)[1])).toBe(6)
    })
})
