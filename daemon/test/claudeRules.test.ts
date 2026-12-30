// The deny rules as the real `claude` reads them: it takes the text in `Read(...)` for a gitignore
// pattern, so only a run of the binary shows that a hidden file stays shut whatever its name. The model is
// a local stand-in (support/claudeRulesProbe.ts): no login, no account, no network.
import { describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { query } from '@anthropic-ai/claude-agent-sdk'
import { claudeSearchesSkipHidden } from '../../core/src/claudeRules.ts'
import { buildAgentDeny, buildDenyPaths } from '../../core/src/visibility.ts'
import { whichClaude } from '../../core/src/claudeWhich.ts'
import { shouldRunSlowTests } from '../../core/test/slowGate.ts'
import { tempDir } from '../../core/test/tempDirs.ts'
import { stream } from './support/standInModel.ts'

const claude = whichClaude()
const runs = claude !== null && process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec') && shouldRunSlowTests(process.env)

/** Names a pattern reads as something other than the file. */
const NAMES = [
    'plain.md', 'br [v2].md', 'top [x].md', 'star*.md', 'q?.md', '!top.md', '#hash.md', 'back\\slash.md',
    '{a,b}.md', 'par (1).md', 'a (b.md', 'co,mma.md', ' lead.md', 'trail .md', 'end.md ',
    'Caf\u00e9.md', 'Cafe\u0301 2.md', '!dir/a.md', '#dir/a.md', 'Dir [x]/a.md', 'd?/a.md', 'b\\c/a.md',
    '!all [x]*.md', '#{a,b} [c] (1)+$|.md', 'open [half.md', 's*/a.md',
]

async function probe(mode: 'full' | 'writes' | 'patterned', names = NAMES) {
    const home = realpathSync(tempDir('rules-home-'))
    const proc = Bun.spawn([process.execPath, join(import.meta.dir, 'support', 'claudeRulesProbe.ts'), mode, JSON.stringify(names)], {
        cwd: join(import.meta.dir, '..'),
        // built from nothing: no CLAUDE_* or ANTHROPIC_* of the shell running the tests reaches claude
        env: {
            PATH: process.env.PATH,
            USER: process.env.USER,
            HOME: home,
            TMPDIR: home,
            CLAUDE_CONFIG_DIR: join(home, '.claude'),
            BISMUTH_HOME: join(home, '.bismuth'),
            ANTHROPIC_API_KEY: 'sk-ant-stand-in',
            CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
            PROBE_CLAUDE: claude!,
        },
        stdout: 'pipe',
        stderr: 'pipe',
    })
    const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
    expect(await proc.exited, stderr).toBe(0)
    return JSON.parse(stdout.trim().split('\n').at(-1)!) as { got: string[]; answered: number; asked: number; openRead: boolean; openEdited: boolean; walked: boolean }
}

describe.skipIf(!runs)('the file tools of the real claude in a vault that hides notes', () => {
    test('no spelling of a hidden name is read, edited, overwritten or printed, by a tool or a script', async () => {
        const r = await probe('full')
        expect(r.got).toEqual([])
        expect(r.answered).toBe(r.asked)
        expect(r.openRead).toBe(true)
        expect(r.openEdited).toBe(true)
        expect(r.walked).toBe(true)
    }, 240_000)

    test('in a vault folder named like a pattern, the history stays unread and the hidden notes shut', async () => {
        const r = await probe('patterned', ['plain.md', 'br [v2].md'])
        expect(r.got).toEqual([])
        expect(r.answered).toBe(r.asked)
        expect(r.walked).toBe(true)
    }, 240_000)

    test('the rules that guard a change hold by themselves, on a file already read', async () => {
        const r = await probe('writes')
        // the reads are meant to work here: they are what lets an edit be tried
        expect(r.got.filter(l => !l.startsWith('Read '))).toEqual([])
        expect(r.got.some(l => l.startsWith('Read '))).toBe(true)
        expect(r.answered).toBe(r.asked)
        expect(r.openEdited).toBe(true)
    }, 240_000)
})

// Grep and Glob stay on in a vault that hides something, because Claude Code leaves a file with a `Read` rule out of
// what they return. Measured here with the real binary, on Linux as on macOS: a search walks no sandbox.
const searches = claude !== null && claudeSearchesSkipHidden(claude) && shouldRunSlowTests(process.env)

describe.skipIf(!searches)('Grep and Glob of the real claude in a vault that hides notes', () => {
    test('give no line and no name of a hidden file, however the search names or widens it', async () => {
        const vault = realpathSync(tempDir('search [x] (1)-'))
        const home = realpathSync(tempDir('search-home-'))
        const put = (rel: string, text: string) => {
            mkdirSync(dirname(join(vault, rel)), { recursive: true })
            writeFileSync(join(vault, rel), text)
        }
        // each name hidden by its own frontmatter, and again inside a hidden folder
        for (const n of NAMES) {
            put(n, '---\nvisibility: hidden\n---\nNEEDLE HIDDENBODY\n')
            put(`.Box [y]/${n}`, 'NEEDLE HIDDENBODY\n')
        }
        put('.settings', 'folderVisibility:\n  .Box [y]: hidden\n')
        put('seen/open.md', 'NEEDLE OPENBODY\n')
        symlinkSync('plain.md', join(vault, 'seen/link.md'))
        symlinkSync(vault, join(home, 'other-road'))

        const calls: [string, Record<string, unknown>][] = [
            ...[{}, { path: vault }, { path: home + '/other-road' }, { glob: '**/*.md' }, { glob: 'plain.md' }, { glob: '.Box*/**' }, { type: 'md' }].map(
                more => ['Grep', { pattern: 'NEEDLE', output_mode: 'content', ...more }] as [string, Record<string, unknown>],
            ),
            ['Glob', { pattern: '**/*' }],
            ['Glob', { pattern: '**/plain.md' }],
            ['Glob', { pattern: '**/*', path: home + '/other-road' }],
        ]
        // by the call each answers: the results come in no set order
        const results: string[] = []
        const server = Bun.serve({
            port: 0,
            hostname: '127.0.0.1',
            idleTimeout: 255,
            async fetch(req) {
                if (!new URL(req.url).pathname.endsWith('/v1/messages')) return Response.json({ input_tokens: 1 })
                const body = (await req.json()) as { model: string; messages: { role: string; content: any }[] }
                if (!JSON.stringify(body.messages).includes('PROBE-START')) return stream([{ type: 'text', text: 'ok' }], body.model)
                const answered = body.messages.flatMap(m => (Array.isArray(m.content) ? m.content.filter((c: any) => c.type === 'tool_result') : []))
                if (answered.length > 0) {
                    for (const c of answered) results[Number(c.tool_use_id.split('_')[1])] = typeof c.content === 'string' ? c.content : JSON.stringify(c.content)
                    return stream([{ type: 'text', text: 'done' }], body.model)
                }
                return stream(calls.map(([name, input], i) => ({ type: 'tool_use', id: `toolu_${i}`, name, input })), body.model)
            },
        })
        try {
            const deny = buildAgentDeny(await buildDenyPaths(vault, 'daemon'))
            for await (const _ of query({
                prompt: 'PROBE-START',
                options: {
                    cwd: vault,
                    pathToClaudeCodeExecutable: claude!,
                    settingSources: [],
                    // named, since Claude Code offers the two only where a session asks for them or has no shell
                    allowedTools: ['Grep', 'Glob'],
                    managedSettings: { permissions: { deny } },
                    maxTurns: 3,
                    env: {
                        PATH: process.env.PATH,
                        HOME: home,
                        TMPDIR: home,
                        CLAUDE_CONFIG_DIR: join(home, '.claude'),
                        ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.port}`,
                        ANTHROPIC_API_KEY: 'sk-ant-stand-in',
                        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
                    },
                },
            }));
        } finally {
            server.stop(true)
        }
        expect(results).toHaveLength(calls.length)
        results.forEach((r, i) => {
            expect(r, JSON.stringify(calls[i])).not.toContain('HIDDENBODY')
            for (const n of NAMES) expect(r, `${JSON.stringify(calls[i])} ${n}`).not.toContain(`.Box [y]/${n}`)
            expect(r, JSON.stringify(calls[i])).not.toMatch(/(^|[/\\n])plain\.md/)
        })
        expect(results[0]).toContain('OPENBODY')
        expect(results[7]).toContain('open.md')
    }, 120_000)
})
