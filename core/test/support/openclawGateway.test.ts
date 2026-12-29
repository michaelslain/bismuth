import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { processTree } from '../../../scripts/testHang'
import { listProcesses, stopProcess } from './openclawGateway'

/** Whether `pid` runs. In a container whose first process collects no orphans, one that ended stays listed as a zombie. */
const running = (pid: number) => {
    try {
        process.kill(pid, 0)
        return process.platform !== 'linux' || !/\) Z /.test(readFileSync(`/proc/${pid}/stat`, 'utf8'))
    } catch {
        return false
    }
}

/** A launcher that ends on SIGTERM, and the gateway it started, which ignores SIGTERM. */
async function startPair() {
    const gateway = `process.on('SIGTERM', () => {}); console.log(process.pid); setInterval(() => {}, 1000)`
    const launcher = Bun.spawn(
        [
            process.execPath,
            '-e',
            `Bun.spawn([process.execPath, '-e', ${JSON.stringify(gateway)}], { stdout: 'inherit' })
             process.on('SIGTERM', () => process.exit(0))
             setInterval(() => {}, 1000)`,
        ],
        { stdout: 'pipe', stderr: 'inherit' },
    )
    const { value } = await launcher.stdout.getReader().read()
    const pid = Number(new TextDecoder().decode(value).trim())
    expect(running(pid)).toBe(true)
    return { launcher, pid }
}

async function expectGone(pid: number) {
    try {
        for (let i = 0; i < 50 && running(pid); i++) await Bun.sleep(20)
        expect(running(pid)).toBe(false)
    } finally {
        if (running(pid)) process.kill(pid, 'SIGKILL')
    }
}

test('a gateway that ignores SIGTERM does not outlive its launcher', async () => {
    const { launcher, pid } = await startPair()
    await stopProcess(launcher, [], 500)
    await expectGone(pid)
}, 20_000)

test('a gateway whose launcher is already gone is stopped too', async () => {
    const { launcher, pid } = await startPair()
    const known = processTree(listProcesses(), launcher.pid)
    launcher.kill()
    await launcher.exited
    await stopProcess(launcher, known, 500)
    await expectGone(pid)
}, 20_000)
