import { expect, test } from 'bun:test'
import { linkSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeVault, tempDir } from '../../core/test/helpers'
import { runCli } from './visibilityLeak'

const SECRET = '---\nvisibility: hidden\n---\n[[a/Plan]]\n'
const read = (vault: string, path: string) => readFileSync(join(vault, path), 'utf8')

test('`bismuth move` has the links follow, and moving back takes them back', async () => {
    const vault = makeVault({ 'a/Plan.md': '', 'n.md': '[[a/Plan]] [[Plan|p]]\n' })
    const r = await runCli(['move', 'a', 'b', '--vault', vault], { channel: 'owner' })
    expect(JSON.parse(r.stdout)).toEqual({ ok: true, links: { notes: ['n.md'], left: [] } })
    expect(read(vault, 'n.md')).toBe('[[b/Plan]] [[Plan|p]]\n')
    // an absolute path into the vault names the same entry
    await runCli(['move', join(vault, 'b'), 'a', '--vault', vault], { channel: 'owner' })
    expect(read(vault, 'n.md')).toBe('[[a/Plan]] [[Plan|p]]\n')
}, 30_000)

test('an agent’s `bismuth move` leaves a hidden note alone and does not name it', async () => {
    const vault = makeVault({ '.settings': '', 'a/Plan.md': '', 'n.md': '[[a/Plan]]\n', 'secret.md': SECRET })
    const r = await runCli(['move', 'a/Plan.md', 'a/Scheme.md', '--vault', vault], { channel: 'daemon' })
    expect(r.code, r.stderr).toBe(0)
    expect(r.stdout + r.stderr).not.toContain('secret')
    expect([read(vault, 'n.md'), read(vault, 'secret.md')]).toEqual(['[[a/Scheme]]\n', SECRET])
}, 30_000)

test('an agent’s command neither changes nor prints a note that is one file with one another vault hides', async () => {
    const other = makeVault({ '.settings': 'folderVisibility:\n  Private: hidden\n', 'Private/s.md': 'HIDDENWORD [[a/Plan]]\n' })
    const vault = makeVault({ '.settings': '', 'a/Plan.md': '', 'n.md': '[[a/Plan]]\n' })
    linkSync(join(other, 'Private/s.md'), join(vault, 'twin.md'))
    const prior = process.env.BISMUTH_DAEMON_DIR
    process.env.BISMUTH_DAEMON_DIR = tempDir('move-daemon-')
    mkdirSync(process.env.BISMUTH_DAEMON_DIR, { recursive: true })
    writeFileSync(join(process.env.BISMUTH_DAEMON_DIR, 'vaults.json'), JSON.stringify([vault, other]))
    try {
        const runs = [['move', 'a/Plan.md', 'a/Scheme.md'], ['read', 'twin.md'], ['write', 'twin.md', '--body', 'gone'], ['search', 'HIDDENWORD'], ['render', join(other, 'Private/s.md')]]
        for (const args of runs) {
            const r = await runCli([...args, '--vault', vault], { channel: 'chat' })
            expect(r.stdout + r.stderr, args.join(' ')).not.toContain('HIDDENWORD [[')
            if (args[0] === 'move') expect(r.code, r.stderr).toBe(0)
        }
        expect(read(vault, 'n.md')).toBe('[[a/Scheme]]\n')
        expect(read(other, 'Private/s.md')).toBe('HIDDENWORD [[a/Plan]]\n')
        const mine = await runCli(['read', 'twin.md', '--vault', vault], { channel: 'owner' })
        expect(mine.stdout).toContain('HIDDENWORD')
    } finally {
        if (prior === undefined) delete process.env.BISMUTH_DAEMON_DIR
        else process.env.BISMUTH_DAEMON_DIR = prior
    }
}, 60_000)
