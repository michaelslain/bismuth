import { describe, expect, test } from 'bun:test'
import type { HostMethod, ModManifest, ModPermission } from '../../../core/src/mods/types'
import { LeftOutError, callHost, type HostApiContext } from './hostApi'

function setup(permissions: ModPermission[]) {
    const log: string[] = []
    const manifest: ModManifest = {
        id: 'tidy',
        name: 'Tidy',
        description: '',
        version: '1',
        entry: 'main.js',
        permissions,
        adds: {},
    }
    const hidden = { paths: new Set<string>(), untold: false }
    const ctx: HostApiContext = {
        manifest,
        limited: false,
        blank: new Set<string>(),
        refresh: id => log.push(`refresh ${id}`),
        deps: {
            api: {
                read: async (p: string) => (log.push(`read ${p}`), 'text'),
                write: async (p: string, t: string) => void log.push(`write ${p} ${t}`),
                tree: async () => [
                    { path: 'a.md', kind: 'file' },
                    { path: 'notes', kind: 'dir' },
                    { path: 'notes/b.md', kind: 'file' },
                    { path: 'notes/pic.png', kind: 'file' },
                    { path: 'notesy/c.md', kind: 'file' },
                ],
                openNote: async (p: string) => {
                    if (hidden.untold) throw new Error('500 cannot list Bad')
                    return hidden.paths.has(p) ? { hidden: true, text: null } : { hidden: false, text: p === 'none.md' ? null : 'open text' }
                },
                openNotes: async () => {
                    if (hidden.untold) throw new Error('500 cannot list Bad')
                    return ['a.md', 'notes/b.md', '.dot/x.md']
                },
                readModFile: async (id: string, p: string, reads: boolean) => (log.push(`file ${id} ${p} ${reads}`), `file ${id} ${p}`),
                modFetch: async (r: unknown) => (log.push(`fetch ${JSON.stringify(r)}`), { status: 200, headers: {}, text: 'ok' }),
            } as never,
            runAppCommand: id => log.push(`run ${id}`),
            openPath: p => log.push(`open ${p}`),
            toast: m => log.push(`toast ${m}`),
        },
    }
    return { ctx, log, hidden }
}
const refused = (p: Promise<unknown>) => p.then(() => 'resolved', e => (e as Error).message)

test('mod.readFile says whether the mod reads notes', async () => {
    for (const permissions of [[], ['notes:read']] as ModPermission[][]) {
        const { ctx, log } = setup(permissions)
        await callHost(ctx, 'mod.readFile', ['lib/a.js'])
        expect(log).toEqual([`file ${ctx.manifest.id} lib/a.js ${permissions.length > 0}`])
    }
})

test('a limited mod reads, lists and changes all but the hidden notes', async () => {
    const { ctx, log, hidden } = setup(['notes:read', 'notes:write'])
    ctx.limited = true
    hidden.paths.add('secret.md')
    expect(await callHost(ctx, 'notes.read', ['a.md'])).toBe('open text')
    expect(await callHost(ctx, 'notes.read', ['secret.md'])).toBe('')
    expect(await callHost(ctx, 'notes.read', ['none.md'])).toBe('')
    expect(await callHost(ctx, 'notes.list', [])).toEqual(['a.md', 'notes/b.md'])
    expect(await callHost(ctx, 'notes.list', ['notes'])).toEqual(['notes/b.md'])
    await callHost(ctx, 'notes.write', ['a.md', 'x'])
    expect(await refused(callHost(ctx, 'notes.write', ['secret.md', 'x']))).toContain('secret.md was not changed')
    await callHost(ctx, 'mod.readFile', ['main.js'])
    expect(log).toEqual(['write a.md x', 'file tidy main.js false'])
})

test('a note that a limited mod read as empty is not written over until it has read the text', async () => {
    const { ctx, log, hidden } = setup(['notes:read', 'notes:write'])
    ctx.limited = true
    hidden.paths.add('log.md')
    await callHost(ctx, 'notes.read', ['log.md'])
    hidden.paths.clear()
    expect(await refused(callHost(ctx, 'notes.write', ['log.md', '- new']))).toContain('has not read it since')
    await callHost(ctx, 'notes.read', ['log.md'])
    await callHost(ctx, 'notes.write', ['log.md', 'open text - new'])
    expect(log).toEqual(['write log.md open text - new'])
})

test('what cannot be judged is left out, in words that name no other note or folder', async () => {
    const { ctx, log, hidden } = setup(['notes:read', 'notes:write'])
    ctx.limited = true
    hidden.untold = true
    for (const [method, args] of [['notes.read', ['a.md']], ['notes.list', []], ['notes.write', ['a.md', 'x']]] as const) {
        const e = (await callHost(ctx, method, [...args]).catch(x => x)) as LeftOutError
        expect(e).toBeInstanceOf(LeftOutError)
        expect(e.message).not.toContain('Bad')
        expect(e.unsaved).toBe(method === 'notes.write')
    }
    // a mod that takes a refused read for an empty note does not write over it
    hidden.untold = false
    expect(await refused(callHost(ctx, 'notes.write', ['a.md', '- new']))).toContain('a.md was not changed')
    expect(log).toEqual([])
})

