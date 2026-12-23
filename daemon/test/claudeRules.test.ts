// The deny rules as the real `claude` reads them: it takes the text in `Read(...)` for a gitignore
// pattern, so only a run of the binary shows that a hidden file stays shut whatever its name. The model is
// a local stand-in (support/claudeRulesProbe.ts): no login, no account, no network.
import { describe, expect, test } from 'bun:test'
import { existsSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { whichClaude } from '../../core/src/claudeWhich.ts'
import { shouldRunSlowTests } from '../../core/test/slowGate.ts'
import { tempDir } from '../../core/test/tempDirs.ts'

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
