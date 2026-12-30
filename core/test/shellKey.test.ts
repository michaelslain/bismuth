// The key that an agent's shell has in place of the owner token: what it opens as the person, what it does not open at all,
// and that the CLI finds it in a shell that is kept from the tokens.
import { afterAll, describe, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { closedShell } from '../src/closedShell'
import { readRunRecords, runRecordPath, shellRecordPath, tokenForPort, writeRunRecord, deleteRunRecord, runRegistryBlocked } from '../src/runRegistry'
import { createServer } from '../src/server'
import { OTHERS_SHUT, isShellRoute, shellKey } from '../src/shellKey'
import { buildDenyPaths, withOtherVaults } from '../src/visibility'
import { makeVault, tempDir } from './helpers'

const TOKEN = 'a'.repeat(64)
const REPO = resolve(import.meta.dir, '../..')
const vault = makeVault({ '.settings': '', 'mine.md': 'MINE' })
const server = createServer({ vault, port: 0, ownerToken: TOKEN, opencodeClient: async () => null })
const base = `http://127.0.0.1:${server.port}`
afterAll(() => void server.stop(true))
const ask = (method: string, path: string, headers: Record<string, string> = {}) =>
    fetch(base + path, { method, headers: { 'x-bismuth-token': shellKey(TOKEN), 'content-type': 'application/json', ...headers }, ...(method === 'POST' && { body: '{}' }) }).then(r => r.status)

describe('the key of a shell', () => {
    test('is another one than the token, and stays what it is', () => {
        expect(shellKey(TOKEN)).not.toContain(TOKEN)
        expect(shellKey(shellKey(TOKEN))).toBe(shellKey(TOKEN))
        expect(shellKey('')).toBe('')
    })

    test('reads the vault, and asks as the person where the CLI does', async () => {
        expect(await ask('GET', '/file?path=mine.md')).toBe(200)
        expect(await ask('GET', '/chat/sessions')).toBe(200)
        expect(await ask('GET', '/chat/sessions', { 'x-bismuth-channel': 'chat' })).toBe(403)
        expect(await ask('GET', '/ui/windows')).toBe(200)
    })

    test('starts no terminal, agrees to no mod and changes no rule', async () => {
        for (const path of ['/terminal?cols=80&rows=24', '/chat', '/ui'])
            expect(await ask('GET', path, { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==' }), path).toBe(403)
        for (const path of ['/mods/switch', '/status-bar/trust', '/set-setting', '/folder-visibility', '/update/apply', '/feedback', '/daemon/cron/run', '/buttons/press', '/agents/provider/config'])
            expect(await ask('POST', path), path).toBe(403)
        for (const path of ['/mods', '/doctor']) expect(await ask('GET', path), path).toBe(403)
        const other = await fetch(`${base}/file?path=mine.md`, { headers: { 'x-bismuth-token': shellKey('another') } })
        expect(other.status).toBe(401)
    })

    test('every route it opens as the person is one that the server has', () => {
        const keys = (server as unknown as { routeKeys: string[] }).routeKeys
        const owned = keys.filter(k => isShellRoute(...(k.split(' ') as [string, string])))
        expect(owned.length).toBe(18)
    })
})

test('where the vault hides something, also since the shell got the key, it opens what an agent of the daemon may see', async () => {
    const hiding = makeVault({ '.settings': '', 'late.md': 'x', 'open.md': 'x' })
    const its = createServer({ vault: hiding, port: 0, ownerToken: TOKEN, opencodeClient: async () => null })
    try {
        const get = (method: string, path: string, body?: object, headers = {}) =>
            fetch(`http://127.0.0.1:${its.port}${path}`, { method, headers: { 'x-bismuth-token': shellKey(TOKEN), 'content-type': 'application/json', ...headers }, ...(body && { body: JSON.stringify(body) }) })
        expect((await get('GET', '/chat/sessions')).status).toBe(200)
        writeFileSync(join(hiding, 'late.md'), '---\nvisibility: chat-only\n---\nWALRUS')
        expect((await get('GET', '/chat/sessions')).status).toBe(403)
        expect((await get('POST', '/chat/visibility', { default: 'all' })).status).toBe(403)
        expect((await get('GET', '/file?path=late.md', undefined, { 'x-bismuth-channel': 'chat' })).status).toBe(403)
        expect(await (await get('POST', '/search/hybrid', { query: 'WALRUS' })).text()).not.toContain('late.md')
        expect((await get('GET', '/file?path=open.md')).status).toBe(200)
    } finally {
        void its.stop(true)
    }
})

describe('the records with that key', () => {
    test('come and go with those of the tokens, and carry no token', () => {
        const rec = { port: 9, vault: '/v/one', pid: process.pid, token: 'secret-token' }
        writeRunRecord(rec)
        expect(readFileSync(runRecordPath('/v/one'), 'utf8')).toContain('secret-token')
        const kept = readFileSync(shellRecordPath('/v/one'), 'utf8')
        expect(kept).not.toContain('secret-token')
        expect(JSON.parse(kept)).toEqual({ ...rec, token: shellKey('secret-token') })
        deleteRunRecord('/v/one')
        expect(() => readFileSync(shellRecordPath('/v/one'))).toThrow()
    })

    test('are read only where the others are shut', () => {
        const had = process.env.BISMUTH_RUN_DIR
        const dir = tempDir('shell-run-')
        process.env.BISMUTH_RUN_DIR = join(dir, 'run')
        mkdirSync(join(dir, 'run-shell'))
        mkdirSync(join(dir, 'run'))
        writeFileSync(shellRecordPath('/v/two'), JSON.stringify({ port: 8, vault: '/v/two', pid: process.pid, token: 'shell-x' }))
        try {
            expect(readRunRecords()).toEqual([])
            process.env[OTHERS_SHUT] = '1'
            expect(tokenForPort(8)).toBe('shell-x')
            expect(runRegistryBlocked()).toBe(false)
        } finally {
            delete process.env[OTHERS_SHUT]
            if (had === undefined) delete process.env.BISMUTH_RUN_DIR
            else process.env.BISMUTH_RUN_DIR = had
        }
    })
})

test.skipIf(process.getuid?.() === 0)('the folder of the tokens is shut to such a shell also with no app open, and that takes nothing from a command', () => {
    const had = process.env.BISMUTH_RUN_DIR
    const dir = join(tempDir('shell-run-'), 'run')
    mkdirSync(dir)
    chmodSync(dir, 0)
    process.env.BISMUTH_RUN_DIR = dir
    try {
        expect(runRegistryBlocked()).toBe(true)
        process.env[OTHERS_SHUT] = '1'
        expect(runRegistryBlocked()).toBe(false)
    } finally {
        chmodSync(dir, 0o700)
        delete process.env[OTHERS_SHUT]
        if (had === undefined) delete process.env.BISMUTH_RUN_DIR
        else process.env.BISMUTH_RUN_DIR = had
    }
})

const canRun = process.platform === 'darwin' || (process.platform === 'linux' && Bun.spawnSync(['sh', '-c', 'bwrap --dev-bind / / true']).exitCode === 0)
test.skipIf(!canRun)('the CLI in such a shell reaches the app, and the shell cannot read the token', async () => {
    const daemon = process.env.BISMUTH_DAEMON_DIR
    process.env.BISMUTH_DAEMON_DIR = tempDir('shell-key-daemon-')
    try {
        const other = makeVault({ '.settings': 'folderVisibility:\n  Private: hidden\n', 'Private/s.md': 'SECRET' })
        writeFileSync(join(process.env.BISMUTH_DAEMON_DIR, 'vaults.json'), JSON.stringify([vault, other]))
        const env = { ...process.env, SHELL: '/bin/bash' }
        const held = closedShell(await withOtherVaults(await buildDenyPaths(vault, 'chat'), vault, 'chat'), vault, { env })!
        const run = async (command: string) => {
            const p = Bun.spawn([held.env.CLAUDE_CODE_SHELL!, '-c', command], { cwd: vault, env: { ...env, BISMUTH_AGENT_CHANNEL: 'chat' }, stdout: 'pipe', stderr: 'pipe' })
            return (await new Response(p.stdout).text()) + (await new Response(p.stderr).text())
        }
        const cli = `'${process.execPath}' ${REPO}/cli/src/index.ts`
        const [cat, windows, chats] = await Promise.all([run(`cat ${dirname(runRecordPath(vault))}/*`), run(`${cli} app windows --vault ${vault}`), run(`${cli} chat list --vault ${vault}`)])
        expect(cat).not.toContain(TOKEN)
        expect(windows.trim()).toBe('[]')
        expect(chats).toContain('sessions')
    } finally {
        if (daemon === undefined) delete process.env.BISMUTH_DAEMON_DIR
        else process.env.BISMUTH_DAEMON_DIR = daemon
    }
}, 30_000)
