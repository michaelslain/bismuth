import { expect } from 'bun:test'
import { $ } from 'bun'
import { chmodSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { commitVault } from '../../core/src/backup'
import { makeVault } from '../../core/test/helpers'
import { isolateCliEnv, runCli, test } from './cliHarness'

isolateCliEnv()

const read = (vault: string, rel: string) => readFileSync(join(vault, rel), 'utf8')

test('`task archive` of the vault snapshots the lines before removing them', async () => {
    const before = '- [ ] keep\n- [x] done\n'
    const vault = makeVault({ 'a.md': before })
    expect((await runCli(vault, 'task', 'archive')).code).toBe(0)
    expect(read(vault, 'a.md')).toBe('- [ ] keep\n')
    expect(await $`git -C ${vault} show HEAD:a.md`.text()).toBe(before)
})

test('`task archive <file>` snapshots the note before removing its lines', async () => {
    const before = '- [ ] keep\n- [x] done\n'
    const vault = makeVault({ 'a.md': before, 'b.md': '- [x] stays\n' })
    const res = await runCli(vault, 'task', 'archive', 'a.md')
    expect(res.json).toEqual({ removed: 1, files: 1 })
    expect(read(vault, 'a.md')).toBe('- [ ] keep\n')
    expect(read(vault, 'b.md')).toBe('- [x] stays\n')
    expect(await $`git -C ${vault} show HEAD:a.md`.text()).toBe(before)
})

test('`task archive <file>` removes nothing from a note the snapshot leaves out', async () => {
    const vault = makeVault({ 'a.md': '- [x] done\n', '.gitignore': 'a.md\n' })
    const res = await runCli(vault, 'task', 'archive', 'a.md')
    expect(res.code).toBe(1)
    expect(res.err).toContain('a.md')
    expect(read(vault, 'a.md')).toBe('- [x] done\n')
})

test('`task archive <file>` of a note that is not there fails', async () => {
    expect((await runCli(makeVault({ 'b.md': 'x\n' }), 'task', 'archive', 'a.md')).code).not.toBe(0)
})

test('`task archive` removes nothing when the snapshot fails', async () => {
    const vault = makeVault({ 'a.md': '- [x] done\n' })
    await commitVault(vault, 'first')
    writeFileSync(join(vault, '.git/index.lock'), '')
    for (const only of [[], ['a.md']]) {
        const res = await runCli(vault, 'task', 'archive', ...only)
        expect(res.code).toBe(1)
        expect(res.err).toContain('nothing archived')
    }
    expect(read(vault, 'a.md')).toBe('- [x] done\n')
})

test('`task archive` skips a note it cannot write and reports it', async () => {
    // a read-only note in a read-only folder stops no write on Windows or as root
    if (process.platform === 'win32' || process.getuid?.() === 0) return
    const vault = makeVault({
        'locked/a.md': '- [x] stays\n',
        'z.md': '- [x] goes\n',
    })
    chmodSync(join(vault, 'locked/a.md'), 0o444)
    chmodSync(join(vault, 'locked'), 0o555)
    try {
        const res = await runCli(vault, 'task', 'archive')
        expect(res.code).toBe(0)
        expect(res.json).toMatchObject({ removed: 1, files: 1 })
        expect(res.json.skipped.map((s: { file: string }) => s.file)).toEqual([
            'locked/a.md',
        ])
        expect(read(vault, 'locked/a.md')).toBe('- [x] stays\n')
        expect(read(vault, 'z.md')).toBe('')
    } finally {
        chmodSync(join(vault, 'locked'), 0o755)
    }
})

test('`task archive <file>` takes a full path into the vault', async () => {
    const vault = makeVault({ 'a.md': '- [ ] keep\n- [x] done\n' })
    expect((await runCli(vault, 'task', 'archive', join(vault, 'a.md'))).json).toEqual({ removed: 1, files: 1 })
    expect(read(vault, 'a.md')).toBe('- [ ] keep\n')
})

test('`task archive` of the vault folder itself is refused, never read as every note', async () => {
    const vault = makeVault({ 'a.md': '- [x] done\n' })
    expect((await runCli(vault, 'task', 'archive', `${vault}/`)).code).toBe(1)
    expect(read(vault, 'a.md')).toBe('- [x] done\n')
})
