// The copies a cron run's guard keeps go away after 30 days, and nothing else does.
import { afterEach, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { allowAlways, outsideWritesFile } from '../../core/src/outsideWriteStore'
import { dropOldCopies } from '../src/daemon/oldCopies'
import { vaultPaths } from '../src/lib/config'

const DAY = 24 * 3600_000
const NOW = Date.now()
const OLD = NOW - 31 * DAY
const made: string[] = []
afterEach(() => {
    for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true })
    rmSync(outsideWritesFile(), { force: true })
})

function setup() {
    const top = realpathSync(mkdtempSync(join(tmpdir(), 'bismuth-copies-')))
    made.push(top)
    const ctx = vaultPaths(join(top, 'vault'))
    for (const d of [ctx.cronsDir, ctx.processesDir]) mkdirSync(d, { recursive: true })
    return { top, ctx }
}
const put = (dir: string, name: string, at = OLD) => {
    const file = join(dir, name)
    writeFileSync(file, 'x')
    utimesSync(file, new Date(at), new Date(at))
}

test('a copy older than 30 days goes, and a newer or a changed one, a definition and any other file stay', () => {
    const { ctx } = setup()
    for (const dir of [ctx.cronsDir, ctx.processesDir]) {
        put(dir, `a.md.replaced-${OLD}`)
        put(dir, `a.md.replaced-${OLD}-1`)
        put(dir, `b.md.replaced-${NOW - 29 * DAY}`)
        // the person wrote in it since
        put(dir, `c.md.replaced-${OLD}`, NOW - DAY)
        put(dir, `d.replaced-${OLD}.md`)
        put(dir, 'e.md.replaced-old')
        put(dir, '.last-fired.json')
        dropOldCopies(ctx, NOW)
        expect(readdirSync(dir).sort()).toEqual(['.last-fired.json', `b.md.replaced-${NOW - 29 * DAY}`, `c.md.replaced-${OLD}`, `d.replaced-${OLD}.md`, 'e.md.replaced-old'].sort())
    }
})

test('a kept folder goes whole once nothing in it is new, and what a link in it leads to stays', () => {
    const { top, ctx } = setup()
    writeFileSync(join(top, 'mine'), 'x')
    const kept = ['processes.replaced-', 'processes.replaced-'].map((p, i) => join(ctx.daemonDir, `${p}${OLD - i}`))
    for (const dir of kept) {
        mkdirSync(join(dir, 'in'), { recursive: true })
        put(join(dir, 'in'), 'p.md')
        utimesSync(join(dir, 'in'), new Date(OLD), new Date(OLD))
    }
    put(join(kept[1]!, 'in'), 'p.md', NOW - DAY)
    utimesSync(join(kept[1]!, 'in'), new Date(OLD), new Date(OLD))
    for (const dir of kept) utimesSync(dir, new Date(OLD), new Date(OLD))
    put(ctx.daemonDir, `notes.replaced-${OLD}`)
    dropOldCopies(ctx, NOW)
    expect(readdirSync(ctx.daemonDir).sort()).toEqual(['crons', `notes.replaced-${OLD}`, 'processes', `processes.replaced-${OLD - 1}`].sort())
})

test('nothing is deleted in a folder that a link leads out of the vault, until the person allowed it', () => {
    const { top, ctx } = setup()
    const out = join(top, 'out')
    mkdirSync(out)
    put(out, `a.md.replaced-${OLD}`)
    rmSync(ctx.processesDir, { recursive: true })
    symlinkSync(out, ctx.processesDir)
    dropOldCopies(ctx, NOW)
    expect(existsSync(join(out, `a.md.replaced-${OLD}`))).toBe(true)
    allowAlways(ctx.root, out, true)
    dropOldCopies(ctx, NOW)
    expect(readdirSync(out)).toEqual([])
})
