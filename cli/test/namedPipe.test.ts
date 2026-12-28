// A named pipe answers a reader only once something writes to it. An agent that finds one in the vault gets an answer
// from every command all the same: the pipe is passed over, or named.
import { describe, expect, test } from 'bun:test'
import { mkdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { makeVault } from '../../core/test/helpers'
import { gitEnv } from '../../core/src/backup'

/** More than a command takes on a busy machine, and far less than for ever. */
const LIMIT_MS = 45_000

const NOTES = {
    '.settings': 'daemon:\n  enabled: true\n',
    'a.md': 'hello [[b]] #t\n- [ ] do\n',
    'b.md': '---\ntype: base\nview: table\n---\n',
    '.daemon/memory/fact.md': '---\ndescription: hello\n---\nhello',
}

function pipedVault(...pipes: string[]): string {
    const vault = makeVault(NOTES)
    for (const rel of pipes) {
        const at = join(vault, rel)
        rmSync(at, { force: true })
        mkdirSync(dirname(at), { recursive: true })
        expect(Bun.spawnSync(['mkfifo', at]).exitCode).toBe(0)
    }
    return vault
}

async function asAgent(vault: string, args: string[]) {
    const proc = Bun.spawn(['bun', join(import.meta.dir, '../src/index.ts'), ...args, '--vault', vault], {
        cwd: vault,
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: LIMIT_MS,
        killSignal: 'SIGKILL',
        env: { ...(gitEnv() as Record<string, string>), BISMUTH_AGENT_CHANNEL: 'daemon' },
    })
    const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
    await proc.exited
    return { said: out + err, code: proc.exitCode, stopped: proc.signalCode !== null }
}

describe.skipIf(process.platform === 'win32')('a named pipe in the vault', () => {
    /** Runs each command at once, on one vault: none may wait, and `reads` go on without the pipe. */
    const answers = async (vault: string, reads: string[][], named: string[][] = []) => {
        const run = async (args: string[], isNamed: boolean) => {
            const { said, code, stopped } = await asAgent(vault, args)
            return { command: args.join(' '), stopped, ok: code === 0, named: isNamed && /not a (plain )?file|cannot read/.test(said) }
        }
        const got = await Promise.all([...reads.map(a => run(a, false)), ...named.map(a => run(a, true))])
        expect(got).toEqual([
            ...reads.map(a => ({ command: a.join(' '), stopped: false, ok: true, named: false })),
            ...named.map(a => ({ command: a.join(' '), stopped: false, ok: false, named: true })),
        ])
    }

    test(
        'among the notes and pictures',
        () =>
            answers(
                pipedVault('p.md', 'in/p.md', 'p.png', 'p.base.jsonl', 'p.draw'),
                [['tree'], ['read', 'a.md'], ['search', 'hello'], ['graph'], ['links', 'list']],
                [['read', 'p.md'], ['write', 'p.md', '--content', 'x'], ['prop', 'set', 'p.md', 'k', 'v'], ['transcribe', 'p.png', '--engine', 'ai'], ['plot', 'check', 'p.md']],
            ),
        LIMIT_MS * 2,
    )

    test(
        'among what the daemon keeps',
        () =>
            answers(pipedVault('.daemon/memory/p.md', '.daemon/pages/p.md', '.daemon/crons/p.md', '.daemon/identity.md'), [
                ['tree'],
                ['memory', 'recall', 'hello'],
                ['memory', 'remember', '--name', 'n', '--content', 'x', '--description', 'd'],
                ['page', 'list'],
                ['brain'],
            ]),
        LIMIT_MS * 2,
    )

    test(
        'in the place of the settings: a refusal, as what they hide is not known',
        async () => {
            const vault = pipedVault('.settings')
            const got = await Promise.all([['tree'], ['read', 'a.md'], ['settings', 'get']].map(a => asAgent(vault, a)))
            expect(got.map(g => [g.stopped, g.code])).toEqual([[false, 1], [false, 1], [false, 1]])
        },
        LIMIT_MS * 2,
    )

    test(
        'in the place of a file that git reads: no snapshot, and the reason',
        async () => {
            const { said, code, stopped } = await asAgent(pipedVault('in/.gitignore'), ['backup'])
            expect({ code, stopped }).toEqual({ code: 1, stopped: false })
            expect(said).toContain('in/.gitignore" is a named pipe')
        },
        LIMIT_MS * 2,
    )
})
