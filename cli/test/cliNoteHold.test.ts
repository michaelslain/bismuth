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

/** Run `cli` (a `bismuth` command on `rel`) while this process holds `rel` and has not yet written.
 *  The command must not touch the note while it is held; once `held` has written, it finishes on
 *  top of that write. Resolves to the command's result. */
async function cliBesideHolder(
    vault: string,
    rel: string,
    cli: () => ReturnType<typeof runCli>,
    held: (text: string) => string,
) {
    const before = readFileSync(join(vault, rel), 'utf8')
    let release!: () => void
    const holder = holdNote(vault, rel, async () => {
        await new Promise<void>(r => (release = r))
        writeFileSync(join(vault, rel), held(readFileSync(join(vault, rel), 'utf8')))
    })
    const running = cli()
    // A cold Bun start is up to a second: past it the command is waiting on the lock.
    await Bun.sleep(2500)
    expect(readFileSync(join(vault, rel), 'utf8')).toBe(before)
    release()
    await holder
    return await running
}

test('`task toggle` beside a holder that writes the same note keeps both', async () => {
    const vault = makeVault({ 'Todo.md': '# Todo\n\n- [ ] first\n- [ ] second\n' })
    const res = await cliBesideHolder(
        vault,
        'Todo.md',
        () => runCli(vault, 'task', 'toggle', 'Todo.md', '3'),
        text => `${text}jotted while held\n`,
    )
    expect(res.code).toBe(0)
    const after = readFileSync(join(vault, 'Todo.md'), 'utf8')
    expect(after).toContain('jotted while held')
    expect(after).toMatch(/- \[x\] first/)
    expect(after).toContain('- [ ] second')
})

test('`prop set` beside a holder that writes the same note keeps both', async () => {
    const vault = makeVault({ 'Note.md': '---\ntitle: Before\n---\nbody\n' })
    const res = await cliBesideHolder(
        vault,
        'Note.md',
        () => runCli(vault, 'prop', 'set', 'Note.md', 'priority', '3'),
        text => `${text}added while held\n`,
    )
    expect(res.code).toBe(0)
    const after = readFileSync(join(vault, 'Note.md'), 'utf8')
    expect(after).toContain('added while held')
    expect(after).toContain('priority: 3')
    expect(after).toContain('title: Before')
})

test('`row add` beside a holder that adds a row to the same base keeps both rows', async () => {
    const vault = makeVault({})
    expect((await runCli(vault, 'base', 'create', 'People', '--view', 'table')).code).toBe(0)
    const rel = 'People.base.jsonl'
    const res = await cliBesideHolder(
        vault,
        rel,
        () => runCli(vault, 'row', 'add', rel, '--json', '{"name":"cli row"}'),
        text => `${text.replace(/\n*$/, '\n')}{"name":"held row"}\n`,
    )
    expect(res.code).toBe(0)
    const after = readFileSync(join(vault, rel), 'utf8')
    expect(after).toContain('held row')
    expect(after).toContain('cli row')
})
