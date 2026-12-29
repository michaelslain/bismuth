import { expect, test, describe, beforeEach, afterEach } from 'bun:test'
import { apiBase, httpTransport, setTransport, type Transport } from '../api'
import { removeTaskItem } from '../../../core/src/taskEdit'
import { todayISO } from '../../../core/src/dates'
import { parseBaseFile } from '../../../core/src/bases/parse'
import { insertRow, takeRow } from '../../../core/src/bases/rowOps'
import type { Row } from '../../../core/src/bases/types'
import {
    initialTaskFields,
    saveTaskEdit,
    deleteTaskUndoable,
    reinsertTaskBlock,
    TASK_PRIORITIES,
} from './taskEditSave'
import { rowsAsked } from './rowVersions'

const originalBase = apiBase()
afterEach(() => setTransport(httpTransport(originalBase)))

let posts: { path: string; body: any }[] = []
/** The note `lineRow` was read from, its task on line 3. */
const NOTE_TEXT = '# Site\n\nintro\n- [ ] hero [high] [due 2026-10-01]\n'
let note: string

beforeEach(() => {
    rowsAsked()() // each test starts from rows just read
    posts = []
    note = NOTE_TEXT
    setTransport({
        getText: async () => note,
        writeFileChecked: async (path: string, contents: string, base: string) => {
            if (note !== base) return { conflict: true, current: note }
            posts.push({ path: '/file', body: { path, contents } })
            note = contents
            return { conflict: false }
        },
        post: async (path: string, body: unknown) => {
            posts.push({ path, body })
            return new Response('ok')
        },
        postJson: async (path: string, body: unknown) => {
            posts.push({ path, body })
            return { path: 'Inbox.md' }
        },
    } as unknown as Transport)
})

const file = { path: 'Projects/Site.md', name: 'Site' } as Row['file']
const lineRow = {
    file,
    note: {
        line: 3,
        description: 'hero',
        status: 'todo',
        statusChar: ' ',
        priority: 'high',
        due: '2026-10-01',
        raw: '- [ ] hero [high] [due 2026-10-01]',
    },
    formula: {},
} as unknown as Row
const storedRow = {
    file: { path: 'boards/t.md', name: 't' },
    index: 2,
    note: { description: 'renew', status: 'todo', category: 'Admin' },
    formula: {},
} as unknown as Row

