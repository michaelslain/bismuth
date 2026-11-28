import { afterEach, describe, expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ownerWatchdogScript, startOwnerWatchdog, watchParent } from './ownerWatch'

const alive = (pid: number) => {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}
const until = async (cond: () => boolean, ms: number) => {
    const end = Date.now() + ms
    while (Date.now() < end) {
        if (cond()) return true
        await Bun.sleep(50)
    }
    return cond()
}

const pids: number[] = []
const dirs: string[] = []
afterEach(() => {
    for (const p of pids.splice(0)) {
        try {
            process.kill(p, 'SIGKILL')
        } catch {}
    }
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('watchParent', () => {
    test('fires once when the parent pid changes', async () => {
        let ppid = 500
        let fired = 0
        watchParent(() => fired++, { intervalMs: 10, ppid: () => ppid })
        await Bun.sleep(40)
        expect(fired).toBe(0)
        ppid = 1
        await until(() => fired > 0, 500)
        await Bun.sleep(40)
        expect(fired).toBe(1)
    })

    test('never fires for a process launchd started directly', async () => {
        let ppid = 1
        let fired = 0
        watchParent(() => fired++, { intervalMs: 10, ppid: () => ppid })
        ppid = 77
        await Bun.sleep(60)
        expect(fired).toBe(0)
    })

    test('stop cancels the watch', async () => {
        let ppid = 500
        let fired = 0
        const stop = watchParent(() => fired++, { intervalMs: 10, ppid: () => ppid })
        stop()
        ppid = 1
        await Bun.sleep(60)
        expect(fired).toBe(0)
    })
})

describe('ownerWatchdogScript', () => {
    test('refuses a non-numeric argument', () => {
        expect(() => ownerWatchdogScript(Number.NaN, 2, 1)).toThrow()
        expect(() => ownerWatchdogScript(1, 2, -1)).toThrow()
    })
})

describe('startOwnerWatchdog', () => {
    test('kills a core whose JS thread is stuck once the owner is gone', async () => {
        const owner = spawn('sleep', ['30'], { stdio: 'ignore' })
        // A core that ignores SIGTERM and never yields to its event loop: no in-process timer or
        // signal handler of its own can ever run.
        const core = spawn(
            process.execPath,
            ['-e', "process.on('SIGTERM', () => {}); for (;;) {}"],
            { stdio: 'ignore' },
        )
        pids.push(owner.pid!, core.pid!)
        const dog = startOwnerWatchdog(owner.pid!, {
            corePid: core.pid!,
            graceSec: 1,
            pollSec: 0.2,
        })
        expect(dog).toBeNumber()
        pids.push(dog!)
        await Bun.sleep(600)
        expect(alive(core.pid!)).toBe(true)
        owner.kill('SIGKILL')
        expect(await until(() => !alive(core.pid!) || core.exitCode !== null || core.signalCode !== null, 6000)).toBe(true)
        expect(await until(() => !alive(dog!), 3000)).toBe(true)
    })

    test('ends at once when core exits on its own during the grace wait', async () => {
        const owner = spawn('sleep', ['30'], { stdio: 'ignore' })
        const core = spawn('sleep', ['30'], { stdio: 'ignore' })
        pids.push(owner.pid!, core.pid!)
        const dog = startOwnerWatchdog(owner.pid!, { corePid: core.pid!, graceSec: 20, pollSec: 0.2 })
        pids.push(dog!)
        owner.kill('SIGKILL')
        await Bun.sleep(600) // the watchdog is now inside its 20 s grace wait
        expect(alive(dog!)).toBe(true)
        core.kill('SIGKILL')
        expect(await until(() => !alive(dog!), 3000)).toBe(true)
    })

    test('ends by itself when core exits first', async () => {
        const owner = spawn('sleep', ['30'], { stdio: 'ignore' })
        const core = spawn('sleep', ['30'], { stdio: 'ignore' })
        pids.push(owner.pid!, core.pid!)
        const dog = startOwnerWatchdog(owner.pid!, { corePid: core.pid!, graceSec: 1, pollSec: 0.2 })
        pids.push(dog!)
        core.kill('SIGKILL')
        expect(await until(() => !alive(dog!), 3000)).toBe(true)
        expect(alive(owner.pid!)).toBe(true)
    })
})

describe('embed worker', () => {
    test('exits when core is gone even though its stdin is still held open', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'owner-watch-'))
        dirs.push(dir)
        const fixture = join(dir, 'worker.ts')
        const pidFile = join(dir, 'pid')
        writeFileSync(
            fixture,
            [
                `import { writeFileSync } from 'node:fs'`,
                `import { runEmbedWorker } from ${JSON.stringify(join(import.meta.dir, 'embedWorker.ts'))}`,
                `writeFileSync(${JSON.stringify(pidFile)}, String(process.pid))`,
                `void runEmbedWorker(async () => ({ run: async () => ({ data: new Float32Array(), dims: [0] }), dispose() {} }))`,
            ].join('\n'),
        )
        // The shell stands in for core; `sleep` holds the worker's stdin open after it dies.
        const core = spawn(
            '/bin/sh',
            ['-c', `sleep 30 | ${JSON.stringify(process.execPath)} run ${JSON.stringify(fixture)} >/dev/null 2>&1 & wait`],
            { stdio: 'ignore' },
        )
        pids.push(core.pid!)
        expect(await until(() => readFileSafe(pidFile) !== '', 15000)).toBe(true)
        const worker = Number(readFileSafe(pidFile))
        pids.push(worker)
        await Bun.sleep(500)
        expect(alive(worker)).toBe(true)
        core.kill('SIGKILL')
        expect(await until(() => !alive(worker), 8000)).toBe(true)
    }, 30000)
})

function readFileSafe(p: string): string {
    try {
        return readFileSync(p, 'utf8').trim()
    } catch {
        return ''
    }
}
