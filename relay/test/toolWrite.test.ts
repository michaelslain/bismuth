// The hook that tells core which note an agent's file tool wrote, run as Claude Code runs it.
import { afterAll, beforeEach, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dir, '..')
let hits: { path: string; body: any }[] = []
const server = Bun.serve({
    port: 0,
    async fetch(req) {
        hits.push({ path: new URL(req.url).pathname, body: await req.json() })
        return Response.json({ ok: true })
    },
})
afterAll(() => server.stop(true))
beforeEach(() => {
    hits = []
})

async function run(input: string, env: Record<string, string | undefined> = {}) {
    const proc = Bun.spawn(['bun', 'run', join(ROOT, 'bin/tool-write-hook.ts')], {
        stdin: new Blob([input]),
        stdout: 'pipe',
        stderr: 'pipe',
        env: { ...process.env, CLAUDE_TERMINAL_ID: 't1', CLAUDE_RELAY_URL: `http://localhost:${server.port}`, ...env },
    })
    const out = await new Response(proc.stdout).text()
    return { out, code: await proc.exited }
}
const response = { filePath: '/v/a.md', oldString: 'two', newString: 'TWO', originalFile: 'one\ntwo\n', replaceAll: false }
const edit = (file: string) =>
    JSON.stringify({ cwd: '/v', tool_name: 'Edit', tool_input: { file_path: file }, tool_response: { ...response, filePath: file, structuredPatch: [{ lines: [] }] } })

test('an edit of a note is told to core, with the text before it', async () => {
    expect(await run(edit('/v/a.md'))).toEqual({ out: '', code: 0 })
    expect(hits).toEqual([{ path: '/relay/tool-write', body: { path: '/v/a.md', cwd: '/v', response } }])
})

test('nothing is told of another file, outside a tab of the app, or of input that cannot be read', async () => {
    const runs = [await run(edit('/v/a.ts')), await run(edit('/v/a.md'), { CLAUDE_TERMINAL_ID: undefined }), await run('{"tool_resp'), await run('{"tool_response":"done"}')]
    expect(runs).toEqual(runs.map(() => ({ out: '', code: 0 })))
    expect(hits).toEqual([])
})

test('a core that is gone does not fail the session', async () => {
    expect(await run(edit('/v/a.md'), { CLAUDE_RELAY_URL: 'http://localhost:9' })).toEqual({ out: '', code: 0 })
})

test('Claude Code runs it after the tools that write a file', () => {
    const { hooks } = JSON.parse(readFileSync(join(ROOT, 'hooks/hooks.json'), 'utf8'))
    expect(hooks.PostToolUse).toEqual([{ matcher: 'Write|Edit', hooks: [{ type: 'command', command: 'bun run ${CLAUDE_PLUGIN_ROOT}/bin/tool-write-hook.ts' }] }])
})
