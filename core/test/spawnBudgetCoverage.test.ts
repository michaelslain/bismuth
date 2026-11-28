import { expect, test } from 'bun:test'
import { Glob } from 'bun'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// A test file that starts a fake binary (core/test/support/fake*.ts) waits on a process start,
// which under a loaded parallel gate outlasts Bun's 5s default: it calls useSpawnBudget()
// (core/test/spawnBudget.ts). Files that import slowGate.ts run one at a time and are exempt.
const CORE = join(import.meta.dir, '..')
const FAKE = /support\/fake[A-Za-z0-9]+\.ts/
const BUDGET = /\buseSpawnBudget\(\)/
const SLOW = /from '\.\.?\/(\.\.\/)?slowGate'/

test('every core test that starts a fake binary carries the spawn budget', () => {
    const missing = [...new Glob('test/**/*.test.ts').scanSync({ cwd: CORE })]
        .filter(f => {
            const src = readFileSync(join(CORE, f), 'utf8')
            return FAKE.test(src) && !BUDGET.test(src) && !SLOW.test(src)
        })
        .map(f => join('core', f))
        .sort()
    expect(missing).toEqual([])
})
