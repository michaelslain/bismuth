import { describe, expect, test } from 'bun:test'
import type { HostMethod, ModManifest, ModPermission } from '../../../core/src/mods/types'
import { callHost, type HostApiContext } from './hostApi'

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
    const ctx: HostApiContext = {
        manifest,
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
                readModFile: async (id: string, p: string) => `file ${id} ${p}`,
                modFetch: async (r: unknown) => (log.push(`fetch ${JSON.stringify(r)}`), { status: 200, headers: {}, text: 'ok' }),
            } as never,
            runAppCommand: id => log.push(`run ${id}`),
            openPath: p => log.push(`open ${p}`),
            toast: m => log.push(`toast ${m}`),
        },
    }
    return { ctx, log }
}
const refused = (p: Promise<unknown>) => p.then(() => 'resolved', e => (e as Error).message)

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
        expect(log).toEqual(['open a.md', 'toast Tidy // hi', 'refresh today'])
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
