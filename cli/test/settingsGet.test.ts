// `bismuth settings get` reads one dotted key given positionally (the form `settings set` takes)
// or by --key, from the merged feed with defaults filled in; an unknown key fails.
import { test, expect } from 'bun:test'
import { join } from 'node:path'
import { makeVault } from '../../core/test/helpers'
import { useSpawnBudget } from '../../core/test/spawnBudget'

useSpawnBudget()

const CLI = join(import.meta.dir, '../src/index.ts')

async function run(vault: string, ...args: string[]) {
    const proc = Bun.spawn(['bun', 'run', CLI, ...args, '--vault', vault], {
        stdout: 'pipe',
        stderr: 'pipe',
        env: { ...process.env },
    })
    const [o, err, code] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
    ])
    return { code, err: err.trim(), text: o.trim() }
}

test('a positional key prints only that value', async () => {
    const v = makeVault({ '.settings': 'transcription:\n  engine: marker\n' })
    const g = await run(v, 'settings', 'get', 'transcription.engine')
    expect(g.code).toBe(0)
    expect(g.text).toBe('marker')
})

test('an unset key prints its default; --key still works', async () => {
    const v = makeVault({ '.settings': '# s\n' })
    const g = await run(v, 'settings', 'get', 'transcription.engine')
    expect(g.text).toBe('auto')
    const k = await run(v, 'settings', 'get', '--key', 'transcription.engine')
    expect(k.text).toBe('auto')
    const obj = await run(v, 'settings', 'get', 'transcription')
    expect(JSON.parse(obj.text)).toMatchObject({ engine: 'auto' })
})

test('an unknown key fails instead of printing nothing', async () => {
    const v = makeVault({ '.settings': '# s\n' })
    const g = await run(v, 'settings', 'get', 'transcription.nope')
    expect(g.code).toBe(1)
    expect(g.err).toContain('no setting "transcription.nope"')
    expect(g.text).toBe('')
})

test('no key prints the whole feed; two keys are a usage error', async () => {
    const v = makeVault({ '.settings': '# s\n' })
    const all = await run(v, 'settings', 'get')
    expect(JSON.parse(all.text)).toHaveProperty('transcription')
    const two = await run(v, 'settings', 'get', 'a.b', '--key', 'c.d')
    expect(two.code).toBe(1)
})
