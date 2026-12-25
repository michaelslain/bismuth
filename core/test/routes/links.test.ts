import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from '../../src/server'
import { createLocalBackend } from '../../src/localBackend'
import { LINK_FIXES_FILE } from '../../src/linkFix/store'
import { linkProblemId } from '../../src/linkFix/problems'
import { makeVault, tempDir } from '../helpers'
import { agentFetch, ownerFetch } from '../support/ownerFetch'

process.env.BISMUTH_RUN_DIR = tempDir('bismuth-links-routes-run-')

async function withServer(files: Record<string, string>, run: (c: ReturnType<typeof client>, vault: string) => Promise<void>) {
    const vault = makeVault(files)
    const server = createServer({ vault, port: 0 })
    try {
        await run(client(server.port!), vault)
    } finally {
        server.stop(true)
    }
}

const client = (port: number) => async (path: string, body: unknown, as: 'owner' | 'agent' = 'owner') => {
    const res = await (as === 'owner' ? ownerFetch : agentFetch)(`http://localhost:${port}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
    })
    const text = await res.text()
    return { status: res.status, text, json: () => JSON.parse(text) }
}

const files = {
    'a.md': 'a [[Gone]]\n',
    'b.md': '[[a]]',
    'hid.md': '---\nvisibility: hidden\n---\nsecret [[Gone Too]]\n',
}
const id = linkProblemId('a.md', 'Gone')

describe('/links/*', () => {
    test('accept, undo and refuse an undo of a changed note', async () => {
        await withServer(files, async (post, vault) => {
            const a = await post('/links/accept', { id, path: 'a.md', fix: { kind: 'unlink' } })
            expect(a.status).toBe(200)
            expect(readFileSync(join(vault, 'a.md'), 'utf8')).toBe('a Gone\n')
            const { undo } = a.json()
            expect((await post('/links/undo', { undo })).status).toBe(200)
            expect(readFileSync(join(vault, 'a.md'), 'utf8')).toBe('a [[Gone]]\n')
            const again = await post('/links/undo', { undo })
            expect(again.status).toBe(409)
            expect(again.text).toContain('changed')
            const stale = await post('/links/accept', { id: 'stale', path: 'a.md', fix: { kind: 'unlink' } })
            expect(stale.status).toBe(409)
            expect(stale.text).toContain('changed')
            expect((await post('/links/accept', { id, path: 'a.md', fix: { kind: 'bogus' } })).status).toBe(400)
        })
    })

    test('ignore hides the row, restore brings it back', async () => {
        await withServer(files, async (post) => {
            const rows = async () => (await post('/rows', { spec: { kind: 'links', where: '!ignored' } })).json() as Array<{ note: { link?: string } }>
            expect((await rows()).some(r => r.note.link === 'Gone')).toBe(true)
            expect((await post('/links/ignore', { id, path: 'a.md', ignored: true })).status).toBe(200)
            expect((await rows()).some(r => r.note.link === 'Gone')).toBe(false)
            expect((await post('/links/ignore', { id, path: 'a.md', ignored: false })).status).toBe(200)
            expect((await rows()).some(r => r.note.link === 'Gone')).toBe(true)
        })
    })

    test('an agent channel follows the write gate: a hidden note is refused, a visible one is writable', async () => {
        await withServer(files, async (post, vault) => {
            const hid = await post('/links/accept', { id: linkProblemId('hid.md', 'Gone Too'), path: 'hid.md', fix: { kind: 'unlink' } }, 'agent')
            expect(hid.status).toBe(403)
            expect(readFileSync(join(vault, 'hid.md'), 'utf8')).toContain('[[Gone Too]]')
            expect((await post('/links/ignore', { id: 'x', path: 'hid.md', ignored: true }, 'agent')).status).toBe(404)
            expect((await post('/links/accept', { id, path: 'a.md', fix: { kind: 'retarget', to: 'hid.md' } }, 'agent')).status).toBe(404)
            expect((await post('/links/accept', { id, path: 'a.md', fix: { kind: 'unlink' } }, 'agent')).status).toBe(200)
        })
    })

    test('an agent\'s fix answers as if hidden notes were not there, and leaves them alone', async () => {
        const visible = { 'index.md': '[[Zed]] [[Deep]]\n', 'Kant.md': '[[index]]\n', 'alone.md': 'hello\n' }
        const hid = '---\nvisibility: hidden\n---\nsecret [[alone]]\n'
        const hiddenNotes = { 'Zed.md': hid, 'sub/Deep.md': hid }
        const fixes = [
            { path: 'index.md', link: 'Zed', fix: { kind: 'unlink' } },
            { path: 'index.md', link: 'Zed', fix: { kind: 'retarget', to: 'Kant.md' } },
            { path: 'index.md', link: 'Deep', fix: { kind: 'create', path: 'Deep.md' } },
            // only a hidden note links to it
            { path: 'alone.md', link: '', fix: { kind: 'relate', to: 'Kant.md' } },
        ]
        for (const { path, link, fix } of fixes) {
            const body = { id: linkProblemId(path, link), path, fix }
            const answers: { status: number; text: string }[] = []
            for (const notes of [{ ...visible, ...hiddenNotes }, visible])
                await withServer(notes, async (post, vault) => {
                    if (notes !== visible) expect((await post('/links/accept', body)).status).toBe(409) // no problem of the owner's
                    const { status, text } = await post('/links/accept', body, 'agent')
                    answers.push({ status, text })
                    if (notes !== visible) for (const p of Object.keys(hiddenNotes)) expect(readFileSync(join(vault, p), 'utf8')).toBe(hid)
                })
            expect(answers[0]!.status).toBe(200)
            expect(answers[0]).toEqual(answers[1]!)
        }
        // making the hidden note itself is refused, in any case, and it is not written over
        await withServer({ ...visible, 'index.md': '[[Zed]] [[zed]]\n', ...hiddenNotes }, async (post, vault) => {
            const make = (name: string) =>
                post('/links/accept', { id: linkProblemId('index.md', name), path: 'index.md', fix: { kind: 'create', path: `${name}.md` } }, 'agent')
            expect((await make('Zed')).status).toBe(403)
            await make('zed') // another file where the disk tells case apart
            expect(readFileSync(join(vault, 'Zed.md'), 'utf8')).toBe(hid)
        })
    })

    test('suggest and base are the owner\'s; suggest takes at most 20 ids; the base is made once', async () => {
        await withServer(files, async (post, vault) => {
            expect((await post('/links/suggest', { ids: [id] }, 'agent')).status).toBe(403)
            expect((await post('/links/base', {}, 'agent')).status).toBe(403)
            expect((await post('/links/suggest', { ids: Array.from({ length: 21 }, (_, i) => `i${i}`) })).status).toBe(400)
            expect((await post('/links/suggest', { ids: [] })).status).toBe(400)
            const first = await post('/links/base', {})
            expect(first.json()).toEqual({ path: 'broken and lonely notes.base.jsonl', created: true })
            expect((await post('/links/base', {})).json()).toEqual({ path: 'broken and lonely notes.base.jsonl', created: false })
            expect(readFileSync(join(vault, 'broken and lonely notes.base.jsonl'), 'utf8')).toContain('"source":"links where !ignored"')
        })
    })
})

/** Every SSE change event's paths, kept live. */
function collectPaths(base: string): { paths: string[][]; stop: () => void } {
    const paths: string[][] = []
    const ac = new AbortController()
    void (async () => {
        try {
            const res = await ownerFetch(`${base}/events`, { signal: ac.signal })
            const reader = res.body!.getReader()
            const dec = new TextDecoder()
            let buf = ''
            for (;;) {
                const { value, done } = await reader.read()
                if (done) return
                buf += dec.decode(value)
                const frames = buf.split('\n\n')
                buf = frames.pop() ?? ''
                for (const f of frames) if (f.startsWith('data: ')) paths.push(JSON.parse(f.slice(6)).paths)
            }
        } catch {
            // aborted
        }
    })()
    return { paths, stop: () => ac.abort() }
}

describe('what a change event carries', () => {
    test('the HTTP ignore route announces the store file, so an open links view refetches', async () => {
        const vault = makeVault(files)
        const server = createServer({ vault, port: 0 })
        const ev = collectPaths(`http://localhost:${server.port}`)
        try {
            await new Promise(r => setTimeout(r, 200))
            await client(server.port!)('/links/ignore', { id, path: 'a.md', ignored: true })
            for (let i = 0; i < 40 && !ev.paths.some(p => p.includes(LINK_FIXES_FILE)); i++) await new Promise(r => setTimeout(r, 50))
            expect(ev.paths.some(p => p.includes(LINK_FIXES_FILE))).toBe(true)
        } finally {
            ev.stop()
            server.stop(true)
        }
    })

    test('the in-process backend announces it too', async () => {
        const backend = createLocalBackend({ vault: makeVault(files) })
        const seen: string[][] = []
        backend.subscribe(e => seen.push(e.paths))
        await backend.dispatch('POST', '/links/ignore', { id, path: 'a.md', ignored: true })
        expect(seen).toEqual([[LINK_FIXES_FILE]])
    })
})
