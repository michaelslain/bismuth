import { test, expect } from 'bun:test'
import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir } from './tempDirs'

// A test run leaves nothing in $TMPDIR (core/test/setup.ts). Before this, ~243,000 leftover dirs
// from raw mkdtempSync calls, spawned CLIs and shells slowed every process start on the machine.

const REPO = join(import.meta.dir, '..', '..')

// Makes temp dirs the three ways that leaked: a raw mkdtempSync, a spawned shell's `mktemp -d`, and
// a dir nobody registers anywhere. None of them is removed by the file itself.
const FIXTURE = `
import { test, expect } from 'bun:test'
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('leaks on purpose', () => {
    const raw = mkdtempSync(join(tmpdir(), 'leak-raw-'))
    writeFileSync(join(raw, 'note.md'), '# left behind\\n')
    const shell = Bun.spawnSync(['sh', '-c', 'mktemp -d']).stdout.toString().trim()
    expect(existsSync(raw)).toBe(true)
    expect(existsSync(shell)).toBe(true)
    console.log('RUN_TMPDIR=' + tmpdir())
})
`

test('a test run removes every temp dir its tests and their children make', () => {
    const outer = tempDir('tt-outer-')
    const work = tempDir('tt-fixture-')
    const file = join(work, 'leaky.test.ts')
    writeFileSync(file, FIXTURE)

    const run = Bun.spawnSync(['bun', 'test', file], {
        cwd: REPO,
        env: { ...process.env, TMPDIR: outer },
        stdout: 'pipe',
        stderr: 'pipe',
    })
    const out = run.stdout.toString() + run.stderr.toString()
    expect(out).toContain('1 pass')
    expect(run.exitCode).toBe(0)

    // The run's temp folder sat inside the outer one, and nothing of it is left.
    const runTmp = /RUN_TMPDIR=(\S+)/.exec(out)?.[1]
    expect(runTmp?.startsWith(outer)).toBe(true)
    expect(existsSync(runTmp!)).toBe(false)
    expect(readdirSync(outer)).toEqual([])
}, 60_000)