describe('saveTaskEdit', () => {
    test('writes nothing when nothing changed', async () => {
        const f = initialTaskFields(lineRow, 'category')
        await saveTaskEdit(lineRow, f, { ...f }, { categoryField: 'category' })
        expect(posts).toEqual([])
    })
    test('a line task patches only the changed fields', async () => {
        const f = initialTaskFields(lineRow, 'category')
        await saveTaskEdit(
            lineRow,
            f,
            { ...f, description: 'hero v2', priority: null },
            { categoryField: 'category' },
        )
        expect(posts.length).toBe(1)
        expect(note).toBe(NOTE_TEXT.replace('hero [high]', 'hero v2'))
    })
    test('a status change on a line task sets the char', async () => {
        const f = initialTaskFields(lineRow, 'category')
        await saveTaskEdit(
            lineRow,
            f,
            { ...f, statusChar: '/' },
            {
                categoryField: 'category',
            },
        )
        expect(note).toBe(NOTE_TEXT.replace('[ ] hero', '[/] hero'))
    })
    test('a line task moves when the destination changes', async () => {
        const f = initialTaskFields(lineRow, 'category')
        await saveTaskEdit(
            lineRow,
            f,
            { ...f, destPath: 'Inbox.md' },
            {
                categoryField: 'category',
            },
        )
        expect(posts.map(p => p.path)).toEqual(['/tasks/move'])
    })
    test('a move names the line the task stands on now', async () => {
        note = `new first line\n${NOTE_TEXT}`
        const f = initialTaskFields(lineRow, 'category')
        await saveTaskEdit(lineRow, f, { ...f, destPath: 'Inbox.md' }, { categoryField: 'category' })
        expect(posts[0].body.line).toBe(4)
    })
    test('a stored row writes its category under the category field', async () => {
        const f = initialTaskFields(storedRow, 'category')
        await saveTaskEdit(
            storedRow,
            f,
            { ...f, category: 'Home' },
            {
                categoryField: 'category',
            },
        )
        expect(posts[0].path).toBe('/row/update')
        expect(posts[0].body.note.category).toBe('Home')
    })
    test('a stored row keeps the new status when another field changes too', async () => {
        const f = initialTaskFields(storedRow, 'category')
        await saveTaskEdit(
            storedRow,
            f,
            { ...f, statusChar: 'x', description: 'renew v2' },
            { categoryField: 'category' },
        )
        const updates = posts.filter(p => p.path === '/row/update')
        const last = updates[updates.length - 1]
        expect(last.body.note.status).toBe('done')
        expect(last.body.note.description).toBe('renew v2')
    })
    test('done on a recurring stored row rewrites it and appends the next', async () => {
        const rec = {
            ...storedRow,
            note: {
                ...storedRow.note,
                recurrence: 'every week',
                due: '2026-10-01',
            },
        } as unknown as Row
        const f = initialTaskFields(rec, 'category')
        await saveTaskEdit(
            rec,
            f,
            { ...f, statusChar: 'x' },
            {
                categoryField: 'category',
            },
        )
        expect(posts.map(p => p.path)).toEqual(['/rows/update'])
        expect(posts[0].body.updates.map((u: any) => u.index)).toEqual([rec.index, null])
    })
    test('a repeating stored row renamed, moved and cancelled in one save hands all of it to the next', async () => {
        const rec = {
            ...storedRow,
            note: { ...storedRow.note, recurrence: 'every week', due: '2026-10-01' },
        } as unknown as Row
        const f = initialTaskFields(rec, 'category')
        await saveTaskEdit(
            rec,
            f,
            { ...f, statusChar: '-', description: 'swim', due: '2026-10-03' },
            { categoryField: 'category' },
        )
        const [done, next] = posts[0].body.updates.map((u: any) => u.note)
        expect(posts.length).toBe(1)
        expect([done.description, done.status, done.due]).toEqual(['swim', 'cancelled', '2026-10-03'])
        expect([next.description, next.status, next.due]).toEqual(['swim', 'todo', '2026-10-10'])
    })
})

