import { expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnGroup, stopGroup, waitFor } from './appHarness'

const alive = (pid: number) => {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}

test('stopping a child also stops what it started', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-'))
    const file = join(dir, 'pid')
    const p = spawnGroup('sh', ['-c', `sleep 60 & echo $! > ${file}; wait`], process.env, dir)
    const pid = await waitFor(() => (existsSync(file) ? Number(readFileSync(file, 'utf8')) : 0), 5_000, 20)
    expect(alive(pid!)).toBe(true)
    await stopGroup(p)
    expect(await waitFor(() => !alive(pid!), 5_000, 20)).toBe(true)
    rmSync(dir, { recursive: true, force: true })
})
