import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeVault } from '../../core/test/helpers'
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
