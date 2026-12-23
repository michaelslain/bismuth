// What the app-driving probes share: core and Vite on their own ports, stopped with everything they
// started, and the page helpers over a chromeSession.
import { spawn, type ChildProcess } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Cdp } from './chromeSession'

const ROOT = join(import.meta.dir, '..')

export const mintToken = () => [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('')

export const waitFor = async <T>(fn: () => Promise<T> | T, ms = 30_000, every = 250): Promise<T | undefined> => {
    const end = Date.now() + ms
    while (Date.now() < end) {
        const v = await Promise.resolve(fn()).catch(() => undefined)
        if (v) return v
        await Bun.sleep(every)
    }
    return undefined
}

const live = new Set<ChildProcess>()
const signalGroup = (p: ChildProcess, signal: NodeJS.Signals) => {
    try {
        if (p.pid) process.kill(-p.pid, signal)
    } catch {}
}
const reap = () => live.forEach(p => signalGroup(p, 'SIGTERM'))
let hooked = false

/** A child that leads its own process group, so stopping it stops what it started. */
export const spawnGroup = (cmd: string, args: string[], env: Record<string, string | undefined>, cwd = ROOT): ChildProcess => {
    if (!hooked) {
        hooked = true
        // a detached group misses the terminal's Ctrl-C
        process.on('exit', reap)
        for (const s of ['SIGINT', 'SIGTERM'] as const) process.once(s, () => process.exit(1))
    }
    const p = spawn(cmd, args, { cwd, env, detached: true, stdio: ['ignore', 'ignore', 'inherit'] })
    live.add(p)
    return p
}

export const stopGroup = async (p: ChildProcess) => {
    const gone = () => p.exitCode !== null || p.signalCode !== null
    // the leader first, so it can close its own children; what is left of the group goes after
    p.kill('SIGTERM')
    for (let i = 0; i < 40 && !gone(); i++) await Bun.sleep(250)
    signalGroup(p, 'SIGKILL')
    live.delete(p)
}

export const stopAll = () => Promise.all([...live].map(stopGroup))

/** `bin` is a compiled core; without it the source server runs. */
export const startCore = (o: { port: number; vault: string; memory: string; env: Record<string, string | undefined>; bin?: string }) =>
    spawnGroup(o.bin ?? 'bun', [...(o.bin ? [] : [join(ROOT, 'core/src/server.ts')]), '--port', String(o.port), '--vault', o.vault, '--memory', o.memory], o.env)

/** Vite's own binary, not `bun x vite`, which outlives a signalled parent. */
export const startVite = (port: number, env: Record<string, string | undefined>, args: string[] = []) =>
    spawnGroup(join(ROOT, 'app', 'node_modules', '.bin', 'vite'), ['--port', String(port), '--strictPort', ...args], env, join(ROOT, 'app'))

/** `ev` evaluates in the page and throws what the page threw; `shot` writes `<out>/<name>.png`. */
export const pageHelpers = (cdp: Cdp, out: string) => ({
    ev: async <T = any>(expression: string): Promise<T> => {
        const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
        if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400))
        return r.result.value
    },
    shot: async (name: string) => writeFileSync(join(out, `${name}.png`), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64')),
})
