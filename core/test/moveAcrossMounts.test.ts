// Moving notes where a folder is a mount of its own, as in the sandbox of an agent's shell on Linux: a rename
// out of the folder fails, and nothing may be lost, doubled or given another file's ink.
import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync, realpathSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { deleteEntry } from '../src/files'
import { makeVault } from './helpers'
import { sweepTempDirs } from './tempDirs'

afterAll(sweepTempDirs)

const mounts = process.platform === 'linux' && Bun.spawnSync(['sh', '-c', 'bwrap --dev-bind / / true']).exitCode === 0

/** Runs the CLI in `vault` with its folder `N` as a mount. */
function cli(vault: string, ...args: string[]) {
    const entry = join(import.meta.dir, '../../cli/src/index.ts')
    const p = Bun.spawnSync(['bwrap', '--dev-bind', '/', '/', '--bind', join(vault, 'N'), join(vault, 'N'), process.execPath, entry, ...args, '--vault', vault], {
        env: { ...process.env, SANDBOX_RUNTIME: '1' },
    })
    return { ok: p.exitCode === 0, text: p.stdout.toString() + p.stderr.toString() }
}

describe.skipIf(!mounts)('a folder that is a mount', () => {
    test('a note that cannot leave it stays whole, and the command says what to do', () => {
        const vault = realpathSync(makeVault({ 'N/a.md': 'A', 'Other/b.md': 'B' }))
        for (const args of [['move', 'N/a.md', 'Other/a.md'], ['delete', 'N/a.md']]) {
            const r = cli(vault, ...args)
            expect(r.ok).toBe(false)
            expect(r.text).toContain('bismuth_cli')
        }
        expect(readFileSync(join(vault, 'N/a.md'), 'utf8')).toBe('A')
        expect(existsSync(join(vault, 'Other/a.md'))).toBe(false)
    })

    test('a file does not take the ink left at its new name', () => {
        const vault = realpathSync(makeVault({ 'N/a.pdf': 'A', 'N/a.pdf.draw': 'INK A', 'N/b.pdf.draw': 'INK B' }))
        expect(cli(vault, 'move', 'N/a.pdf', 'N/b.pdf').ok).toBe(false)
        expect(readdirSync(join(vault, 'N')).sort()).toEqual(['a.pdf', 'a.pdf.draw', 'b.pdf.draw'])
        expect(readFileSync(join(vault, 'N/a.pdf.draw'), 'utf8')).toBe('INK A')
        expect(readFileSync(join(vault, 'N/b.pdf.draw'), 'utf8')).toBe('INK B')
    })

    test('a base that cannot be moved to the trash is not left in two forms', () => {
        const text = '---\ntype: base\nmode: collection\nview: table\n---\n'
        const vault = realpathSync(makeVault({ 'N/T.md': text }))
        const r = cli(vault, 'base', 'migrate', 'N/T.md')
        expect(r.text).toContain('bismuth_cli')
        expect(readdirSync(join(vault, 'N'))).toEqual(['T.md'])
        expect(readFileSync(join(vault, 'N/T.md'), 'utf8')).toBe(text)
    })
})

test.skipIf(process.platform === 'win32')('a base that is a link keeps its new form when the old one is in the trash', () => {
    const vault = realpathSync(makeVault({ 'real/T.md': '---\ntype: base\nmode: collection\nview: table\n---\n' }))
    symlinkSync('real/T.md', join(vault, 'L.md'))
    const p = Bun.spawnSync([process.execPath, join(import.meta.dir, '../../cli/src/index.ts'), 'base', 'migrate', 'L.md', '--vault', vault])
    expect(p.exitCode).toBe(0)
    expect(existsSync(join(vault, 'L.base.jsonl'))).toBe(true)
    expect(existsSync(join(vault, 'real/T.md'))).toBe(true)
})

test.skipIf(process.platform === 'win32')('a folder link goes to the trash without the drawing beside it that has its name', () => {
    const vault = realpathSync(makeVault({ 'real/a.md': 'a', 'Sketches.draw': 'ink' }))
    symlinkSync('real', join(vault, 'Sketches'))
    deleteEntry(vault, 'Sketches')
    expect(readdirSync(vault).filter(n => !n.startsWith('.')).sort()).toEqual(['Sketches.draw', 'real'])
})
