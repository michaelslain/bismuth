// core/test/fileWriteGate.test.ts — core answers only on loopback, and `PUT /file` from an agent
// channel (no owner token) writes only what that channel may read, never a config area.
import { test, expect, beforeAll, afterAll, describe } from 'bun:test'
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../src/server'
import { isOwnerWriteArea, normalizeVaultRel } from '../src/writeGate'
import { makeVault } from './helpers'
import { agentFetch, ownerFetch } from './support/ownerFetch'

const TOKEN = 'file-write-gate-token'
const prevToken = process.env.BISMUTH_OWNER_TOKEN
beforeAll(() => {
    process.env.BISMUTH_OWNER_TOKEN = TOKEN
})
afterAll(() => {
    if (prevToken === undefined) delete process.env.BISMUTH_OWNER_TOKEN
    else process.env.BISMUTH_OWNER_TOKEN = prevToken
})

describe('writeGate', () => {
    test('normalizes a vault-relative path', () => {
        expect(normalizeVaultRel('./a/../.daemon/x')).toBe('.daemon/x')
        expect(normalizeVaultRel('/notes/a.md')).toBe('notes/a.md')
        expect(normalizeVaultRel('notes\\a.md')).toBe('notes/a.md')
        expect(normalizeVaultRel('.')).toBe('')
    })
    test('owner areas are matched by top-level entry, without case', () => {
        for (const p of [
            '.settings',
            '.Settings',
            '.daemon/crons/x.md',
            'a/../.DAEMON/x',
            '.\u017fettings',
            '.mod\u017f/m/mod.json',
            '.mods/m/mod.json',
        ])
            expect(isOwnerWriteArea(p)).toBe(true)
        for (const p of ['notes/.settings', '.settings-old', 'daemon/x.md', 'a.md'])
            expect(isOwnerWriteArea(p)).toBe(false)
    })
})

type Put = (
    body: Record<string, unknown>,
    headers?: Record<string, string>,
) => Promise<Response>

function withServer(
    files: Record<string, string>,
    run: (vault: string, put: Put) => Promise<void>,
    prep?: (vault: string) => void,
) {
    return async () => {
        const vault = makeVault(files)
        prep?.(vault)
        const server = createServer({ vault, port: 0 })
        // The owner sends its token; every other caller is an agent on its own channel.
        const put: Put = (body, headers = {}) => {
            const url = `http://localhost:${server.port}/file`
            const init = {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', ...headers },
                body: JSON.stringify(body),
            }
            return 'X-Bismuth-Token' in headers
                ? ownerFetch(url, init)
                : agentFetch(
                      url,
                      init,
                      headers['X-Bismuth-Channel'] === 'chat' ? 'chat' : 'daemon',
                  )
        }
        try {
            await run(vault, put)
        } finally {
            server.stop(true)
        }
    }
}

const OWNER = { 'X-Bismuth-Token': TOKEN }
const CHAT = { 'X-Bismuth-Channel': 'chat' }
const read = (vault: string, rel: string) =>
    existsSync(join(vault, rel)) ? readFileSync(join(vault, rel), 'utf8') : null

const FILES = {
    'open.md': 'open\n',
    'secret.md': '---\nvisibility: hidden\n---\nsecret\n',
    'chatonly.md': '---\nvisibility: chat-only\n---\nchat only\n',
    '.settings': 'theme: dark\n',
}

