// The question about old copies in a running core: the vault is followed, only the person is asked, and an answer that
// fails is asked again.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { $ } from 'bun'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { commitVault, gitEnv } from '../src/backup'
import { AGENT_KEY_HEADER, agentAppKey, agentAskKey } from '../src/ownerToken'
import { createServer } from '../src/server'
import { makeVault, tempDir } from './helpers'

const TOKEN = 'old-copies-token'
const hidden = (text: string) => `---\nvisibility: hidden\n---\n${text}`
let vault: string
let server: Awaited<ReturnType<typeof createServer>>
const ask = (headers: Record<string, string>, body?: unknown) =>
    fetch(`http://127.0.0.1:${server.port}/old-copies`, { headers: { 'content-type': 'application/json', ...headers }, ...(body !== undefined && { method: 'POST', body: JSON.stringify(body) }) })
const owner = { 'x-bismuth-token': TOKEN }
const asks = async () => ((await (await ask(owner)).json()) as { asks: { id: string; paths: string[]; total: number }[] }).asks
const LONG = 'a note with enough words to know it again'
const text = async () => (await $`git -C ${vault} cat-file --batch-all-objects --batch`.env(gitEnv()).quiet()).stdout.toString()

async function until<T>(get: () => Promise<T>, is: (v: T) => boolean): Promise<T> {
    for (let i = 0; ; i++) {
        const v = await get()
        if (is(v) || i > 150) return v
        await Bun.sleep(100)
    }
}

beforeAll(async () => {
    process.env.BISMUTH_DAEMON_DIR = tempDir('old-copies-routes-')
    vault = makeVault({ '.settings': '', 'letter.md': `${LONG} zebra one`, 'plan.md': `${LONG} otter one`, 'open.md': 'heron one' })
    await commitVault(vault, 's1')
    for (const [n, w] of [['letter', 'zebra'], ['plan', 'otter'], ['open', 'heron']]) writeFileSync(join(vault, `${n}.md`), `${LONG} ${w} two`)
    await commitVault(vault, 's2')
    server = createServer({ vault, port: 0, ownerToken: TOKEN, opencodeClient: async () => null })
    // the first look, which asks nothing
    await Bun.sleep(1500)
}, 30_000)
afterAll(() => server.stop(true))

test('a note hidden outside the app is asked about, and only the person sees it and answers', async () => {
    expect(await asks()).toEqual([])
    writeFileSync(join(vault, 'letter.md'), hidden(`${LONG} zebra two`))
    const [one, ...more] = await until(asks, a => a.length > 0)
    expect(more).toEqual([])
    expect(one).toMatchObject({ paths: ['letter.md'], total: 2 })

    const others: Record<string, string>[] = [{}, { 'x-bismuth-token': 'wrong' }, { [AGENT_KEY_HEADER]: agentAppKey(TOKEN) }, { [AGENT_KEY_HEADER]: agentAskKey(TOKEN) }, ...['chat', 'daemon'].map(c => ({ ...owner, 'x-bismuth-channel': c }))]
    for (const headers of others)
        for (const body of [undefined, { id: one!.id, choice: 'delete' }]) {
            const res = await ask(headers, body)
            expect([401, 403, 404], JSON.stringify([headers, body])).toContain(res.status)
            expect(await res.text()).not.toMatch(/letter|zebra/)
        }
    for (const body of [{}, { id: one!.id }, { id: one!.id, choice: 'burn' }, { id: 3, choice: 'keep' }]) expect((await ask(owner, body)).status).toBe(400)
    expect(await text()).toContain(`${LONG} zebra one`)

    // a delete that cannot be done changes nothing and is asked again
    const branch = (await $`git -C ${vault} symbolic-ref HEAD`.env(gitEnv()).quiet()).stdout.toString().trim()
    const head = (await $`git -C ${vault} rev-parse HEAD`.env(gitEnv()).quiet()).stdout.toString()
    writeFileSync(join(vault, '.git', `${branch}.lock`), '')
    const failed = await ask(owner, { id: one!.id, choice: 'delete' })
    expect(failed.status).toBeGreaterThanOrEqual(400)
    expect(await failed.text()).not.toMatch(/zebra/)
    rmSync(join(vault, '.git', `${branch}.lock`))
    expect((await $`git -C ${vault} rev-parse HEAD`.env(gitEnv()).quiet()).stdout.toString()).toBe(head)
    expect((await asks()).map(a => a.id)).toEqual([one!.id])

    expect(await (await ask(owner, { id: one!.id, choice: 'delete' })).json()).toMatchObject({ deleted: 2 })
    const left = await text()
    expect(left).not.toContain(`${LONG} zebra one`)
    for (const t of [`${LONG} otter one`, 'otter two', 'heron one', 'heron two']) expect(left).toContain(t)
    expect(await asks()).toEqual([])
    expect((await ask(owner, { id: one!.id, choice: 'delete' })).status).toBe(404)
}, 60_000)

test('kept copies stay and are not asked about again', async () => {
    writeFileSync(join(vault, 'plan.md'), hidden(`${LONG} otter two`))
    const [one] = await until(asks, a => a.length > 0)
    expect((await ask(owner, { id: one!.id, choice: 'keep' })).status).toBe(200)
    writeFileSync(join(vault, 'plan.md'), hidden(`${LONG} otter three`))
    await Bun.sleep(1500)
    expect(await asks()).toEqual([])
    expect(await text()).toContain(`${LONG} otter one`)
}, 30_000)