describe('permissions', () => {
    const needs: [HostMethod, unknown[], ModPermission][] = [
        ['notes.read', ['a.md'], 'notes:read'],
        ['notes.list', [], 'notes:read'],
        ['notes.write', ['a.md', 'x'], 'notes:write'],
        ['net.fetch', ['https://x.test'], 'network'],
        ['app.run', ['open-mods'], 'app'],
    ]
    for (const [method, args, permission] of needs) {
        test(`${method} is refused without ${permission}`, async () => {
            const { ctx, log } = setup([])
            expect(await refused(callHost(ctx, method, args))).toBe(
                `${method} needs the "${permission}" permission in mod.json`,
            )
            expect(log).toEqual([])
        })
        test(`${method} runs with ${permission}`, async () => {
            const { ctx } = setup([permission])
            expect(await refused(callHost(ctx, method, args))).toBe('resolved')
        })
    }
    test('app.open, ui.toast, mod.readFile and views.refresh need nothing', async () => {
        const { ctx, log } = setup([])
        await callHost(ctx, 'app.open', ['a.md'])
        await callHost(ctx, 'ui.toast', ['hi'])
        await callHost(ctx, 'views.refresh', ['today'])
        expect(await callHost(ctx, 'mod.readFile', ['main.js'])).toBe('file tidy main.js')
        expect(log).toEqual(['open a.md', 'toast Tidy // hi', 'refresh today', 'file tidy main.js false'])
    })
})

describe('notes', () => {
    test('read accepts .md only and stays inside the vault', async () => {
        const { ctx } = setup(['notes:read'])
        expect(await callHost(ctx, 'notes.read', ['a/b.md'])).toBe('text')
        expect(await refused(callHost(ctx, 'notes.read', ['.settings']))).toContain('.md')
        expect(await refused(callHost(ctx, 'notes.read', ['x.png']))).toContain('.md')
        expect(await refused(callHost(ctx, 'notes.read', ['../x.md']))).toContain('inside the vault')
        expect(await refused(callHost(ctx, 'notes.read', [3]))).toContain('string')
    })
    test('write refuses .settings, .mods/ and non-md', async () => {
        const { ctx, log } = setup(['notes:write'])
        for (const p of ['.settings', 'sub/.settings', '.mods/tidy/readme.md', '.mods/x.md', 'x.txt']) {
            expect(await refused(callHost(ctx, 'notes.write', [p, 'x']))).not.toBe('resolved')
        }
        expect(log).toEqual([])
        await callHost(ctx, 'notes.write', ['n/a.md', 'body'])
        expect(log).toEqual(['write n/a.md body'])
    })
    test('write and read refuse dot paths and empty segments', async () => {
        const { ctx, log } = setup(['notes:write', 'notes:read'])
        for (const p of ['.settings', './.mods/x/mod.json', '.MODS/x', '.daemon/crons/a.md', 'a//b.md', './a.md', 'a/./b.md', '.mods/x.md']) {
            expect(await refused(callHost(ctx, 'notes.write', [p, 'x']))).not.toBe('resolved')
            expect(await refused(callHost(ctx, 'notes.read', [p]))).not.toBe('resolved')
        }
        expect(log).toEqual([])
        await callHost(ctx, 'notes.write', ['notes/a.md', 'x'])
        expect(log).toEqual(['write notes/a.md x'])
    })
    test('list refuses a dot folder and hides dot paths', async () => {
        const { ctx } = setup(['notes:read'])
        expect(await refused(callHost(ctx, 'notes.list', ['.daemon']))).not.toBe('resolved')
        expect(await refused(callHost(ctx, 'notes.list', ['./notes']))).not.toBe('resolved')
        expect(await refused(callHost(ctx, 'notes.list', ['/notes']))).not.toBe('resolved')
    })
    test('app.open refuses sentinels and paths outside the vault', async () => {
        const { ctx, log } = setup([])
        for (const p of ['::term:x', '../x', '/etc/x', 'a\\b', '']) {
            expect(await refused(callHost(ctx, 'app.open', [p]))).toBe('app.open needs a vault path')
        }
        expect(log).toEqual([])
    })
    test('list returns .md files, filtered by folder', async () => {
        const { ctx } = setup(['notes:read'])
        expect(await callHost(ctx, 'notes.list', [])).toEqual(['a.md', 'notes/b.md', 'notesy/c.md'])
        expect(await callHost(ctx, 'notes.list', ['notes'])).toEqual(['notes/b.md'])
        expect(await callHost(ctx, 'notes.list', ['notes/'])).toEqual(['notes/b.md'])
    })
})

describe('other methods', () => {
    test('net.fetch goes through modFetch with the mod id', async () => {
        const { ctx, log } = setup(['network'])
        await callHost(ctx, 'net.fetch', ['https://x.test', { method: 'POST', body: 'b' }])
        expect(JSON.parse(log[0].slice(6))).toEqual({
            id: 'tidy',
            url: 'https://x.test',
            method: 'POST',
            body: 'b',
        })
    })
    test('app.run goes through runAppCommand', async () => {
        const { ctx, log } = setup(['app'])
        await callHost(ctx, 'app.run', ['open-mods'])
        expect(log).toEqual(['run open-mods'])
    })
})
