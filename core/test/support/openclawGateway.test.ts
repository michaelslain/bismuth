import { expect, test } from 'bun:test'
import { stopProcess } from './openclawGateway'

const running = (pid: number) => {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}

test('a gateway that ignores SIGTERM does not outlive its launcher', async () => {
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
    try {
        await stopProcess(launcher, 500)
        await Bun.sleep(100)
        expect(running(pid)).toBe(false)
    } finally {
        if (running(pid)) process.kill(pid, 'SIGKILL')
    }
}, 20_000)
