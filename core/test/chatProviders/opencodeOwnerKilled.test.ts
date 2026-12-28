// The shared `opencode serve` ends with the process that started it, also when that one is killed, and a start stops a
// server that an earlier process left.
import { afterEach, expect, test } from 'bun:test'
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pidAlive } from '../../src/daemonState'
import { useSpawnBudget } from '../spawnBudget'
import { tempDir } from '../tempDirs'

useSpawnBudget()

const started: number[] = []
afterEach(() => {
    for (const pid of started.splice(0)) {
        try {
            process.kill(pid, 'SIGKILL')
        } catch {
            /* gone, as it should be */
        }
    }
})

const until = async (cond: () => boolean, ms = 15_000) => {
    for (const end = Date.now() + ms; Date.now() < end && !cond(); ) await Bun.sleep(50)
    return cond()
}

test.skipIf(process.platform === 'win32')('a killed core leaves no server, and one that was left is stopped by the next start', async () => {
    const dir = tempDir('oc-owner-')
    const [bin, log, home] = [join(dir, 'opencode'), join(dir, 'pids'), join(dir, 'home')]
    writeFileSync(bin, `#!/bin/sh\n[ "$1" = --version ] && echo 1.18.4 && exit 0\necho $$ >> "${log}"\necho "opencode server listening on http://127.0.0.1:1"\nwhile :; do sleep 1; done\n`)
    chmodSync(bin, 0o755)
    writeFileSync(
        join(dir, 'core.ts'),
        `const { ensureOpencodeServer } = await import(${JSON.stringify(join(import.meta.dir, '../../src/chatProviders/opencode/opencodeServer.ts'))})
         await ensureOpencodeServer(${JSON.stringify(bin)})
         setInterval(() => {}, 1000)`,
    )
    const servers = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(Number) : [])
    /** Starts a core and gives its pid and that of its server. */
    const core = async () => {
        const before = servers().length
        const proc = Bun.spawn([process.execPath, join(dir, 'core.ts')], { env: { ...process.env, BISMUTH_HOME: home }, stdin: 'ignore', stdout: 'ignore', stderr: 'inherit' })
        started.push(proc.pid)
        expect(await until(() => servers().length > before)).toBe(true)
        const server = servers().at(-1)!
        started.push(server)
        const record = join(home, 'owned-processes', `${server}.json`)
        expect(await until(() => existsSync(record))).toBe(true)
        return { proc, server, record }
    }

    const first = await core()
    first.proc.kill('SIGKILL')
    expect(await until(() => !pidAlive(first.server))).toBe(true)

    // as if what stops the server had been killed with its core
    const left = Bun.spawn(['sleep', '600'], { detached: true, stdin: 'ignore' })
    started.push(left.pid)
    const { processStart } = await import('../../src/processStart')
    writeFileSync(first.record, JSON.stringify({ pid: left.pid, start: await processStart(left.pid), owner: first.proc.pid, ownerStart: 'gone' }))
    const second = await core()
    expect(await until(() => left.signalCode !== null)).toBe(true)
    expect(pidAlive(second.server)).toBe(true)
}, 60_000)
