// The desktop app's setup makes the sample vault by starting its core with `--write-sample`, before any vault is open.
import { expect, test } from 'bun:test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir } from '../helpers'

const server = join(import.meta.dir, '../../src/sidecar.ts')
const start = async (folder: string) => {
    const p = Bun.spawn(['bun', server, '--write-sample', folder, '--theme', 'paper'], { stdout: 'pipe', stderr: 'pipe', env: { ...process.env, BISMUTH_VAULT: '', BISMUTH_MEMORY: '' } })
    return { code: await p.exited, err: await new Response(p.stderr).text() }
}

test('it makes the vault, ends, and says why when it cannot', async () => {
    const root = tempDir('sample-flag-')
    const vault = join(root, 'Bismuth sample vault')
    expect((await start(vault)).code).toBe(0)
    expect(readFileSync(join(vault, '.settings'), 'utf8')).toContain('theme: paper')

    const taken = join(root, 'taken')
    mkdirSync(taken)
    writeFileSync(join(taken, 'letter.txt'), 'dear')
    const refused = await start(taken)
    expect(refused.code).toBe(1)
    expect(refused.err.trim().split('\n').at(-1)).toContain('already holds other files')
}, 30_000)