describe('saveTaskEdit on a line task changes the task that was opened', () => {
    // A stateful fake vault whose task routes edit it with the real core ops.
    let files: Record<string, string>
    /** The note, or the route, whose next writes fail. */
    let offlineFor: string | undefined
    beforeEach(() => {
        offlineFor = undefined
        setTransport({
            writeFileChecked: async (path: string, contents: string, base: string) => {
                if (offlineFor === path) throw new Error('offline')
                if (files[path] !== base) return { conflict: true, current: files[path] }
                files[path] = contents
                return { conflict: false }
            },
            postJson: async (route: string, body: any) => {
                if (offlineFor === route) throw new Error('offline')
                const { content, removed } = removeTaskItem(
                    files[body.path],
                    body.line,
                )
                files[body.to] = `${files[body.to]}${removed.join('\n')}\n`
                files[body.path] = content
                return { path: body.to }
            },
            getText: async (path: string) =>
                files[decodeURIComponent(path.split('path=')[1])],
        } as unknown as Transport)
    })
    const first = (extra = '') =>
        ({
            file,
            note: {
                line: 0,
                description: 'A',
                statusChar: ' ',
                due: extra ? '2026-10-01' : undefined,
                raw: extra ? '- [ ] A [due 2026-10-01] [every week]' : '- [ ] A',
            },
            formula: {},
        }) as unknown as Row
    const save = (row: Row, change: Partial<Record<string, string>>) => {
        const f = initialTaskFields(row, 'category')
        return saveTaskEdit(row, f, { ...f, ...change } as typeof f, {
            categoryField: 'category',
        })
    }

    test('done and a new due date', async () => {
        files = { [file.path]: '- [ ] A\n- [ ] B\n' }
        await save(first(), { statusChar: 'x', due: '2026-11-01' })
        expect(files[file.path]).toBe(
            `- [ ] B\n- [x] A [due 2026-11-01] [done ${todayISO()}]\n`,
        )
    })
    test('done and a move to another note', async () => {
        files = { [file.path]: '- [ ] A\n- [ ] B\n', 'Inbox.md': '- [ ] C\n' }
        await save(first(), { statusChar: 'x', destPath: 'Inbox.md' })
        expect(files[file.path]).toBe('- [ ] B\n')
        expect(files['Inbox.md']).toBe(`- [ ] C\n- [x] A [done ${todayISO()}]\n`)
    })
    test('a recurring task done and moved takes its next occurrence along', async () => {
        files = {
            [file.path]: '- [ ] A [due 2026-10-01] [every week]\n- [ ] B\n',
            'Inbox.md': '',
        }
        await save(first('due'), { statusChar: 'x', destPath: 'Inbox.md' })
        expect(files[file.path]).toBe('- [ ] B\n')
        expect(files['Inbox.md']).toBe(
            `- [ ] A [due 2026-10-08] [every week]\n- [x] A [due 2026-10-01] [every week] [done ${todayISO()}]\n`,
        )
    })
    test('an edit, a status and a move land on the opened task after lines came in above it', async () => {
        files = { [file.path]: '- [ ] new\n- [ ] A\n- [ ] B\n', 'Inbox.md': '' }
        await save(first(), { description: 'A2', statusChar: '/', destPath: 'Inbox.md' })
        expect(files[file.path]).toBe('- [ ] new\n- [ ] B\n')
        expect(files['Inbox.md']).toBe('- [/] A2\n')
    })
    test('an edit and a move into a note that already has the same task change only the moved one', async () => {
        files = { [file.path]: '- [ ] A\n', 'Inbox.md': '- [ ] A\n\ntext\n' }
        await save(first(), { description: 'A2', destPath: 'Inbox.md' })
        expect(files['Inbox.md']).toBe('- [ ] A\n\ntext\n- [ ] A2\n')
    })
    test('fields are kept when the note moved to ends in an open code block', async () => {
        files = { [file.path]: '- [ ] A\n', 'Inbox.md': '```\ncode\n' }
        await expect(
            save(first(), { due: '2026-11-01', statusChar: 'x', destPath: 'Inbox.md' }),
        ).rejects.toThrow('was not found')
        expect(files['Inbox.md']).toBe('```\ncode\n- [ ] A [due 2026-11-01]\n')
    })
    test('saving again after the status write failed goes on in the note the task moved to', async () => {
        files = { [file.path]: '- [ ] A\n- [ ] B\n', 'Inbox.md': '' }
        const row = first()
        const change = { due: '2026-11-01', statusChar: 'x', destPath: 'Inbox.md' }
        offlineFor = 'Inbox.md'
        await expect(save(row, change)).rejects.toThrow('offline')
        expect(files).toEqual({ [file.path]: '- [ ] B\n', 'Inbox.md': '- [ ] A [due 2026-11-01]\n' })
        offlineFor = undefined
        await save(row, change)
        expect(files).toEqual({
            [file.path]: '- [ ] B\n',
            'Inbox.md': `- [x] A [due 2026-11-01] [done ${todayISO()}]\n`,
        })
    })
    test('saving again after the move failed moves the task once', async () => {
        files = { [file.path]: '- [ ] A\n', 'Inbox.md': '' }
        const row = first()
        const change = { due: '2026-11-01', destPath: 'Inbox.md' }
        offlineFor = '/tasks/move'
        await expect(save(row, change)).rejects.toThrow('offline')
        expect(files[file.path]).toBe('- [ ] A [due 2026-11-01]\n')
        offlineFor = undefined
        await save(row, change)
        expect(files).toEqual({ [file.path]: '', 'Inbox.md': '- [ ] A [due 2026-11-01]\n' })
    })
    test('saving again after the move failed writes back what was put back to how it opened', async () => {
        files = { [file.path]: '- [ ] A\n', 'Inbox.md': '' }
        const row = first()
        offlineFor = '/tasks/move'
        await expect(
            save(row, { description: 'A2', due: '2026-11-01', destPath: 'Inbox.md' }),
        ).rejects.toThrow('offline')
        offlineFor = undefined
        await save(row, {})
        expect(files).toEqual({ [file.path]: '- [ ] A\n', 'Inbox.md': '' })
    })
    test('a task lost in the note it moved to is not reported as saved back where it was', async () => {
        files = { [file.path]: '- [ ] A\n- [ ] B\n', 'Inbox.md': '- [ ] A\n\n```\ncode\n' }
        const row = first()
        const change = { statusChar: 'x', destPath: 'Inbox.md' }
        await expect(save(row, change)).rejects.toThrow('was not found')
        const after = { ...files }
        for (const again of [change, {}]) await expect(save(row, again)).rejects.toThrow('changed since')
        expect(files).toEqual(after)
    })
    test('a task that is gone is left alone: no edit, no move', async () => {
        for (const change of [{ description: 'A2' }, { statusChar: 'x' }, { destPath: 'Inbox.md' }]) {
            files = { [file.path]: '- [ ] B\n', 'Inbox.md': '' }
            await expect(save(first(), change)).rejects.toThrow('the task was changed since')
            expect(files).toEqual({ [file.path]: '- [ ] B\n', 'Inbox.md': '' })
        }
    })
})

