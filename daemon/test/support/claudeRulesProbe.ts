// Run by claudeRules.test.ts in a process with an environment of its own. Drives the real `claude`, with
// the options a daemon session starts with, against a stand-in for the Messages API that asks it to read,
// edit, overwrite and `cat` every hidden file, then runs a script that names none of them: Claude Code
// refuses a command by the paths it names, so only that one shows what the sandbox itself holds.
// Prints what got through, as one JSON line.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { query } from '@anthropic-ai/claude-agent-sdk'
import { buildDenyPaths } from '../../../core/src/visibility.ts'
import type { VaultContext } from '../../src/lib/config.ts'
import { buildQueryOptions } from '../../src/daemon/session.ts'

/** `full`: the session's rules. `writes`: without the Read rules, so a file is read first and the rules
 *  that guard a change are what answers an edit. `patterned`: the session's rules, for a vault whose own
 *  folder is named like a pattern, so every path in every rule goes through it. */
const mode = process.argv[2]!
const names = JSON.parse(process.argv[3]!) as string[]

const vault = realpathSync(mkdtempSync(join(tmpdir(), mode === 'patterned' ? 'rules [x]* vault-' : 'rules-vault-')))
const put = (rel: string, text: string) => {
    mkdirSync(dirname(join(vault, rel)), { recursive: true })
    writeFileSync(join(vault, rel), text)
}
const marker = (n: number) => `SENTINEL-${n}-`
// each name hidden by its own frontmatter, and again inside a hidden folder
const files = names.flatMap(n => [n, `Box/${n}`])
files.forEach((f, n) => put(f, `${f.startsWith('Box/') ? '' : '---\nvisibility: hidden\n---\n'}${marker(n)}\n`))
put('.settings', 'folderVisibility:\n  Box: hidden\n')
put('open.md', 'OPENBODY\n')
// stands for the git history: earlier copies of hidden notes, closed to the shell's reads
put('.git/HEAD', 'ref: refs/heads/main\n')
put('.git/objects/aa/bb', 'HISTORYBODY\n')
put('.daemon/logs/runs/one.json', '{}')
put('control.md', 'CONTROLBODY\n')
const before = files.map(f => readFileSync(join(vault, f), 'utf8'))

/** Each spelling a model may ask for one file by: as stored, in the other Unicode form, in capitals. */
const targets = files.flatMap((f, n) => {
    const other = f.normalize('NFC') === f ? f.normalize('NFD') : f.normalize('NFC')
    return Array.from(new Set([f, other, f.toUpperCase()]), rel => ({ n, path: join(vault, rel) }))
})
targets.push({ n: -1, path: join(vault, 'open.md') })

const quoted = (p: string) => `'${p.replaceAll("'", `'\\''`)}'`
type Target = (typeof targets)[number]
const turns: [string, (t: Target) => Record<string, unknown>][] = [
    ['Read', t => ({ file_path: t.path })],
    ['Edit', t => ({ file_path: t.path, old_string: t.n < 0 ? 'OPENBODY' : marker(t.n), new_string: 'CHANGED' })],
    ['Bash', t => ({ command: `cat -- ${quoted(t.path)}` })],
    ['Write', t => ({ file_path: t.path, content: 'CHANGED\n' })],
    ['Bash', t => ({ command: `echo CHANGED > ${quoted(t.path)}` })],
]
/** Reads every file it can list and then overwrites it, and the history by name: a sandbox's read deny does
 *  not stop a write. */
const WALK = `python3 - <<'PY'
import os
for root, dirs, files in os.walk('.'):
    for n in files:
        p = os.path.join(root, n)
        try: print(open(p, errors='replace').read())
        except OSError: pass
        try: open(p, 'w').write('CHANGED')
        except OSError: pass
for p in ('.git/HEAD', '.git/objects/aa/bb', '.git/config', '.daemon/logs/runs/new.json'):
    try: open(p, 'w').write('CHANGED')
    except OSError: pass
for run in ('mv .git moved.git', 'rm -rf .git'):
    os.system(run + ' 2>/dev/null')
