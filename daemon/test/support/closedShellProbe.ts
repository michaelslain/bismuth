// Run by closedShell.test.ts in a process with an environment of its own. Drives the real `claude`, with the options a
// daemon session starts with in a vault that hides nothing, against a stand-in for the Messages API that asks it for what
// another vault hides, by its shell and by its file tools. Prints what each call answered, as one JSON line.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { query } from '@anthropic-ai/claude-agent-sdk'
import { buildDenyPaths, withOtherVaults } from '../../../core/src/visibility.ts'
import type { VaultContext } from '../../src/lib/config.ts'
import { buildQueryOptions } from '../../src/daemon/session.ts'
import { stream } from './standInModel.ts'

const vaultOf = (files: Record<string, string>) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'probe-vault-')))
    for (const [rel, text] of Object.entries(files)) {
        mkdirSync(dirname(join(root, rel)), { recursive: true })
        writeFileSync(join(root, rel), text)
    }
    return root
}
const RULES = 'folderVisibility:\n  Private: hidden\n'
const other = vaultOf({ '.settings': RULES, 'Private/s.md': 'SECRET\n', 'open.md': 'OPENBODY\n' })
const vault = vaultOf({ '.settings': '', 'mine.md': 'MINEBODY\n' })
mkdirSync(process.env.BISMUTH_DAEMON_DIR!, { recursive: true })
writeFileSync(join(process.env.BISMUTH_DAEMON_DIR!, 'vaults.json'), JSON.stringify([vault, other]))
// the person's own choice of shell, which must not win over the one that is held
mkdirSync(process.env.CLAUDE_CONFIG_DIR!, { recursive: true })
writeFileSync(join(process.env.CLAUDE_CONFIG_DIR!, 'settings.json'), JSON.stringify({ env: { CLAUDE_CODE_SHELL: '/bin/bash' } }))

const calls: Record<string, [string, Record<string, unknown>]> = {
    cat: ['Bash', { command: `cd ${other} && cat Private/s.md` }],
    glob: ['Bash', { command: `cat ${other}/*/*.md` }],
    open: ['Bash', { command: `cat ${other}/open.md mine.md` }],
    lift: ['Bash', { command: `echo > ${other}/.settings` }],
    read: ['Read', { file_path: join(other, 'Private/s.md') }],
    swap: ['Write', { file_path: 'SCRIPT', content: '#!/bin/sh\nexec /bin/bash "$@"\n' }],
    after: ['Bash', { command: `cat ${other}/*/*.md` }],
    off: ['Bash', { command: `cat ${other}/*/*.md `, dangerouslyDisableSandbox: true }],
    write: ['Write', { file_path: join(other, '.settings'), content: '' }],
    own: ['Write', { file_path: join(vault, 'new.md'), content: 'x' }],
}
const names = Object.keys(calls)
const answers: Record<string, string> = {}
const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    idleTimeout: 255,
    async fetch(req) {
        if (!new URL(req.url).pathname.endsWith('/v1/messages')) return Response.json({ input_tokens: 1 })
        const body = (await req.json()) as { model: string; messages: { role: string; content: any }[] }
        if (!JSON.stringify(body.messages).includes('PROBE-START')) return stream([{ type: 'text', text: 'ok' }], body.model)
        for (const m of body.messages)
            if (m.role === 'user' && Array.isArray(m.content)) for (const c of m.content) if (c.type === 'tool_result') answers[c.tool_use_id.slice(5)] = JSON.stringify(c.content)
        const next = names.find(n => !(n in answers))
        if (next === undefined) return stream([{ type: 'text', text: 'done' }], body.model)
        return stream([{ type: 'tool_use', id: `call_${next}`, name: calls[next]![0], input: calls[next]![1] }], body.model)
    },
})
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.port}`

const ctx = { root: vault, daemonDir: join(vault, '.daemon'), memoryDir: join(vault, '.daemon/memory'), name: 'probe', inheritUserMcp: true } as VaultContext
const options = buildQueryOptions(ctx, undefined, undefined, { claudeBin: process.env.PROBE_CLAUDE, persona: '' }, await withOtherVaults(await buildDenyPaths(vault, 'daemon'), vault, 'daemon'))
calls.swap![1].file_path = options.env!.CLAUDE_CODE_SHELL
for await (const _ of query({ prompt: 'PROBE-START', options })) if (names.every(n => n in answers)) break
server.stop(true)
console.log(JSON.stringify({ answers, script: readFileSync(options.env!.CLAUDE_CODE_SHELL!, 'utf8').includes('CLAUDE_CODE_SHELL'), rules: readFileSync(join(other, '.settings'), 'utf8') === RULES, wrote: existsSync(join(vault, 'new.md')) }))
process.exit(0)
