import { test, expect } from 'bun:test'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { useSpawnBudget } from './spawnBudget'
import { tempDir } from './tempDirs'

useSpawnBudget()

// A test run leaves nothing in $TMPDIR (core/test/setup.ts), however it ends. Before this, ~243,000
// leftover dirs from raw mkdtempSync calls, spawned CLIs and shells slowed every process start on the machine.

const REPO = join(import.meta.dir, '..', '..')

// Makes temp dirs the three ways that leaked: a raw mkdtempSync, a spawned shell's `mktemp -d`, and
// a dir nobody registers anywhere. None of them is removed by the file itself.
const FIXTURE = `
import { test, expect } from 'bun:test'
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('leaks on purpose', async () => {
    const raw = mkdtempSync(join(tmpdir(), 'leak-raw-'))
    writeFileSync(join(raw, 'note.md'), '# left behind\\n')
    const shell = Bun.spawnSync(['sh', '-c', 'mktemp -d']).stdout.toString().trim()
    expect(existsSync(raw)).toBe(true)
    expect(existsSync(shell)).toBe(true)
    writeFileSync(process.env.TT_SEEN, tmpdir())
    if (process.env.TT_STAY) await Bun.sleep(60_000)
}, 60_000)
`

// Leaves a job going that writes by a folder it knows once the run is over. Not a system shell: macOS does not show
// the environment of one, so one that stands outside the run's folder cannot be told from the person's own.
const LATE = `
import { test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'

test('leaves a job behind', () => {
    writeFileSync(process.env.TT_SEEN, tmpdir())
    const job = "await Bun.sleep(1000); require('node:fs').mkdirSync(process.env.TMPDIR + '/known', { recursive: true })"
    Bun.spawn([process.execPath, '-e', job], { stdio: ['ignore', 'ignore', 'ignore'] }).unref()
})
`

/** A `bun test` of `text` with a machine temp folder of its own, run from the folder `from`. */
function start(text: string, { from = '.', env = {}, copies = 1 }: { from?: string; env?: Record<string, string>; copies?: number } = {}) {
    const outer = tempDir('tt-outer-')
    const work = tempDir('tt-fixture-')
    const files = Array.from({ length: copies }, (_, i) => join(work, `leaky${i}.test.ts`))
    const seen = join(work, 'seen')
    for (const f of files) writeFileSync(f, text)
    const run = Bun.spawn(['bun', 'test', ...(copies > 1 ? ['--parallel=2'] : []), ...files], {
        cwd: join(REPO, from),
        env: { ...process.env, TMPDIR: outer, TT_SEEN: seen, ...env },
        stdout: 'ignore',
        stderr: 'pipe',
    })
    return { outer, seen, run }
}

async function until(what: () => boolean, ms = 20_000): Promise<boolean> {
    for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(50)) if (what()) return true
    return what()
}

/** The run's own folder sat inside the machine's, and nothing is left there. */
async function expectNothingLeft({ outer, seen }: ReturnType<typeof start>) {
    expect(readFileSync(seen, 'utf8').startsWith(join(outer, 'bt-'))).toBe(true)
    await until(() => readdirSync(outer).length === 0)
    expect(readdirSync(outer)).toEqual([])
}

test('a test run removes every temp dir its tests and their children make', async () => {
    const r = start(FIXTURE)
    const err = await new Response(r.run.stderr).text()
    expect(err).toContain('1 pass')
    expect(await r.run.exited).toBe(0)
    await expectNothingLeft(r)
})

test('a run started in a workspace folder does too', async () => {
    const r = start(FIXTURE, { from: 'cli' })
    expect(await r.run.exited).toBe(0)
    await expectNothingLeft(r)
})

test('a job that would write after the run leaves nothing', async () => {
    const r = start(LATE)
    expect(await r.run.exited).toBe(0)
    await Bun.sleep(1500)
    await expectNothingLeft(r)
})

test.each([['temp dirs', FIXTURE], ['a job', LATE]])('a parallel run whose files leave %s leaves nothing', async (_, text) => {
    const r = start(text, { copies: 4 })
    expect(await r.run.exited).toBe(0)
    await Bun.sleep(1500)
    await expectNothingLeft(r)
})

test.skipIf(process.platform === 'win32').each(['SIGINT', 'SIGKILL'] as const)('a run ended by %s leaves none', async signal => {
    const r = start(FIXTURE, { env: { TT_STAY: '1' } })
    try {
        expect(await until(() => existsSync(r.seen))).toBe(true)
        expect(readdirSync(r.outer)).toHaveLength(1)
    } finally {
        r.run.kill(signal)
    }
    await r.run.exited
    await expectNothingLeft(r)
})

test('every folder that holds tests loads the preload when a run starts in it', () => {
    const { workspaces } = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')) as { workspaces: string[] }
    for (const dir of [...workspaces, 'bench', 'scripts'])
        expect(readFileSync(join(REPO, dir, 'bunfig.toml'), 'utf8'), dir).toContain('preload = ["../core/test/setup.ts"]')
})