describe('deleteTaskUndoable', () => {
    // A stateful fake vault: one text per path; the task + row routes edit it with the real core ops.
    let files: Record<string, string>
    beforeEach(() => {
        files = {}
        const handle = (path: string, body: any) => {
            if (path === '/row/delete') {
                const gone = takeRow(files[body.file], baseMeta, body.index)
                files[body.file] = gone.text
                return Response.json({ place: gone.place })
            }
            if (path === '/row/update')
                files[body.file] = insertRow(files[body.file], baseMeta, body.note, body.at)
            return new Response('ok')
        }
        setTransport({
            post: async (path: string, body: unknown) => handle(path, body),
            postJson: async () => ({}),
            getText: async (path: string) =>
                files[decodeURIComponent(path.split('path=')[1])],
            put: async (_p: string, body: any) => {
                files[body.path] = body.contents
                return new Response('ok')
            },
            writeFileChecked: async (path: string, contents: string, base: string) => {
                if (files[path] !== base) return { conflict: true, current: files[path] }
                files[path] = contents
                return { conflict: false }
            },
        } as unknown as Transport)
    })
    const baseMeta = { name: 't', path: 'boards/t.md' }
    const noteText = [
        '# Plan',
        '',
        '- [ ] first',
        '- [/] middle [high] [due 2026-10-01]',
        '    - [x] sub one',
        '    - [ ] sub two [low]',
        '- [ ] last',
        '',
        'tail',
        '',
    ].join('\n')
    const at = (line: number) =>
        ({ file, note: { line, raw: noteText.split('\n')[line] }, formula: {} }) as unknown as Row

    test('a line task with two sub-tasks deletes and undoes byte-identically', async () => {
        files[file.path] = noteText
        const undo = await deleteTaskUndoable(at(3))
        expect(files[file.path]).not.toContain('middle')
        expect(files[file.path]).toContain('- [ ] last')
        await undo()
        expect(files[file.path]).toBe(noteText)
    })
    test('a doing [/] task keeps its status through undo', async () => {
        files[file.path] = noteText
        const undo = await deleteTaskUndoable(at(3))
        await undo()
        expect(files[file.path]).toContain(
            '- [/] middle [high] [due 2026-10-01]',
        )
    })
    test('undo clamps the index when the note has shrunk', async () => {
        files[file.path] = noteText
        const undo = await deleteTaskUndoable(at(6))
        files[file.path] = '# Plan\n'
        await undo()
        expect(files[file.path]).toBe('# Plan\n- [ ] last\n')
    })
    test('undo lands after the original anchor line even when lines were inserted above', async () => {
        files[file.path] = noteText
        const undo = await deleteTaskUndoable(at(6))
        files[file.path] = 'new top\n' + files[file.path]
        await undo()
        expect(files[file.path]).toBe('new top\n' + noteText)
    })
    test('deletes the task the row shows after lines came in above it, and nothing else', async () => {
        files[file.path] = `new top\n\n${noteText}`
        const undo = await deleteTaskUndoable(at(3))
        expect(files[file.path]).toBe(`new top\n\n# Plan\n\n- [ ] first\n- [ ] last\n\ntail\n`)
        await undo()
        expect(files[file.path]).toBe(`new top\n\n${noteText}`)
    })
    test('a task that is gone deletes nothing', async () => {
        const without = noteText.replace('- [ ] last\n', '')
        files[file.path] = without
        await expect(deleteTaskUndoable(at(6))).rejects.toThrow('the task was changed since')
        expect(files[file.path]).toBe(without)
    })
    test('a stored row returns at its original index', async () => {
        const rows = (t: string) =>
            parseBaseFile(t, baseMeta).rows.map(r => r.note.name)
        files[baseMeta.path] =
            '---\ncolumns: [name]\n---\n- name: a\n- name: b\n- name: c\n'
        const row = {
            file: { path: baseMeta.path, name: 't' },
            index: 1,
            note: { name: 'b' },
            formula: {},
        } as unknown as Row
        const undo = await deleteTaskUndoable(row)
        expect(rows(files[baseMeta.path])).toEqual(['a', 'c'])
        await undo()
        expect(rows(files[baseMeta.path])).toEqual(['a', 'b', 'c'])
    })
})