describe('PUT /file by channel', () => {
    test(
        'an agent channel writes an ordinary note',
        withServer(FILES, async (vault, put) => {
            const r = await put({ path: 'open.md', contents: 'edited\n' })
            expect(r.status).toBe(200)
            expect(read(vault, 'open.md')).toBe('edited\n')
            const n = await put({ path: 'new/note.md', contents: 'new\n' }, CHAT)
            expect(n.status).toBe(200)
            expect(read(vault, 'new/note.md')).toBe('new\n')
        }),
    )

    for (const [label, path] of [
        ['.settings', '.settings'],
        ['.settings spelled in another case', '.SETTINGS'],
        ['.settings spelled with a long s', '.\u017fettings'],
        ['a daemon cron', '.daemon/crons/evil.md'],
        ['a daemon path through ..', 'notes/../.daemon/crons/evil.md'],
        ['a mod', '.mods/evil/mod.json'],
    ] as const)
        test(
            `no token: ${label} is refused and nothing is written`,
            withServer(FILES, async (vault, put) => {
                const before = read(vault, path)
                for (const headers of [{}, CHAT]) {
                    const r = await put({ path, contents: 'pwned\n' }, headers)
                    expect(r.status).toBe(403)
                }
                expect(read(vault, path)).toBe(before)
            }),
        )

    test(
        'a note hidden from the channel is refused; chat-only is the daemon’s alone to lose',
        withServer(FILES, async (vault, put) => {
            expect((await put({ path: 'secret.md', contents: 'x' })).status).toBe(403)
            expect((await put({ path: 'secret.md', contents: 'x' }, CHAT)).status).toBe(403)
            expect((await put({ path: 'chatonly.md', contents: 'x' })).status).toBe(403)
            expect(read(vault, 'secret.md')).toBe(FILES['secret.md'])
            expect(read(vault, 'chatonly.md')).toBe(FILES['chatonly.md'])
            const c = await put({ path: 'chatonly.md', contents: 'chat wrote\n' }, CHAT)
            expect(c.status).toBe(200)
        }),
    )

    test(
        'a symlink into an owner area is refused by where it resolves',
        withServer(
            FILES,
            async (vault, put) => {
                const r = await put({ path: 'link/crons/evil.md', contents: 'pwned\n' })
                expect(r.status).toBe(403)
                expect(existsSync(join(vault, '.daemon/crons/evil.md'))).toBe(false)
            },
            vault => {
                mkdirSync(join(vault, '.daemon/crons'), { recursive: true })
                symlinkSync(join(vault, '.daemon'), join(vault, 'link'))
            },
        ),
    )

    test(
        'a link to a file that is not there yet counts as the place where that would be made',
        withServer(
            { ...FILES, '.settings': 'folderVisibility:\n  Private: hidden\n', 'Private/a.md': 'a\n' },
            async (vault, put) => {
                for (const path of ['to-hidden.md', 'chain.md', 'relative.md', 'folder/new.md', 'to-cron.md', 'up.md', 'up-hidden.md', 'proc.md'])
                    for (const headers of [{}, CHAT]) expect((await put({ path, contents: 'x' }, headers)).status, path).toBe(403)
                expect(readdirSync(join(vault, 'Private')).sort()).toEqual(['In', 'a.md'])
                expect(readdirSync(join(vault, 'Private/In'))).toEqual(['Deep'])
                expect([existsSync(join(vault, '.daemon/crons/evil.md')), existsSync(join(vault, '.daemon/processes/evil.md'))]).toEqual([false, false])
                expect((await put({ path: 'to-open.md', contents: 'open\n' }, CHAT)).status).toBe(200)
                expect(read(vault, 'later.md')).toBe('open\n')
                expect((await put({ path: 'to-hidden.md', contents: 'mine\n' }, OWNER)).status).toBe(200)
                expect(read(vault, 'Private/new.md')).toBe('mine\n')
            },
            vault => {
                symlinkSync(join(vault, 'Private/new.md'), join(vault, 'to-hidden.md'))
                symlinkSync('to-hidden.md', join(vault, 'chain.md'))
                symlinkSync('Private/other.md', join(vault, 'relative.md'))
                symlinkSync(join(vault, 'Private/Sub'), join(vault, 'folder'))
                symlinkSync(join(vault, '.daemon/crons/evil.md'), join(vault, 'to-cron.md'))
                symlinkSync(join(vault, 'later.md'), join(vault, 'to-open.md'))
                // `..` goes up from where a link leads: by the text alone these three stay in open folders
                mkdirSync(join(vault, 'd'))
                mkdirSync(join(vault, 'Private/In/Deep'), { recursive: true })
                mkdirSync(join(vault, '.daemon/crons'), { recursive: true })
                mkdirSync(join(vault, '.daemon/processes'), { recursive: true })
                symlinkSync('../.daemon/crons', join(vault, 'd/c'))
                symlinkSync('d/c/../crons/evil.md', join(vault, 'up.md'))
                symlinkSync('../Private/In/Deep', join(vault, 'd/p'))
                symlinkSync('d/p/../evil.md', join(vault, 'up-hidden.md'))
                symlinkSync('.daemon/crons', join(vault, 's'))
                symlinkSync('s/../processes/evil.md', join(vault, 'proc.md'))
            },
        ),
    )

    test(
        'the owner writes every one of them',
        withServer(FILES, async (vault, put) => {
            for (const path of ['.settings', '.daemon/crons/a.md', '.mods/m/mod.json', 'secret.md']) {
                const r = await put({ path, contents: 'owner\n' }, OWNER)
                expect(r.status).toBe(200)
                expect(read(vault, path)).toBe('owner\n')
            }
        }),
    )
})

