// core/test/fileWriteGate.test.ts — core answers only on loopback, and `PUT /file` from an agent
// channel (no owner token) writes only what that channel may read, never a config area.
import { test, expect, beforeAll, afterAll, describe } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, symlinkSync } from 'node:fs'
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
