// Owner routes that write vault files outside mutatingHandler note what they write as the person's
// own, so a daemon run with a shell call open at the time never claims it. One table, every route.
import { test, expect, beforeAll, afterAll } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from '../src/server'
import { tempDir } from './helpers'
import { recordingEnded, recordingStarted, userWritesBetween } from '../src/daemonRuns/userWrites'

const TOKEN = 'owner-writes-token'
const saved: Record<string, string | undefined> = {}
const set = (k: string, v: string) => {
    saved[k] = process.env[k]
    process.env[k] = v
}
beforeAll(() => {
    set('BISMUTH_OWNER_TOKEN', TOKEN)
    set('BISMUTH_GCAL_DIR', tempDir('bismuth-ow-gcal-'))
    set('BISMUTH_DAEMON_DIR', tempDir('bismuth-ow-daemon-'))
    // the doctor reads this machine's home: point it at an empty one
    set('HOME', tempDir('bismuth-ow-home-'))
})
afterAll(() => {
    for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
    }
})

const put = (vault: string, rel: string, text: string) => {
    mkdirSync(join(vault, rel, '..'), { recursive: true })
    writeFileSync(join(vault, rel), text)
}

// [route, body, the path a note must cover]
const ROUTES: [string, Record<string, unknown>, string][] = [
    ['/daemon/name', { name: 'Ada' }, '.daemon/identity.md'],
    ['/daemon/cron/toggle', { name: 'tidy', enabled: false }, '.daemon/crons'],
    ['/daemon/cron/template', { id: 'weekly-review' }, '.daemon/crons'],
    ['/daemon/cron/delete', { name: 'tidy' }, '.daemon/crons'],
    ['/daemon/process/toggle', { name: 'svc', enabled: true }, '.daemon/processes'],
    ['/daemon/process/delete', { name: 'svc' }, '.daemon/processes'],
    ['/chat/visibility', { default: 'chat-only' }, '.settings'],
    ['/chat/visibility', { default: 'chat-only' }, '.daemon/memory'],
    ['/chat/delete', { sessionIds: ['no-such-chat'] }, '.daemon/memory'],
    ['/chat/delete', { sessionIds: ['no-such-chat'] }, '.settings'],
    ['/chat/delete', { scope: 'daemon' }, '.daemon/memory'],
    ['/chat/delete', { scope: 'daemon' }, '.settings'],
    ['/jot', { text: 'a thought' }, 'Inbox.md'],
    // nothing is repaired (`only` names no finding); a repair can touch any file, so the note is the whole vault
    ['/doctor/fix', { only: [] }, ''],
]

test('every owner route that writes vault files notes its paths as the person writing', async () => {
    const vault = tempDir('bismuth-ow-vault-')
    put(vault, '.daemon/crons/tidy.md', '---\nname: tidy\non: file-change\nwatch: inbox.md\n---\n\nx\n')
    put(vault, '.daemon/processes/svc.md', '---\nname: svc\ncommand: echo\n---\n')
    const server = createServer({ vault, port: 0 })
    recordingStarted(vault, 'a-run')
    try {
        for (const [route, body, path] of ROUTES) {
            // a note ends on a whole millisecond: let the route before this one pass
            await Bun.sleep(5)
            const before = Date.now() - 1
            const res = await fetch(`http://localhost:${server.port}${route}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Bismuth-Token': TOKEN },
                body: JSON.stringify(body),
            })
            expect([route, res.status, await res.text()].slice(0, 2)).toEqual([route, 200])
            expect([route, userWritesBetween(vault, before, Date.now() + 1000).has(path)]).toEqual([route, true])
        }
    } finally {
        recordingEnded(vault, 'a-run')
        server.stop(true)
    }
})

test('a refused write (unknown cron) still ends its note, and an agent channel notes nothing', async () => {
    const vault = tempDir('bismuth-ow-vault2-')
    const server = createServer({ vault, port: 0 })
    recordingStarted(vault, 'a-run')
    try {
        const call = (headers: Record<string, string>) =>
            fetch(`http://localhost:${server.port}/daemon/cron/delete`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...headers },
                body: JSON.stringify({ name: 'nope' }),
            })
        const before = Date.now() - 1
        expect((await call({ 'X-Bismuth-Token': TOKEN })).status).toBe(404)
        expect((await call({ 'X-Bismuth-Token': TOKEN, 'X-Bismuth-Channel': 'chat' })).status).toBe(403)
        const at = Date.now() + 1000
        // the first note is over: a later window sees nothing of it
        expect(userWritesBetween(vault, at, at + 1000).size).toBe(0)
        expect(userWritesBetween(vault, before, at).has('.daemon/crons')).toBe(true)
    } finally {
        recordingEnded(vault, 'a-run')
        server.stop(true)
    }
})

test('a jot saved as its own note is noted as the person writing, for the run beside it', async () => {
    const vault = tempDir('bismuth-ow-jots-')
    put(vault, '.settings', 'jot:\n  separateNotes: true\n')
    const server = createServer({ vault, port: 0 })
    recordingStarted(vault, 'a-run')
    try {
        const before = Date.now() - 1
        const res = await fetch(`http://localhost:${server.port}/jot`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Bismuth-Token': TOKEN },
            body: JSON.stringify({ text: 'a thought' }),
        })
        expect(await res.json()).toEqual({ path: 'Jots/a thought.md', place: 'Jots' })
        // Its folder and no more, so the run still owns what it wrote elsewhere meanwhile.
        expect([...userWritesBetween(vault, before, Date.now() + 1000)]).toEqual(['Jots'])
    } finally {
        recordingEnded(vault, 'a-run')
        server.stop(true)
    }
})
