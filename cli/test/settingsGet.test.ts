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

test('settings find prints the answering settings, best first, with the vault values', async () => {
    const v = makeVault({ '.settings': 'appearance:\n  textSize: 120\n' })
    const g = await run(v, 'settings', 'find', 'text', 'size')
    expect(g.code).toBe(0)
    const hits = JSON.parse(g.text)
    expect(hits[0]).toMatchObject({
        key: 'appearance.textSize',
        value: 120,
        default: 100,
        min: 70,
        max: 200,
    })
    expect(typeof hits[0].about).toBe('string')
    // a size with no line of its own reports what textSize gives it
    const ui = await run(v, 'settings', 'find', 'uiFontSize')
    expect(JSON.parse(ui.text)[0]).toMatchObject({
        key: 'appearance.uiFontSize',
        value: 13.8,
        default: 11.5,
    })
})

test('settings find reports a design token as its override or its default', async () => {
    const v = makeVault({
        '.settings': "appearance:\n  tokens:\n    fs-body: '14px'\n",
    })
    const g = await run(v, 'settings', 'find', 'fs-body')
    const byKey = Object.fromEntries(
        JSON.parse(g.text).map((h: { key: string }) => [h.key, h]),
    )
    expect(byKey['appearance.tokens.fs-body']).toMatchObject({
        value: '14px',
        default: '13px',
    })
    expect(byKey['appearance.tokens.fs-body-lg']).toMatchObject({
        value: '13.5px',
        default: '13.5px',
    })
})

test('settings find lists the vault custom themes among the theme values', async () => {
    const v = makeVault({
        '.settings': '# s\n',
        '.themes/mine.yaml': 'label: Mine\nextends: ink\n',
    })
    const g = await run(v, 'settings', 'find', 'theme')
    const theme = JSON.parse(g.text).find(
        (h: { key: string }) => h.key === 'appearance.theme',
    )
    expect(theme.values).toContain('mine')
})

test('settings find with no words or no match fails and prints nothing', async () => {
    const v = makeVault({ '.settings': '# s\n' })
    const none = await run(v, 'settings', 'find')
    expect(none.code).toBe(1)
    expect(none.err).toContain('usage: settings find <words>')
    const miss = await run(v, 'settings', 'find', 'zzzqqq')
    expect(miss.code).toBe(1)
    expect(miss.err).toContain('no setting matches "zzzqqq"')
    expect(miss.text).toBe('')
})
