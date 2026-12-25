// A note is hidden from agents by the time any feed holds it, however close the request.
import { expect, test } from 'bun:test'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readRunRecords } from '../src/runRegistry'
import { createServer } from '../src/server'
import { createDenyEntries, underDenyList } from '../src/server/denyMemo'
import type { DenyEntry } from '../src/visibility'
import { tempDir } from './helpers'
import { agentFetch, ownerFetch } from './support/ownerFetch'

process.env.BISMUTH_RUN_DIR = tempDir('hidden-at-once-run-')

const entry = (path: string) => ({ path }) as unknown as DenyEntry

test('an answer made while a note was hidden is made again under the new list', async () => {
    let list = [entry('a.md')]
    const under: DenyEntry[][] = []
    const made = await underDenyList(
        async () => list,
        async denied => {
            under.push(denied)
            if (under.length === 1) list = [entry('a.md'), entry('b.md')]
            return denied.length
        },
    )
    expect(made).toBe(2)
    expect(under.length).toBe(2)
})

test('a write that hides nothing more does not start the answer again', async () => {
    let made = 0
    await underDenyList(
        async () => [entry('a.md')],
        async () => made++,
    )
    expect(made).toBe(1)
})

test('a hidden note that is deleted or opened up stays on the list until the feeds have taken it in', async () => {
    const vault = tempDir('vault-')
    for (const n of ['gone', 'opened']) writeFileSync(join(vault, `${n}.md`), '---\nvisibility: hidden\n---\nsecret')
    let version = 0
    const lists = createDenyEntries({ vault, requestChannel: () => 'chat', version: () => version, forget: () => void version++ })
    const listed = async () => (await lists.denyEntriesAfterRead(new Request('http://x'))).map(e => e.rel).sort()
    expect(await listed()).toEqual(['gone.md', 'opened.md'])
    rmSync(join(vault, 'gone.md'))
    writeFileSync(join(vault, 'opened.md'), 'nothing to hide')
    expect(await listed()).toEqual(['gone.md', 'opened.md'])
    lists.feedsFollowed(['other.md', 'opened.md'])
    expect(await listed()).toEqual(['gone.md'])
    lists.feedsFollowed(['gone.md'])
    expect(await listed()).toEqual([])
})

test('a hidden note deleted before an agent first asks is in no answer', async () => {
    const vault = tempDir('vault-')
    writeFileSync(join(vault, 'open.md'), 'open')
    writeFileSync(join(vault, 'secret.md'), '---\nvisibility: hidden\n---\n- [ ] a task')
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    const headers = { 'Content-Type': 'application/json', 'X-Bismuth-Token': readRunRecords().find(r => r.vault === vault)!.token! }
    const tasks = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ spec: { kind: 'tasks' } }) }
    try {
        expect(await (await ownerFetch(`${base}/vault-data`, { headers })).text()).toContain('secret.md')
        expect(await (await ownerFetch(`${base}/rows`, { ...tasks, headers })).text()).toContain('secret.md')
        rmSync(join(vault, 'secret.md'))
        const notes = await (await agentFetch(`${base}/vault-data`)).text()
        expect(notes).toContain('open.md')
        expect(notes).not.toContain('secret.md')
        expect(await (await agentFetch(`${base}/rows`, tasks)).text()).not.toContain('secret.md')
    } finally {
        server.stop(true)
    }
})

test('a note hidden outside the app is in no answer read from the disk', async () => {
    const vault = tempDir('vault-')
    const open = '- [ ] secret task\n\nQ::A #flashcards\n'
    writeFileSync(join(vault, 'all.md'), '---\ntype: base\nsource: { kind: notes }\nview: table\n---\n')
    writeFileSync(join(vault, 'secret.md'), open)
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    const json = { 'Content-Type': 'application/json' }
    const spec = { kind: 'tasks', from: '[[all]]' }
    const asks = [
        () => agentFetch(`${base}/tasks`),
        () => agentFetch(`${base}/cards/all`),
        () => agentFetch(`${base}/rows`, { method: 'POST', headers: json, body: JSON.stringify({ spec }) }),
    ]
    try {
        const holding = async () => (await Promise.all(asks.map(async ask => (await ask()).text()))).map(t => t.includes('secret.md'))
        expect(await holding()).toEqual([true, true, true])
        writeFileSync(join(vault, 'secret.md'), `---\nvisibility: hidden\n---\n${open}`)
        // before the file watcher can have told
        expect(await holding()).toEqual([false, false, false])
    } finally {
        server.stop(true)
    }
})

type Rows = { file: { path: string } }[]

for (const how of ['made hidden', 'switched to hidden'])
    test(`a note ${how} is in no answer to an agent`, async () => {
        const vault = tempDir('vault-')
        const N = 30
        const hidden = '---\nvisibility: hidden\n---\nsecret'
        for (let i = 0; i < 60; i++) writeFileSync(join(vault, `open ${i}.md`), 'open')
        if (how !== 'made hidden') for (let i = 0; i < N; i++) writeFileSync(join(vault, `secret ${i}.md`), 'nothing yet')
        const server = createServer({ vault, port: 0 })
        const base = `http://localhost:${server.port}`
        const owner = { 'X-Bismuth-Token': readRunRecords().find(r => r.vault === vault)!.token! }
        const json = { 'Content-Type': 'application/json' }
        const asks = [
            () => agentFetch(`${base}/vault-data`),
            () => agentFetch(`${base}/rows`, { method: 'POST', headers: json, body: JSON.stringify({ spec: { kind: 'notes' } }) }),
        ]
        try {
            // notes whose write as hidden was answered before the request was sent
            const done = new Set<string>()
            const seen: string[] = []
            let going = true
            let answers = 0
            const poll = async (ask: () => Promise<Response>) => {
                while (going) {
                    const before = how === 'made hidden' ? null : new Set(done)
                    const rows = (await (await ask()).json()) as Rows
                    answers++
                    for (const { file } of rows)
                        if (file.path.startsWith('secret') && (!before || before.has(file.path))) seen.push(file.path)
                }
            }
            const polls = asks.flatMap(a => [poll(a), poll(a), poll(a)])
            for (let i = 0; i < N; i++) {
                const path = `secret ${i}.md`
                const r = await ownerFetch(`${base}/file`, { method: 'PUT', headers: { ...json, ...owner }, body: JSON.stringify({ path, contents: hidden }) })
                expect(r.ok).toBe(true)
                done.add(path)
                for (const had = answers; answers === had; ) await Bun.sleep(1) // one answer at least between two writes
            }
            going = false
            await Promise.all(polls)
            expect(seen).toEqual([])
        } finally {
            server.stop(true)
        }
    })
