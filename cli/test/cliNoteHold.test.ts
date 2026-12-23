// A `bismuth` command that reads a note and writes it back runs in its own process, beside the app
// server and the daemon. Each holds the note across its read and its write (noteWriteLock.ts), so
// a write another process makes in between is not lost: here the test is that other process, a
// holder of the note while the CLI command runs.
import { expect } from 'bun:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { holdNote } from '../../core/src/noteWriteLock'
import { makeVault } from '../../core/test/helpers'
import { isolateCliEnv, runCli, test } from './cliHarness'

isolateCliEnv()

const PROBE = join(import.meta.dir, 'noteLockProbe.ts')

/** Run `bismuth <args>` (a command on `rel`) while this process holds `rel` and has not yet
 *  written. The command must ask for the held note's lock and leave the note alone until `held`
 *  has written, then finish on top of that write. Resolves to the command's exit code. */
async function cliBesideHolder(
    vault: string,
    rel: string,
    args: string[],
    held: (text: string) => string,
) {
    const before = readFileSync(join(vault, rel), 'utf8')
    let release!: () => void
    let holding!: () => void
    const started = new Promise<void>(r => (holding = r))
    const holder = holdNote(vault, rel, async () => {
        await new Promise<void>(r => {
            release = r
            holding()
        })
        writeFileSync(join(vault, rel), held(readFileSync(join(vault, rel), 'utf8')))
    })
    await started
    const proc = Bun.spawn(['bun', '--preload', PROBE, 'cli/src/index.ts', ...args, '--vault', vault], {
        stdout: 'ignore',
        stderr: 'pipe',
    })
    // read until the command says it is waiting, or ends without ever having asked
    const reader = proc.stderr.getReader()
    const decoder = new TextDecoder()
    let err = ''
    while (!err.includes('LOCK-WAIT')) {
        const { done, value } = await reader.read()
        if (done) break
        err += decoder.decode(value, { stream: true })
    }
    const whileHeld = readFileSync(join(vault, rel), 'utf8')
    release()
    await holder
    while (!(await reader.read()).done);
    const code = await proc.exited
    expect(err).toContain('LOCK-WAIT')
    expect(whileHeld).toBe(before)
    return code
}

test('`task toggle` beside a holder that writes the same note keeps both', async () => {
    const vault = makeVault({ 'Todo.md': '# Todo\n\n- [ ] first\n- [ ] second\n' })
    const code = await cliBesideHolder(
        vault,
        'Todo.md',
        ['task', 'toggle', 'Todo.md', '3'],
        text => `${text}jotted while held\n`,
    )
    expect(code).toBe(0)
    const after = readFileSync(join(vault, 'Todo.md'), 'utf8')
    expect(after).toContain('jotted while held')
    expect(after).toMatch(/- \[x\] first/)
    expect(after).toContain('- [ ] second')
})

test('`prop set` beside a holder that writes the same note keeps both', async () => {
    const vault = makeVault({ 'Note.md': '---\ntitle: Before\n---\nbody\n' })
    const code = await cliBesideHolder(
        vault,
        'Note.md',
        ['prop', 'set', 'Note.md', 'priority', '3'],
        text => `${text}added while held\n`,
    )
    expect(code).toBe(0)
    const after = readFileSync(join(vault, 'Note.md'), 'utf8')
    expect(after).toContain('added while held')
    expect(after).toContain('priority: 3')
    expect(after).toContain('title: Before')
})

test('`row add` beside a holder that adds a row to the same base keeps both rows', async () => {
    const vault = makeVault({})
    expect((await runCli(vault, 'base', 'create', 'People', '--view', 'table')).code).toBe(0)
    const rel = 'People.base.jsonl'
    const code = await cliBesideHolder(
        vault,
        rel,
        ['row', 'add', rel, '--json', '{"name":"cli row"}'],
        text => `${text.replace(/\n*$/, '\n')}{"name":"held row"}\n`,
    )
    expect(code).toBe(0)
    const after = readFileSync(join(vault, rel), 'utf8')
    expect(after).toContain('held row')
    expect(after).toContain('cli row')
})
