// POST /update/apply: a plain apply stays open to every caller, `{ reset: true }` (which moves the
// clone's branch) and `{ toRelease: true }` (which replaces a source build with a release) are owner-only.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { createServer } from '../src/server'
import { makeVault, tempDir } from './helpers'
import { agentFetch, ownerFetch } from './support/ownerFetch'
import { endSession, registerSession, resetRelay } from '../src/relay'

const TOKEN = 'owner-token-for-update-apply-test'
const KEYS = [
    'BISMUTH_RUN_DIR',
    'BISMUTH_DAEMON_DIR',
    'BISMUTH_INSTALL_SRC',
    'BISMUTH_NO_BOOT_DOCTOR',
    'BISMUTH_OWNER_TOKEN',
    'HOME',
] as const
const saved: Partial<Record<(typeof KEYS)[number], string | undefined>> = {}
beforeEach(() => {
    for (const k of KEYS) saved[k] = process.env[k]
    process.env.BISMUTH_RUN_DIR = tempDir('update-apply-run-')
    process.env.BISMUTH_DAEMON_DIR = tempDir('update-apply-machine-')
    delete process.env.BISMUTH_INSTALL_SRC
    process.env.BISMUTH_NO_BOOT_DOCTOR = '1'
    process.env.BISMUTH_OWNER_TOKEN = TOKEN
    process.env.HOME = tempDir('update-apply-home-')
})
afterEach(() => {
    for (const k of KEYS)
        if (saved[k] === undefined) delete process.env[k]
        else process.env[k] = saved[k]
})

test('reset to upstream is owner-only; a plain apply is not gated', async () => {
    const server = createServer({ vault: makeVault({ 'a.md': '# a\n' }), port: 0 })
    const post = (body: unknown, headers: Record<string, string>) =>
        (headers['X-Bismuth-Token'] === TOKEN ? ownerFetch : agentFetch)(`http://localhost:${server.port}/update/apply`, {
            method: 'POST',
            body: JSON.stringify(body),
            headers,
        })
    try {
        expect((await post({ reset: true }, {})).status).toBe(403)
        expect(
            (await post({ reset: true }, { 'X-Bismuth-Channel': 'chat' })).status,
        ).toBe(403)
        // not a source build here, so both answer with the "unavailable" error phase
        const owner = await post({ reset: true }, { 'X-Bismuth-Token': TOKEN })
        expect(owner.status).toBe(200)
        expect((await owner.json()).phase).toBe('error')
        const plain = await post({}, {})
        expect(plain.status).toBe(200)
        expect((await plain.json()).message).toContain('self-update unavailable')
    } finally {
        server.stop(true)
    }
})

test('switching to releases is owner-only', async () => {
    const server = createServer({ vault: makeVault({ 'a.md': '# a\n' }), port: 0 })
    const url = `http://localhost:${server.port}/update/apply`
    const body = JSON.stringify({ toRelease: true })
    try {
        expect((await agentFetch(url, { method: 'POST', body })).status).toBe(403)
        expect((await agentFetch(url, { method: 'POST', body }, 'daemon')).status).toBe(403)
        // not a source build here, so the owner gets the "unavailable" error phase
        const owner = await ownerFetch(url, { method: 'POST', body })
        expect(owner.status).toBe(200)
        expect(await owner.json()).toEqual({
            phase: 'error',
            message: 'self-update unavailable (not a bundled source build)',
        })
    } finally {
        server.stop(true)
    }
})

test('cancel with nothing running answers with the current phase', async () => {
    const server = createServer({ vault: makeVault({ 'a.md': '# a\n' }), port: 0 })
    try {
        const r = await ownerFetch(`http://localhost:${server.port}/update/cancel`, {
            method: 'POST',
        })
        expect(r.status).toBe(200)
        const body = await r.json()
        expect(body.phase).not.toBe('cancelled')
        expect(body.cancelling).toBeUndefined()
    } finally {
        server.stop(true)
    }
})

test('status says whether this copy updates by itself: the written setting, else off for a non-release build', async () => {
    const statusOf = async (files: Record<string, string>) => {
        const server = createServer({ vault: makeVault({ 'a.md': '# a\n', ...files }), port: 0 })
        try {
            const r = await ownerFetch(`http://localhost:${server.port}/update/status`)
            expect(r.status).toBe(200)
            return (await r.json()) as { auto?: boolean; release?: unknown }
        } finally {
            server.stop(true)
        }
    }
    const plain = await statusOf({})
    expect(plain.release).toBeUndefined()
    expect(plain.auto).toBe(false)
    expect((await statusOf({ '.settings': 'update:\n  autoUpdate: true\n' })).auto).toBe(true)
})

test('status says an agent runs in an app terminal, so an automatic update waits for it', async () => {
    resetRelay()
    const server = createServer({ vault: makeVault({ 'a.md': '# a\n' }), port: 0 })
    const busy = async () => {
        const r = await ownerFetch(`http://localhost:${server.port}/update/status`)
        return ((await r.json()) as { busy?: boolean }).busy
    }
    try {
        expect(await busy()).toBe(false)
        registerSession({ sessionId: 's1', terminalId: 't1', cwd: '/tmp' })
        expect(await busy()).toBe(true)
        endSession('s1')
        expect(await busy()).toBe(false)
    } finally {
        resetRelay()
        server.stop(true)
    }
})
