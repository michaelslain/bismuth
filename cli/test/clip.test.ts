// `bismuth clip <url>` saves a web page as a note and prints {path, title, words}.
import { expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { makeVault } from '../../core/test/helpers'
import { useSpawnBudget } from '../../core/test/spawnBudget'

useSpawnBudget()

const CLI = join(import.meta.dir, '../src/index.ts')

async function run(args: string[], env: Record<string, string> = {}) {
    const proc = Bun.spawn(['bun', 'run', CLI, ...args], {
        stdout: 'pipe',
        stderr: 'pipe',
        env: { ...process.env, ...env },
    })
    const [o, err, code] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
    ])
    return { code, err: err.trim(), text: o.trim() }
}

test('clip with no url prints usage and fails', async () => {
    const v = makeVault({ '.settings': '# s\n' })
    const r = await run(['clip', '--vault', v])
    expect(r.code).toBe(1)
    expect(r.err).toContain('usage: clip <url>')
})

test('a bad folder fails with a plain message and writes nothing', async () => {
    const v = makeVault({ '.settings': '# s\n' })
    const r = await run(['clip', 'https://example.com/', '--folder', '../x', '--vault', v])
    expect(r.code).toBe(1)
    expect(r.err).toContain('must be inside the vault')
    expect(existsSync(join(v, '..', 'x'))).toBe(false)
})

test('an agent is refused a hidden folder and gets the same message note new gives', async () => {
    const v = makeVault({
        '.settings': 'folderVisibility:\n  secret: hidden\n',
        'secret/n.md': 'x',
    })
    const r = await run(
        ['clip', 'https://example.com/', '--folder', 'secret', '--vault', v],
        { BISMUTH_AGENT_CHANNEL: 'chat' },
    )
    expect(r.code).toBe(1)
    expect(r.err).toContain('refused: that path is not visible to this agent')
})

test('--images takes link or download only', async () => {
    const v = makeVault({ '.settings': '# s\n' })
    const r = await run(['clip', 'https://example.com/', '--images', 'all', '--vault', v])
    expect(r.code).toBe(1)
    expect(r.err).toContain('--images is link or download')
})
