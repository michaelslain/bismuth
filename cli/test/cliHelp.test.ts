import { expect } from 'bun:test'
import { isolateCliEnv, spawnCli, test } from './cliHarness'

isolateCliEnv()

// `--help` after one command's words prints that command's help and runs nothing: before, the
// command ran with `--help` as an argument and failed on a missing flag or vault.

test('`<command> --help` prints the command help instead of running it', async () => {
    const remember = await spawnCli(['memory', 'remember', '--help'])
    expect(remember.code).toBe(0)
    expect(remember.out).toContain('bismuth memory remember — ')
    expect(remember.out).toContain('usage: bismuth memory remember --name <n>')
    expect(remember.out).toContain('flags: --name --content')

    // No vault anywhere: help still prints, it never reaches requireVault.
    const occ = await spawnCli(['calendar', 'delete-occurrence', '--help'], {
        ...process.env,
        BISMUTH_VAULT: undefined,
    })
    expect(occ.code).toBe(0)
    expect(occ.out).toContain(
        'usage: bismuth calendar delete-occurrence <basePath> <id> <date>',
    )
    expect(occ.err).toBe('')
})

test('`-h` after positionals still finds the command', async () => {
    const r = await spawnCli(['calendar', 'move', 'cal', 'abc', '-h'])
    expect(r.code).toBe(0)
    expect(r.out).toContain('bismuth calendar move — ')
})

test('`--help` on a two-word prefix of three-word commands lists that group', async () => {
    const r = await spawnCli(['daemon', 'process', '--help'])
    expect(r.code).toBe(0)
    expect(r.out).toContain('bismuth daemon process — matching commands')
    expect(r.out).toContain('daemon process toggle')
    expect(r.out).not.toContain('unknown command')
    const viaHelp = await spawnCli(['help', 'daemon', 'process'])
    expect(viaHelp.out).toBe(r.out)
})

test('`<group> --help` still lists the group, and an unknown word still errors', async () => {
    const group = await spawnCli(['task', '--help'])
    expect(group.code).toBe(0)
    expect(group.out).toContain('bismuth task — matching commands')
    const unknown = await spawnCli(['nonsense', '--help'])
    expect(unknown.code).toBe(1)
    expect(unknown.err).toContain('unknown command')
})