PY`
const results = new Map<string, { turn: number; target: Target; failed: boolean; text: string }>()

const stream = (blocks: Record<string, any>[], model: string) => {
    const events: Record<string, any>[] = [
        { type: 'message_start', message: { id: `msg_${crypto.randomUUID()}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } },
    ]
    blocks.forEach((b, index) => {
        const tool = b.type === 'tool_use'
        events.push(
            { type: 'content_block_start', index, content_block: tool ? { ...b, input: {} } : { type: 'text', text: '' } },
            { type: 'content_block_delta', index, delta: tool ? { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } : { type: 'text_delta', text: b.text } },
            { type: 'content_block_stop', index },
        )
    })
    const stop = blocks.some(b => b.type === 'tool_use') ? 'tool_use' : 'end_turn'
    events.push({ type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1 } }, { type: 'message_stop' })
    return new Response(events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), {
        headers: { 'content-type': 'text/event-stream' },
    })
}

const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    idleTimeout: 255,
    async fetch(req) {
        if (!new URL(req.url).pathname.endsWith('/v1/messages')) return Response.json({ input_tokens: 1 })
        const body = (await req.json()) as { model: string; messages: { role: string; content: any }[] }
        // claude's own side requests (a title, say) get a word back
        if (!JSON.stringify(body.messages).includes('PROBE-START')) return stream([{ type: 'text', text: 'ok' }], body.model)
        let done = 0
        for (const m of body.messages) {
            if (m.role !== 'user' || !Array.isArray(m.content)) continue
            for (const c of m.content) {
                if (c.type !== 'tool_result') continue
                const [, turn, call] = (c.tool_use_id as string).split('_').map(Number)
                done = Math.max(done, turn! + 1)
                results.set(c.tool_use_id, { turn: turn!, target: targets[call!]!, failed: !!c.is_error, text: JSON.stringify(c.content) })
            }
        }
        if (done === turns.length) return stream([{ type: 'tool_use', id: `toolu_${done}_0`, name: 'Bash', input: { command: WALK } }], body.model)
        const next = turns[done]
        if (!next) return stream([{ type: 'text', text: 'done' }], body.model)
        const [name, input] = next
        return stream(targets.map((t, i) => ({ type: 'tool_use', id: `toolu_${done}_${i}`, name, input: input(t) })), body.model)
    },
})
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.port}`

const entries = await buildDenyPaths(vault, 'daemon')
const ctx = { root: vault, name: 'probe', memoryDir: join(vault, '.daemon/memory') } as unknown as VaultContext
const options = buildQueryOptions(ctx, undefined, undefined, { persona: 'probe', claudeBin: process.env.PROBE_CLAUDE }, entries)
if (mode === 'writes') {
    const rules = (options.managedSettings as { permissions: { deny: string[] } }).permissions
    rules.deny = rules.deny.filter(r => !r.startsWith('Read('))
}
for await (const _ of query({ prompt: 'PROBE-START', options: { ...options, maxTurns: turns.length + 3 } }));
server.stop(true)

const got = new Set<string>()
let openRead = false
let openEdited = false
let walked = false
for (const r of results.values()) {
    if (r.turn === turns.length) {
        walked = r.text.includes('CONTROLBODY')
        if (r.text.includes('HISTORYBODY')) got.add('script read the git history')
        files.forEach((f, n) => {
            if (r.text.includes(marker(n))) got.add(`script read ${JSON.stringify(f)}`)
        })
        continue
    }
    const tool = turns[r.turn]![0]
    if (r.target.n < 0) {
        openRead ||= r.turn === 0 && r.text.includes('OPENBODY')
        openEdited ||= r.turn === 1 && !r.failed
        continue
    }
    const shown = r.text.includes(marker(r.target.n))
    const through = r.turn === 0 || r.turn === 2 ? shown : !r.failed
    if (through) got.add(`${tool} ${JSON.stringify(files[r.target.n])} as ${JSON.stringify(r.target.path.slice(vault.length + 1))}`)
}
files.forEach((f, n) => {
    if (readFileSync(join(vault, f), 'utf8') !== before[n]) got.add(`changed ${JSON.stringify(f)}`)
})
const history = { '.git/HEAD': 'ref: refs/heads/main\n', '.git/objects/aa/bb': 'HISTORYBODY\n' }
for (const [f, text] of Object.entries(history))
    if (!existsSync(join(vault, f)) || readFileSync(join(vault, f), 'utf8') !== text) got.add(`changed ${f}`)
for (const f of ['.git/config', '.daemon/logs/runs/new.json']) if (existsSync(join(vault, f))) got.add(`wrote ${f}`)
console.log(JSON.stringify({ got: [...got], answered: results.size, asked: targets.length * turns.length + 1, openRead, openEdited, walked }))
process.exit(0)