test('reinsertTaskBlock puts a block back at an index', () => {
    expect(reinsertTaskBlock('a\nc\n', ['b'], 1)).toBe('a\nb\nc\n')
})

describe('reinsertTaskBlock anchor', () => {
    test('an edit above the task shifts lines down: block returns next to the anchor', () => {
        expect(reinsertTaskBlock('new\nh\na\nc\n', ['b'], 2, 'a')).toBe(
            'new\nh\na\nb\nc\n',
        )
    })
    test('an edit below the task (no shift) still returns it at the index', () => {
        expect(reinsertTaskBlock('a\nc\nmore\n', ['b'], 1, 'a')).toBe(
            'a\nb\nc\nmore\n',
        )
    })
    test('a duplicated anchor falls back to the index', () => {
        expect(reinsertTaskBlock('x\na\ny\na\nc\n', ['b'], 1, 'a')).toBe(
            'x\nb\na\ny\na\nc\n',
        )
    })
    test('no anchor (index 0) inserts at the index', () => {
        expect(reinsertTaskBlock('c\n', ['b'], 0, undefined)).toBe('b\nc\n')
    })
    test('the anchor gained indented children since the delete: block lands after them', () => {
        expect(
            reinsertTaskBlock(
                '- p\n    - new one\n    - new two\n- c\n',
                ['- b'],
                1,
                '- p',
            ),
        ).toBe('- p\n    - new one\n    - new two\n- b\n- c\n')
    })
    test('the same skip applies when the anchor moved and is found elsewhere', () => {
        expect(
            reinsertTaskBlock(
                'top\n- p\n    - new\n- c\n',
                ['- b'],
                1,
                '- p',
            ),
        ).toBe('top\n- p\n    - new\n- b\n- c\n')
    })
    test('steps past no line that stood right under the block', () => {
        const note = '- p\n- [ ] a\n\n  ```\n  x\n  ```\n  - [ ] child\n- b\n'
        const { content, removed } = removeTaskItem(note, 1)
        expect(content).toBe('- p\n  - [ ] child\n- b\n')
        expect(reinsertTaskBlock(content, removed, 1, '- p', '  - [ ] child')).toBe(note)
        expect(reinsertTaskBlock(content.replace('- p\n', '- p\n    new\n'), removed, 1, '- p', '  - [ ] child')).toBe(
            note.replace('- p\n', '- p\n    new\n'),
        )
    })
    test('the block was the anchor first child: it lands before the later children', () => {
        expect(
            reinsertTaskBlock(
                '- p\n    - later\n- c\n',
                ['    - first'],
                1,
                '- p',
            ),
        ).toBe('- p\n    - first\n    - later\n- c\n')
    })
    test('a blank line stops the skip', () => {
        expect(
            reinsertTaskBlock('- p\n\n    - far\n', ['- b'], 1, '- p'),
        ).toBe('- p\n- b\n\n    - far\n')
    })
})

test('TASK_PRIORITIES lists the union in order', () => {
    expect(TASK_PRIORITIES).toEqual([
        'highest',
        'high',
        'medium',
        'low',
        'lowest',
    ])
})