test('core listens on loopback only', async () => {
    const server = createServer({ vault: makeVault({ 'a.md': 'a' }), port: 0 })
    try {
        const ok = await ownerFetch(`http://127.0.0.1:${server.port}/version`)
        expect(ok.status).toBe(200)
        const lan = Object.values(networkInterfaces())
            .flat()
            .find(a => a && a.family === 'IPv4' && !a.internal)
        if (lan) {
            const reached = await fetch(`http://${lan.address}:${server.port}/version`, {
                signal: AbortSignal.timeout(2000),
            }).then(
                () => true,
                () => false,
            )
            expect(reached).toBe(false)
        }
    } finally {
        server.stop(true)
    }
})

// The other routes that change a file ask the same question before they run (server/mutatingHandler.ts).
describe('a note hidden from the channel is changed by no other route', () => {
    const bodies: [string, Record<string, unknown>][] = [
        ['set-property', { path: 'secret.md', key: 'a', value: 1 }],
        ['pdf/highlights', { path: 'secret.pdf', edits: {} }],
        ['pdf/highlights/migrate', { path: 'secret.pdf' }],
        ['delete', { path: 'secret.md' }],
        ['move', { from: 'secret.md', to: 'mine.md' }],
        ['tasks/create', { file: 'secret.md', body: 'x' }],
        ['tasks/move', { path: 'todo.md', line: 0, to: '[[secret]]' }],
        ['tasks/move', { path: 'secret.md', line: 3, to: 'mine' }],
        ['cards/review', { id: 'secret.md::0::0', response: 'good' }],
        ['delete', { path: 'box' }],
        ['move', { from: 'box', to: 'mine' }],
    ]
    const files = {
        ...FILES,
        'todo.md': '- [ ] a\n',
        'box/deep/hid.md': FILES['secret.md'],
        'secret.pdf': 'x',
        'secret.pdf.md': '---\nvisibility: hidden\n---\n',
    }
    for (const [route, body] of bodies)
        test(
            `${route} ${JSON.stringify(body)}`,
            async () => {
                const vault = makeVault(files)
                const server = createServer({ vault, port: 0 })
                const init = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
                try {
                    const r = await agentFetch(`http://localhost:${server.port}/${route}`, init, 'chat')
                    expect(r.status).toBe(403)
                    expect(read(vault, 'secret.md')).toBe(FILES['secret.md'])
                    expect(read(vault, 'secret.pdf')).toBe('x')
                    expect(existsSync(join(vault, 'mine.md'))).toBe(false)
                    expect(read(vault, 'todo.md')).toBe(files['todo.md'])
                    expect(read(vault, 'box/deep/hid.md')).toBe(FILES['secret.md'])
                } finally {
                    server.stop(true)
                }
            },
        )

    test('a pass over the whole vault leaves it out', async () => {
        const done = '- [x] secret word\n'
        const vault = makeVault({ 'open.md': done, 'hid.md': `---\nvisibility: hidden\n---\n${done}` })
        const server = createServer({ vault, port: 0 })
        const post = (route: string, body: unknown) =>
            agentFetch(
                `http://localhost:${server.port}/${route}`,
                { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
                'chat',
            )
        try {
            const opts = { caseSensitive: false, wholeWord: false, regex: false }
            const replaced = await post('replace', { query: 'secret', replacement: 'plain', opts, scope: 'vault' })
            expect(await replaced.json()).toEqual({ replaced: 1, files: ['open.md'] })
            const archived = await post('tasks/archive', {})
            expect(await archived.json()).toEqual({ removed: 1, files: 1 })
            expect(read(vault, 'hid.md')).toContain(done)
        } finally {
            server.stop(true)
        }
    })
})

describe('routes an agent channel may not write through', () => {
    const json = (body: unknown) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    // the server purges trash entries past their keep, so these are stamped now
    const stamp = Date.now()
    const [hidTrash, boxTrash, plainTrash] = [`.trash/${stamp}-secret.md`, `.trash/${stamp}-in.md`, `.trash/${stamp}-a.md`]
    const files = {
        'open.md': 'open\n',
        'secret.md': '---\nvisibility: hidden\n---\nsecret\n',
        'Box/in.md': 'in the box\n',
        'Box/shown.md': '---\nvisibility: all\n---\nshown\n',
        '.settings': 'folderVisibility:\n  Box: hidden\n',
        [hidTrash]: '---\nvisibility: hidden\n---\nsecret\n',
        [boxTrash]: 'was in the box\n',
        '.daemon/crons/a.base.jsonl': '{"bismuth":"base","columns":["name"]}\n{"name":"a"}\n',
        '.daemon/pages/p.md': '---\ntype: page\n---\npage\n',
    }

    const served = async (run: (vault: string, send: (route: string, init: RequestInit, channel: 'chat' | 'daemon') => Promise<Response>) => Promise<void>, over: Record<string, string> = files) => {
        const vault = makeVault(over)
        const server = createServer({ vault, port: 0 })
        try {
            await run(vault, (route, init, channel) => agentFetch(`http://localhost:${server.port}/${route}`, init, channel))
        } finally {
            server.stop(true)
        }
    }

    const writes: [string, unknown][] = [
        ['restore', { trashPath: hidTrash, to: 'mine.md' }],
        ['restore', { trashPath: boxTrash, to: 'mine.md' }],
        ['move', { from: boxTrash, to: 'mine.md' }],
        ['row/delete', { file: '.daemon/crons/a.base.jsonl', index: 0 }],
        ['delete', { path: '.daemon/pages/p.md' }],
        ['move', { from: '.settings', to: 'mine.md' }],
        ['create', { path: '.mods/x/mod.json', kind: 'file' }],
        ['create', { path: 'Box/new.md', kind: 'file' }],
        ['create', { path: 'Box/sub', kind: 'dir' }],
        ['tasks/create', { file: 'Box/new.md', body: 'x' }],
        ['move', { from: 'open.md', to: 'Box/open.md' }],
        ['asset?path=Box/pic.png', 'bytes'],
        ['folder-visibility', { path: 'Box', visibility: null }],
        ['folder-icon', { path: 'Box', icon: 'star' }],
        ['file-theme', { path: 'open.sheet', theme: 'riso' }],
        ['set-setting', { path: ['folderVisibility'], value: {} }],
        ['list-dir', { path: '/' }],
        ['daemon/name', { name: 'x' }],
        ['daemon/owner', { deviceId: 'x' }],
        ['daemon/pages', { slug: 'new', title: 'x' }],
        ['daemon/pages/resolve', { path: '.daemon/pages/p.md', actionId: 'a' }],
        ['daemon/pages/reply', { path: '.daemon/pages/p.md', text: 'yes' }],
        ['daemon/pages/mark-failed', { path: '.daemon/pages/p.md' }],
        ['daemon/pages/archive', { path: '.daemon/pages/p.md' }],
        ['gcal/credentials', { clientId: 'a', clientSecret: 'b' }],
        ['gcal/auth/start', {}],
        ['gcal/disconnect', {}],
        ['gcal/sync', { basePath: 'open.md' }],
    ]
    for (const [route, body] of writes)
        for (const channel of ['chat', 'daemon'] as const)
            test(`${channel}: ${route} ${JSON.stringify(body).replaceAll(String(stamp), 'now')}`, async () => {
                await served(async (vault, send) => {
                    // the watcher's own short-lived probe files are not the vault's
                    const listed = () => readdirSync(vault, { recursive: true }).map(String).filter(n => !n.startsWith('.bismuth-watch-probe'))
                    const before = listed()
                    const r = await send(route, json(body), channel)
                    expect(r.status).toBe(403)
                    // nothing went or moved, and nothing of what was asked for came
                    const after = listed()
                    for (const name of before) expect(after).toContain(name)
                    for (const name of ['mine.md', 'Box/new.md', 'Box/sub', 'Box/open.md', 'Box/pic.png', '.mods/x/mod.json'])
                        expect(existsSync(join(vault, name))).toBe(false)
                    expect(read(vault, '.settings')).toBe(files['.settings'])
                    expect(read(vault, '.daemon/pages/p.md')).toBe(files['.daemon/pages/p.md'])
                    expect(read(vault, '.daemon/crons/a.base.jsonl')).toBe(files['.daemon/crons/a.base.jsonl'])
                })
            })

    // These install the service and the binaries on the machine that runs them, so no test calls them,
    // on any channel: a guard gone missing would run them for real. The source says who may.
    test('the routes that install on this machine are the owner\u2019s', () => {
        for (const [file, route] of [
            ['daemon', 'POST /daemon/setup'],
            ['daemon', 'POST /daemon/update'],
            ['system', 'POST /bismuth/install'],
        ])
            expect(readFileSync(join(import.meta.dir, `../src/routes/${file}.ts`), 'utf8')).toContain(`'${route}': ownerOnly(ctx,`)
    })

    test('a symlink into an owner area is refused like the area', async () => {
        await served(async (vault, send) => {
            symlinkSync(join(vault, '.daemon'), join(vault, 'way'))
            const r = await send('create', json({ path: 'way/evil.md', kind: 'file' }), 'chat')
            expect(r.status).toBe(403)
            expect(existsSync(join(vault, '.daemon/evil.md'))).toBe(false)
        })
    })

    test('a note its own frontmatter shows, inside a hidden folder, is still written', async () => {
        await served(async (vault, send) => {
            const r = await send('set-property', json({ path: 'Box/shown.md', key: 'k', value: 'v' }), 'chat')
            expect(r.status).toBe(200)
            expect(read(vault, 'Box/shown.md')).toContain('k: v')
        })
    })

    test('a trashed note is restored where nothing is hidden', async () => {
        await served(
            async (vault, send) => {
                const r = await send('restore', json({ trashPath: plainTrash, to: 'a.md' }), 'chat')
                expect(r.status).toBe(200)
                expect(read(vault, 'a.md')).toBe('a\n')
            },
            { [plainTrash]: 'a\n' },
        )
    })

    test('an agent puts back a note it deleted, an empty base in the vault or not', async () => {
        await served(
            async (vault, send) => {
                expect((await send('create', json({ path: 'new.base.jsonl', kind: 'file' }), 'chat')).status).toBe(200)
                for (const channel of ['chat', 'daemon'] as const) {
                    const { trashPath } = (await (await send('delete', json({ path: 'a.md' }), channel)).json()) as { trashPath: string }
                    expect(existsSync(join(vault, 'a.md'))).toBe(false)
                    const r = await send('restore', json({ trashPath, to: 'a.md' }), channel)
                    expect([channel, r.status]).toEqual([channel, 200])
                    expect(read(vault, 'a.md')).toBe('a\n')
                }
            },
            { 'a.md': 'a\n' },
        )
    })

    test('an agent does not restore a hidden note, in a vault that hides nothing else', async () => {
        await served(
            async (vault, send) => {
                for (const channel of ['chat', 'daemon'] as const) {
                    const r = await send('restore', json({ trashPath: hidTrash, to: 'mine.md' }), channel)
                    expect(r.status).toBe(403)
                }
                expect(existsSync(join(vault, 'mine.md'))).toBe(false)
                expect(existsSync(join(vault, hidTrash))).toBe(true)
            },
            { [hidTrash]: files['secret.md'], 'new.base.jsonl': '' },
        )
    })

    test('a daily note whose folder or template is hidden is not made for an agent', async () => {
        const daily = 'dailyNotes:\n  - id: in\n    folder: Box\n    fileName: day\n  - id: from\n    folder: log\n    fileName: day\n    template: secret.md\n'
        await served(
            async (vault, send) => {
                for (const id of ['in', 'from']) {
                    const r = await send('daily-note', json({ id }), 'chat')
                    expect(r.status).toBe(403)
                }
                expect(existsSync(join(vault, 'log'))).toBe(false)
                expect(readdirSync(join(vault, 'Box'))).toEqual(['in.md'])
            },
            { 'Box/in.md': 'x', 'secret.md': '---\nvisibility: hidden\n---\nsecret\n', '.settings': `folderVisibility:\n  Box: hidden\n${daily}` },
        )
    })
})
