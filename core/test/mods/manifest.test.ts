import { describe, expect, test } from 'bun:test'
import { addsSummary, validateManifest } from '../../src/mods/manifest'

const good = () => ({
    id: 'hello',
    name: 'Hello',
    description: 'says hi',
    version: '1.0.0',
    entry: 'main.js',
    permissions: ['notes:read'],
    adds: {
        commands: [{ id: 'hi', label: 'Hi' }],
        toolbar: [{ command: 'hi', bar: 'sidebar' }],
        pages: [{ id: 'today', title: 'Today', actions: ['hi'] }],
        widgets: [{ id: 'clock', title: 'Clock', rows: 2 }],
        hooks: ['note-open'],
    },
})
const files = ['mod.json', 'main.js']
const check = (m: unknown, f: readonly string[] = files) => validateManifest(m, 'hello', f)
const paths = (m: unknown, f?: readonly string[]) => check(m, f).problems.map(p => p.path)

describe('validateManifest', () => {
    test('a complete manifest is valid', () => {
        const r = check(good())
        expect(r.problems).toEqual([])
        expect(r.manifest?.id).toBe('hello')
    })

    test('not an object', () => {
        for (const raw of [null, [], 'x', 3])
            expect(check(raw)).toEqual({
                manifest: null,
                problems: [{ path: 'mod.json', message: 'must be a json object' }],
            })
    })

    test('reports every problem at once', () => {
        const r = check({ id: 'Bad Id', extra: 1, adds: {} })
        expect(r.manifest).toBeNull()
        expect(r.problems.map(p => p.path).sort()).toEqual(
            ['id', 'extra', 'name', 'description', 'version', 'entry', 'permissions'].sort(),
        )
    })

    test('unknown keys at every level', () => {
        const m: any = good()
        m.nope = 1
        m.adds.nope = 1
        m.adds.commands[0].nope = 1
        m.adds.toolbar[0].nope = 1
        m.adds.pages[0].nope = 1
        m.adds.widgets[0].nope = 1
        expect(paths(m).sort()).toEqual(
            [
                'nope',
                'adds.nope',
                'adds.commands[0].nope',
                'adds.toolbar[0].nope',
                'adds.pages[0].nope',
                'adds.widgets[0].nope',
            ].sort(),
        )
    })

    test('wrongly typed required keys', () => {
        const m: any = good()
        m.name = 3
        m.permissions = 'notes:read'
        m.adds = []
        expect(paths(m).sort()).toEqual(['name', 'permissions', 'adds'].sort())
    })

    test('id must match the folder and the id pattern', () => {
        const m: any = good()
        m.id = 'other'
        expect(check(m).problems).toEqual([{ path: 'id', message: 'must match the folder name hello' }])
        m.id = 'Hello'
        expect(check(m).problems[0].message).toBe('must be lowercase words joined by -')
    })

    test('permissions and hooks must be known', () => {
        const m: any = good()
        m.permissions = ['notes:read', 'root']
        m.adds.hooks = ['note-open', 'boot']
        expect(paths(m).sort()).toEqual(['permissions[1]', 'adds.hooks[1]'].sort())
    })

    test('entry is a .js file in the listing and stays in the folder', () => {
        const m: any = good()
        m.entry = 'gone.js'
        expect(paths(m)).toEqual(['entry'])
        m.entry = 'main.txt'
        expect(paths(m, ['main.txt'])).toEqual(['entry'])
        for (const e of ['../x.js', '/etc/x.js', 'a/../../x.js']) {
            m.entry = e
            expect(check(m, [e]).problems).toEqual([
                { path: 'entry', message: 'must stay inside the mod folder' },
            ])
        }
    })

    test('command messages are the lowercase words the ui shows', () => {
        const m: any = good()
        m.adds.commands[0].id = 'Hi There'
        expect(check(m).problems[0]).toEqual({
            path: 'adds.commands[0].id',
            message: 'must be lowercase words joined by -',
        })
    })

    test('ids are one namespace across commands, pages and widgets', () => {
        const m: any = good()
        m.adds.pages[0].id = 'hi'
        m.adds.widgets[0].id = 'hi'
        const r = check(m)
        expect(r.problems.map(p => p.path)).toEqual(['adds.pages[0].id', 'adds.widgets[0].id'])
        expect(r.problems[0].message).toContain('used twice')
    })

    test('toolbar command and page actions must name a declared command', () => {
        const m: any = good()
        m.adds.toolbar[0].command = 'ghost'
        m.adds.pages[0].actions = ['hi', 'ghost']
        expect(paths(m).sort()).toEqual(['adds.toolbar[0].command', 'adds.pages[0].actions[1]'].sort())
    })

    test('toolbar bar is sidebar or tab-rail', () => {
        const m: any = good()
        m.adds.toolbar[0].bar = 'sidebar'
        expect(check(m).problems).toEqual([])
        m.adds.toolbar[0].bar = 'tab-rail'
        expect(check(m).problems).toEqual([])
        m.adds.toolbar[0].bar = 'status'
        expect(paths(m)).toEqual(['adds.toolbar[0].bar'])
    })

    test('widget rows is an integer of at least 1', () => {
        for (const rows of [0, -1, 1.5, '2', undefined]) {
            const m: any = good()
            m.adds.widgets[0].rows = rows
            expect(paths(m)).toEqual(['adds.widgets[0].rows'])
        }
    })

    test('a mod may add nothing', () => {
        const m: any = good()
        m.adds = {}
        expect(check(m).problems).toEqual([])
    })
})

describe('addsSummary', () => {
    test('counts in display order, zeros left out', () => {
        const m: any = good()
        m.adds.commands.push({ id: 'bye', label: 'Bye' })
        m.adds.hooks = ['note-save', 'note-open']
        expect(addsSummary(m)).toEqual([
            '2 commands',
            '1 toolbar control',
            '1 page',
            '1 widget',
            'note-save hook',
            'note-open hook',
        ])
        expect(addsSummary({ ...m, adds: { widgets: [{ id: 'a', title: 'A', rows: 1 }] } })).toEqual(['1 widget'])
        expect(addsSummary({ ...m, adds: {} })).toEqual([])
    })
})
