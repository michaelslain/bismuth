// core/test/linkFix/e2e.test.ts
// The link-fix flow end to end on a generated vault: the real server over HTTP, and a fake ACP agent
// binary (named `cline`, first on PATH, chosen by the vault's `chat.provider`) standing in for the
// vault's ai. Nothing here reaches a real model or the user's vault.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from '../../src/server'
import { linkProblemId } from '../../src/linkFix/problems'
import { makeVault, tempDir } from '../helpers'
import { agentFetch, ownerFetch } from '../support/ownerFetch'

process.env.BISMUTH_RUN_DIR = tempDir('bismuth-links-e2e-run-')

// ---------------------------------------------------------------------------------------------
// the fake ai: a minimal ACP agent. It logs each prompt it is sent and answers every <problem> by a
// rule (target or note path -> the candidate it picks, or unlink / create / leave).
// ---------------------------------------------------------------------------------------------
const AGENT = `
import { appendFileSync, readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
const out = o => process.stdout.write(JSON.stringify(o) + '\\n')
const respond = (id, result) => out({ jsonrpc: '2.0', id, result })
const rules = () => JSON.parse(readFileSync(process.env.FAKE_RULES, 'utf8'))
function answer(prompt) {
    const r = rules()
    const lines = []
    for (const m of prompt.matchAll(/<problem id="([^"]+)" kind="([^"]+)" note="([^"]+)"(?: link="([^"]*)")?[^>]*>([\\s\\S]*?)<\\/problem>/g)) {
        const [, id, kind, note, link, body] = m
        const key = kind === 'broken link' ? link : note
        const want = r[key]
        const cands = [...body.matchAll(/^(\\d+)\\. (.+)$/gm)].map(c => [Number(c[1]), c[2]])
        let pick = want
        if (want === undefined) pick = cands.length ? cands[0][0] : 'unlink'
        else if (typeof want === 'string' && cands.some(c => c[1] === want)) pick = cands.find(c => c[1] === want)[0]
        lines.push(JSON.stringify({ id, pick, reason: 'by rule' }))
    }
    return lines.join('\\n')
}
createInterface({ input: process.stdin }).on('line', raw => {
    let msg
    try { msg = JSON.parse(raw) } catch { return }
    const { method, params, id } = msg
    if (method === 'initialize') return respond(id, { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: false, audio: false, embeddedContext: false } }, agentInfo: { name: 'fake', version: '0' }, authMethods: [] })
    if (method === 'session/new') return respond(id, { sessionId: 'fake-session', configOptions: [{ id: 'model-config', name: 'Model', category: 'model', type: 'select', options: [{ value: 'm', name: 'M' }], currentValue: 'm' }] })
    if (method === 'session/prompt') {
        const text = (params.prompt ?? []).map(p => p.text ?? '').join('\\n')
        appendFileSync(process.env.FAKE_PROMPT_LOG, JSON.stringify(text) + '\\n')
        out({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: answer(text) } } } })
        return respond(id, { stopReason: 'end_turn' })
    }
    if (id !== undefined) respond(id, {})
})
`

let stubDir = ''
let promptLog = ''
let rulesFile = ''
const saved: Record<string, string | undefined> = {}

beforeAll(() => {
    const dir = tempDir('bismuth-links-e2e-ai-')
    stubDir = join(dir, 'bin')
    mkdirSync(stubDir)
    writeFileSync(join(dir, 'agent.ts'), AGENT)
    writeFileSync(join(stubDir, 'cline'), `#!/bin/bash\nexec ${JSON.stringify(process.execPath)} run ${JSON.stringify(join(dir, 'agent.ts'))} "$@"\n`)
    chmodSync(join(stubDir, 'cline'), 0o755)
    promptLog = join(dir, 'prompts.jsonl')
    rulesFile = join(dir, 'rules.json')
    for (const k of ['PATH', 'CLINE_DIR', 'FAKE_RULES', 'FAKE_PROMPT_LOG']) saved[k] = process.env[k]
    process.env.PATH = `${stubDir}:${saved.PATH ?? ''}`
    process.env.CLINE_DIR = join(dir, 'cline-home')
    process.env.FAKE_RULES = rulesFile
    process.env.FAKE_PROMPT_LOG = promptLog
})
afterAll(() => {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]
    else process.env[k] = v
})

