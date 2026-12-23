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

test('`task archive` removes nothing when the snapshot fails', async () => {
    const vault = makeVault({ 'a.md': '- [x] done\n' })
    await commitVault(vault, 'first')
    writeFileSync(join(vault, '.git/index.lock'), '')
    const res = await runCli(vault, 'task', 'archive')
    expect(res.code).toBe(1)
    expect(res.err).toContain('nothing archived')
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