const setRules = (r: Record<string, string | number>) => {
    writeFileSync(rulesFile, JSON.stringify(r))
    writeFileSync(promptLog, '')
}
const prompts = (): string[] =>
    readFileSync(promptLog, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map(l => JSON.parse(l) as string)

// ---------------------------------------------------------------------------------------------
// the vault
// ---------------------------------------------------------------------------------------------
const PNG = '\x89PNG fake image bytes'
const files: Record<string, string> = {
    '.settings': 'chat:\n  provider: cline\n',
    // targets that resolve
    'Kant.md': '# Kant\nthe critique\n',
    'Hegel.md': 'reads [[Kant]]\n',
    'pic.png': PNG,
    'pic.png.md': '---\ntags: [img]\n---\n', // a binary's companion note: not lonely, not a problem
    'Tasks board.base.jsonl': '{"type":"base","view":"table","source":"notes"}\n',
    'docs/readme.md': 'docs start [[hub]]\n',
    'a/Twin.md': 'twin a [[hub]]\n',
    'b/Twin.md': 'twin b [[hub]]\n',
    'a.b*c (x).md': 'regex name [[hub]]\n',
    'archive/Moved Note.md': 'moved here [[hub]]\n',
    // problems (LF)
    'hub.md': 'see [[Kantt]] and [[Hegel]] and [[Tasks board]] and [[docs]] and [[Kant#Kant]]\nend',
    'fm.md': '---\n# a comment\nrelated: "[[Kantt2]]"\nsee:\n  - "[[Kantt2]]"\n  - "[[Kant]]"\naliases: [Foo]\n---\n# Heading\nbody [[Kant#Heading]]\n',
    'embed.md': 'x ![[pic-missing.png]] and ![[pic.png]]\n',
    'code.md': '```\n[[In Code]]\n```\nand `[[Inline Code]]` and [[Real Broken]]\n',
    'table.md': '| a | b |\n|---|---|\n| [[Tbl Gone\\|t]] | x |\n',
    'mover.md': 'it moved: [[old/Moved Note]]\n',
    'twinlink.md': 'which twin? [[Twinz]]\n',
    'reg.md': 'see [[a.b*c (y)]] and [[a.b*c (y)|alias]]\n',
    'create.md': 'an idea: [[Brand New Idea]]\n',
    'multi.md': 'one [[Gone One]] and two [[Gone Two]] with a tail\nlast line',
    'edit.md': 'before [[Edit Gone]] after\n',
    // a note whose only links are broken counts as lonely unless something links to it: the index does
    'index.md': '[[fm]] [[embed]] [[code]] [[table]] [[mover]] [[twinlink]] [[reg]] [[create]] [[multi]] [[edit]] [[crlf]] [[zlink]] [[wlink]] [[Zebra Ledger]] [[Walrus Notes]] [[hub]]\n',
    'Island.md': 'nothing links here and it links to nothing\n',
    // CRLF
    'crlf.md': 'line one\r\nsee [[Missing Topic|the topic]] here\r\nend\r\n',
    // hidden from ai, and the notes that would be tempting candidates for it
    'Zebra Ledger.md': '---\nvisibility: hidden\n---\nSECRET-HIDDEN-BODY [[Hid Gone]]\n',
    'Walrus Notes.md': '---\nvisibility: chat-only\n---\nSECRET-CHATONLY-BODY [[Chat Gone]]\n',
    'zlink.md': 'close to a hidden name: [[Zebra Ledgr]]\n',
    'wlink.md': 'close to a chat-only name: [[Walrus Note]]\n',
}
const SECRETS = ['Zebra Ledger', 'Walrus Notes', 'SECRET-HIDDEN-BODY', 'SECRET-CHATONLY-BODY', 'Hid Gone', 'Chat Gone']

// what the owner sees as a problem, hidden notes included (the owner may edit them)
const VISIBLE_BROKEN = [
    'hub.md|Kantt', 'fm.md|Kantt2', 'embed.md|pic-missing.png', 'code.md|Real Broken', 'table.md|Tbl Gone', 'mover.md|old/Moved Note',
    'twinlink.md|Twinz', 'reg.md|a.b*c (y)', 'create.md|Brand New Idea', 'multi.md|Gone One', 'multi.md|Gone Two', 'edit.md|Edit Gone',
    'crlf.md|Missing Topic', 'zlink.md|Zebra Ledgr', 'wlink.md|Walrus Note',
]
// a visible note's own words that lead only to a hidden note: broken to whoever may not see that note
const LEADS_TO_HIDDEN = ['index.md|Zebra Ledger', 'index.md|Walrus Notes']
const HIDDEN_BROKEN = ['Zebra Ledger.md|Hid Gone', 'Walrus Notes.md|Chat Gone']

type Row = { file: { path: string }; note: Record<string, unknown>; linkFix: { id: string; fix?: { kind: string; to?: string; path?: string }; by?: string } }

async function withServer(run: (api: Api, vault: string) => Promise<void>, held = files) {
    const vault = makeVault(held)
    const server = createServer({ vault, port: 0 })
    try {
        await run(api(server.port!), vault)
    } finally {
        server.stop(true)
    }
}
type Api = ReturnType<typeof api>
const api = (port: number) => {
    const post = async (path: string, body: unknown, as: 'owner' | 'agent' = 'owner') => {
        const res = await (as === 'owner' ? ownerFetch : agentFetch)(`http://localhost:${port}${path}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
        })
        const text = await res.text()
        return { status: res.status, text, json: () => JSON.parse(text) }
    }
    const rows = async (where = '!ignored', as: 'owner' | 'agent' = 'owner') => (await post('/rows', { spec: { kind: 'links', where } }, as)).json() as Row[]
    return { post, rows }
}
const keyOf = (r: Row) => `${r.file.path}|${(r.note.link as string | undefined) ?? ''}`
const rowFor = (rows: Row[], path: string, link = '') => rows.find(r => r.file.path === path && ((r.note.link as string | undefined) ?? '') === link)!
const idOf = (path: string, link = '') => linkProblemId(path, link)
/** The rows without the times of their files, which differ from one vault to the next. */
const timeless = (rows: Row[]) => rows.map(r => ({ ...r, file: { ...r.file, mtime: 0, ctime: 0 } }))
const read = (vault: string, p: string) => readFileSync(join(vault, p), 'utf8')

/** Every file in the vault by hash, but for the two things a fix legitimately writes beside the notes:
 *  the fix log `.daemon/link-fixes.jsonl` and the trash (an undone `create` moves its note there);
 *  and the watcher's own probe file, which is not the vault's. */
function tree(vault: string): Record<string, string> {
    const out: Record<string, string> = {}
    const walk = (rel: string) => {
        for (const name of readdirSync(join(vault, rel)).sort()) {
            const p = rel ? `${rel}/${name}` : name
            // the server's file watcher also drops a short-lived `.bismuth-watch-probe-*` file in the root
            if (p === '.trash' || p === '.daemon/link-fixes.jsonl' || p.startsWith('.bismuth-watch-probe-')) continue
            if (statSync(join(vault, p)).isDirectory()) walk(p)
            else out[p] = createHash('sha256').update(readFileSync(join(vault, p))).digest('hex')
        }
    }
    walk('')
    return out
}

const RULES = {
    Kantt: 'Kant.md', Kantt2: 'Kant.md', Twinz: 'a/Twin.md', 'a.b*c (y)': 'a.b*c (x).md', 'Real Broken': 'unlink', 'Tbl Gone': 'leave',
    'Missing Topic': 'create', 'Brand New Idea': 'create', 'Zebra Ledgr': 'unlink', 'Walrus Note': 'unlink',
}

describe('link fixes on a real vault', () => {
    test('the base lists the planted problems and nothing else', async () => {
        await withServer(async ({ rows, post }) => {
            const all = await rows()
            const broken = all.filter(r => r.note.problem === 'broken link').map(keyOf).sort()
            const lonely = all.filter(r => r.note.problem === 'lonely note').map(keyOf).sort()
            expect(broken).toEqual([...VISIBLE_BROKEN, ...HIDDEN_BROKEN].sort())
            expect(lonely).toEqual(['Island.md|'])
            // order: broken links first, then lonely notes
            expect(all.map(r => r.note.problem)).toEqual([...all.map(r => r.note.problem)].sort((a, b) => (a === b ? 0 : a === 'broken link' ? -1 : 1)))
            // not problems: code, a folder, a base, a present image, the companion note
            for (const nope of ['In Code', 'Inline Code', 'docs', 'Tasks board', 'pic.png', 'Kant#Kant']) expect(all.some(r => r.note.link === nope)).toBe(false)
            expect(all.some(r => r.file.path === 'pic.png.md')).toBe(false)
            // the free fix: the moved note is found without any ai
            const moved = rowFor(all, 'mover.md', 'old/Moved Note')
            expect(moved.note.fix).toBe('link to Moved Note')
            expect(moved.note['suggested by']).toBe('bismuth')
            expect(all.filter(r => r.note.fix !== undefined).map(keyOf)).toEqual(['mover.md|old/Moved Note'])
            // the agent channel does not see a note hidden from it
            const agent = (await rows('!ignored', 'agent')).map(keyOf)
            for (const h of HIDDEN_BROKEN) expect(agent).not.toContain(h)
            void post
        })
    })

    test('suggest fills the rows; accept fixes the note on disk, byte for byte elsewhere; undo restores the tree', async () => {
        await withServer(async ({ rows, post }, vault) => {
            setRules(RULES)
            const before = tree(vault)
            const open = (await rows()).filter(r => !r.note.fix)
            const ids = open.map(r => r.linkFix.id).slice(0, 20)
            const s = await post('/links/suggest', { ids })
            expect(s.status).toBe(200)
            const { suggested, failed } = s.json()
            expect(suggested + failed).toBeGreaterThan(0)
            expect(failed).toBe(0)
            const filled = await rows()
            const by = (p: string, l = '') => rowFor(filled, p, l)
            expect(by('hub.md', 'Kantt').linkFix.fix).toEqual({ kind: 'retarget', to: 'Kant.md' })
            expect(by('hub.md', 'Kantt').note['suggested by']).toBe('ai')
            expect(by('hub.md', 'Kantt').note.fix).toBe('link to Kant')
            expect(by('twinlink.md', 'Twinz').linkFix.fix).toEqual({ kind: 'retarget', to: 'a/Twin.md' })
            expect(by('twinlink.md', 'Twinz').note.fix).toBe('link to a/Twin') // two notes share the name
            expect(by('code.md', 'Real Broken').linkFix.fix).toEqual({ kind: 'unlink' })
            expect(by('code.md', 'Real Broken').note.fix).toBe('turn into plain text')
            expect(by('table.md', 'Tbl Gone').linkFix.fix).toEqual({ kind: 'leave' })
            expect(by('table.md', 'Tbl Gone').note.fix).toBe('leave as it is')
            expect(by('crlf.md', 'Missing Topic').linkFix.fix).toEqual({ kind: 'create', path: 'Missing Topic.md' })
            expect(by('crlf.md', 'Missing Topic').note.fix).toBe('make the note Missing Topic')
            const island = by('Island.md').linkFix.fix as { kind: string; to: string }
            expect(island.kind).toBe('relate')
            expect(island.to).toMatch(/\.md$/)
            expect(island.to).not.toMatch(/Zebra Ledger|Walrus Notes|Island/)
            expect(by('Island.md').note.fix).toBe(`relate to ${island.to.replace(/^.*\//, '').replace(/\.md$/, '')}`)
            // suggesting wrote only the store
            expect(tree(vault)).toEqual(before)

            // accept each, check the note on disk
            const acc = (path: string, link: string, fix: unknown) => post('/links/accept', { id: idOf(path, link), path, fix })
            const undos: { undo: unknown }[] = []
            const take = async (path: string, link: string, fix: unknown) => {
                const r = await acc(path, link, fix)
                expect(r.status).toBe(200)
                undos.push(r.json())
            }
            await take('hub.md', 'Kantt', { kind: 'retarget', to: 'Kant.md' })
            expect(read(vault, 'hub.md')).toBe(files['hub.md']!.replace('[[Kantt]]', '[[Kant|Kantt]]')) // a bare link keeps its old words as the alias
            await take('fm.md', 'Kantt2', { kind: 'retarget', to: 'Kant.md' })
            expect(read(vault, 'fm.md')).toBe(files['fm.md']!.replaceAll('[[Kantt2]]', '[[Kant|Kantt2]]')) // comment, quotes, list kept
            await take('twinlink.md', 'Twinz', { kind: 'retarget', to: 'a/Twin.md' })
            expect(read(vault, 'twinlink.md')).toBe('which twin? [[a/Twin|Twinz]]\n')
            await take('reg.md', 'a.b*c (y)', { kind: 'retarget', to: 'a.b*c (x).md' })
            expect(read(vault, 'reg.md')).toBe('see [[a.b*c (x)|a.b*c (y)]] and [[a.b*c (x)|alias]]\n')
            await take('mover.md', 'old/Moved Note', { kind: 'retarget', to: 'archive/Moved Note.md' })
            expect(read(vault, 'mover.md')).toBe('it moved: [[Moved Note]]\n')
            await take('crlf.md', 'Missing Topic', { kind: 'unlink' })
            expect(read(vault, 'crlf.md')).toBe('line one\r\nsee the topic here\r\nend\r\n') // CRLF kept, words kept
            await take('code.md', 'Real Broken', { kind: 'unlink' })
            expect(read(vault, 'code.md')).toBe('```\n[[In Code]]\n```\nand `[[Inline Code]]` and Real Broken\n') // code untouched
            await take('table.md', 'Tbl Gone', { kind: 'unlink' })
            expect(read(vault, 'table.md')).toBe('| a | b |\n|---|---|\n| t | x |\n')
            await take('embed.md', 'pic-missing.png', { kind: 'unlink' })
            expect(read(vault, 'embed.md')).toContain('![[pic.png]]') // the present image keeps its embed
            await take('multi.md', 'Gone One', { kind: 'unlink' })
            expect(read(vault, 'multi.md')).toBe('one Gone One and two [[Gone Two]] with a tail\nlast line') // no trailing newline kept
            await take('create.md', 'Brand New Idea', { kind: 'create', path: 'Brand New Idea.md' })
            expect(existsSync(join(vault, 'Brand New Idea.md'))).toBe(true)
            await take('Island.md', '', { kind: 'relate', to: 'Kant.md' })
            expect(read(vault, 'Island.md')).toContain('related')
            expect(read(vault, 'Island.md')).toContain('[[Kant]]')
            expect(read(vault, 'Island.md')).toContain('nothing links here and it links to nothing\n')

            // fixed rows are gone
            const left = (await rows()).map(keyOf)
            for (const k of ['hub.md|Kantt', 'fm.md|Kantt2', 'reg.md|a.b*c (y)', 'create.md|Brand New Idea', 'Island.md|']) expect(left).not.toContain(k)

            // undo, last first: the whole tree is what it was
            for (const u of undos.reverse()) expect((await post('/links/undo', u)).status).toBe(200)
            expect(tree(vault)).toEqual(before)
        })
    })

    test('ignore hides a row and restore brings it back', async () => {
        await withServer(async ({ rows, post }) => {
            const id = idOf('edit.md', 'Edit Gone')
            expect((await rows()).map(keyOf)).toContain('edit.md|Edit Gone')
            expect((await post('/links/ignore', { id, path: 'edit.md', ignored: true })).status).toBe(200)
            expect((await rows()).map(keyOf)).not.toContain('edit.md|Edit Gone')
            const withIgnored = await rows('true')
            expect(rowFor(withIgnored, 'edit.md', 'Edit Gone').note.ignored).toBe(true)
            expect((await post('/links/ignore', { id, path: 'edit.md', ignored: false })).status).toBe(200)
            expect((await rows()).map(keyOf)).toContain('edit.md|Edit Gone')
        })
    })

    test('accept, then an edit to the note, then undo: 409 and the edit is kept', async () => {
        await withServer(async ({ post }, vault) => {
            const a = await post('/links/accept', { id: idOf('edit.md', 'Edit Gone'), path: 'edit.md', fix: { kind: 'unlink' } })
            expect(a.status).toBe(200)
            expect(read(vault, 'edit.md')).toBe('before Edit Gone after\n')
            const edited = 'before Edit Gone after\nmy new line, typed after the fix\n'
            writeFileSync(join(vault, 'edit.md'), edited)
            const u = await post('/links/undo', a.json())
            expect(u.status).toBe(409)
            expect(read(vault, 'edit.md')).toBe(edited)
        })
    })

    test('two accepts on one note at the same moment: both land, or one answers 409; nothing else is lost', async () => {
        await withServer(async ({ post }, vault) => {
            const go = (link: string) => post('/links/accept', { id: idOf('multi.md', link), path: 'multi.md', fix: { kind: 'unlink' } })
            const [a, b] = await Promise.all([go('Gone One'), go('Gone Two')])
            const done = [a, b].filter(r => r.status === 200).length
            expect([a.status, b.status].every(s => s === 200 || s === 409)).toBe(true)
            expect(done).toBeGreaterThanOrEqual(1)
            const text = read(vault, 'multi.md')
            const one = 'one Gone One and two [[Gone Two]] with a tail\nlast line'
            const two = 'one [[Gone One]] and two Gone Two with a tail\nlast line'
            const both = 'one Gone One and two Gone Two with a tail\nlast line'
            expect([one, two, both]).toContain(text)
            if (done === 2) expect(text).toBe(both)
            else expect(text).toBe(a.status === 200 ? one : two)
        })
    })

    test('every accept kind undone in reverse order leaves the tree as it began', async () => {
        await withServer(async ({ post }, vault) => {
            const before = tree(vault)
            const undos: unknown[] = []
            const take = async (path: string, link: string, fix: unknown) => {
                const r = await post('/links/accept', { id: idOf(path, link), path, fix })
                expect(r.status).toBe(200)
                undos.push(r.json())
            }
            await take('hub.md', 'Kantt', { kind: 'retarget', to: 'Kant.md' })
            await take('create.md', 'Brand New Idea', { kind: 'create', path: 'Brand New Idea.md' })
            await take('crlf.md', 'Missing Topic', { kind: 'unlink' })
            await take('Island.md', '', { kind: 'relate', to: 'Kant.md' })
            expect(tree(vault)).not.toEqual(before)
            for (const u of undos.reverse()) expect((await post('/links/undo', { undo: (u as { undo: unknown }).undo })).status).toBe(200)
            // `.daemon/link-fixes.jsonl` and the trash are left out of the hash on purpose: a fix log and
            // a trashed created note are the only things a fix and its undo legitimately leave behind
            expect(tree(vault)).toEqual(before)
            expect(existsSync(join(vault, 'Brand New Idea.md'))).toBe(false)
        })
    })

    test('nothing hidden from ai is in a prompt, a row or a fix', async () => {
        await withServer(async ({ rows, post }, vault) => {
            setRules(RULES)
            const all = await rows()
            const ids = all.filter(r => !r.note.fix).map(r => r.linkFix.id).slice(0, 20)
            expect((await post('/links/suggest', { ids })).status).toBe(200)
            const sent = prompts()
            // the check can fail: the prompts did go out and do carry visible notes
            expect(sent.length).toBeGreaterThan(0)
            const joined = sent.join('\n')
            expect(joined).toContain('Kant.md')
            expect(joined).toContain('Zebra Ledgr') // a visible note's own words are sent
            for (const s of SECRETS) expect(joined).not.toContain(s)
            expect(joined).not.toMatch(/visibility:/)
            // the hidden notes' own problems are not asked about
            for (const h of HIDDEN_BROKEN) expect(joined).not.toContain(`note="${h.split('|')[0]}"`)
            // no fix, in any row, names a hidden note
            const filled = await rows()
            for (const r of filled) {
                const f = r.linkFix.fix
                const named = [f?.to, f?.path].filter(Boolean) as string[]
                for (const n of named) expect(n).not.toMatch(/Zebra Ledger|Walrus Notes/)
                expect(String(r.note.fix ?? '')).not.toMatch(/Zebra Ledger|Walrus Notes/)
            }
            // the owner's links to those notes work, so they are no problem of the owner's
            for (const k of LEADS_TO_HIDDEN) expect(filled.map(keyOf)).not.toContain(k)
            // the agent channel's rows leave out the hidden notes' problems and name nothing hidden,
            // but for the links index.md itself holds, which read as links to notes that are not there
            const agent = await rows('!ignored', 'agent')
            expect(agent.map(keyOf).sort()).toEqual([...filled.map(keyOf).filter(k => !HIDDEN_BROKEN.includes(k)), ...LEADS_TO_HIDDEN].sort())
            for (const r of agent) {
                expect(r.file.path).not.toMatch(/^(Zebra Ledger|Walrus Notes)\.md$/)
                expect(JSON.stringify(r)).not.toMatch(/SECRET|Hid Gone|Chat Gone|visibility/)
                if (r.file.path === 'index.md') expect(LEADS_TO_HIDDEN).toContain(keyOf(r))
                else expect(JSON.stringify(r)).not.toMatch(/Zebra Ledger|Walrus Notes/)
            }
            // and they are, times apart, the rows of a vault that never held the hidden notes
            const { 'Zebra Ledger.md': _z, 'Walrus Notes.md': _w, ...bare } = files
            const store = '.daemon/link-fixes.jsonl'
            await withServer(
                async other => expect(timeless(agent)).toEqual(timeless(await other.rows('!ignored', 'agent'))),
                { ...bare, [store]: read(vault, store) },
            )
        })
    })
})
