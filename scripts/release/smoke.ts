// scripts/release/smoke.ts: start what a release bundle ships and see that it works.
//
//   bun scripts/release/smoke.ts --dir <release-out>        the bundle for this machine
//   bun scripts/release/smoke.ts --app <Bismuth.app>        a built .app (macOS)
//   bun scripts/release/smoke.ts --sidecar <bismuth-core-…> --resources <resources dir>
//                                                           parts only (no bundle yet): implies --no-app
//   --no-app                                                skip starting the app window
//
// The bundle comes from the finished installer: the mounted dmg's app (macOS), the AppImage
// (Linux), the installed setup exe (Windows). The sidecar runs with the bundle's own resources on a
// small temp vault and a temp home, so nothing real is read or written. Every wait has a limit.
// Exit 1 names each failed check.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import {
    chmodSync,
    copyFileSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    realpathSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { mintOwnerToken } from '../../core/src/ownerToken'
import { currentPlatform, versionInName } from './assets'

export const WIN = process.platform === 'win32'
export const MAC = process.platform === 'darwin'
export const LINUX = process.platform === 'linux'

export const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))

/** Poll `fn` until it returns something truthy, for at most `ms`; throws naming `what`. */
export async function waitFor<T>(
    fn: () => T | Promise<T>,
    ms: number,
    what: string,
    every = 250,
): Promise<NonNullable<T>> {
    const end = Date.now() + ms
    let last = ''
    while (Date.now() < end) {
        try {
            const v = await fn()
            if (v) return v as NonNullable<T>
        } catch (e) {
            last = e instanceof Error ? e.message : String(e)
        }
        await sleep(every)
    }
    throw new Error(`timed out after ${ms / 1000}s waiting for ${what}${last ? ` (${last})` : ''}`)
}

/** First path under `root`, at most `depth` folders down, for which `pred` holds. */
export function findFirst(
    root: string,
    pred: (path: string, isDir: boolean) => boolean,
    depth = 8,
): string | undefined {
    if (depth < 0) return undefined
    let names: string[]
    try {
        names = readdirSync(root)
    } catch {
        return undefined
    }
    for (const n of names.sort()) {
        const p = join(root, n)
        let isDir = false
        try {
            isDir = statSync(p).isDirectory()
        } catch {
            continue
        }
        if (pred(p, isDir)) return p
        if (isDir) {
            const hit = findFirst(p, pred, depth - 1)
            if (hit) return hit
        }
    }
    return undefined
}

export function freePort(): Promise<number> {
    return new Promise((res, rej) => {
        const s = createServer()
        s.once('error', rej)
        s.listen(0, '127.0.0.1', () => {
            const port = (s.address() as { port: number }).port
            s.close(() => res(port))
        })
    })
}

/** Run a command to completion within `ms`; never throws. */
export function run(cmd: string, args: string[], ms: number, env?: NodeJS.ProcessEnv, cwd?: string) {
    const r = spawnSync(cmd, args, {
        encoding: 'utf8',
        timeout: ms,
        env: env ?? process.env,
        cwd,
        windowsHide: true,
    })
    return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}`, timedOut: r.error?.name === 'Error' && /ETIMEDOUT/.test(String(r.error)) }
}

/** Where the desktop app keeps its saved vault (Tauri's app_config_dir), for a given home. On
 *  Windows the system names the folder, the given home's or the real user's, so it is both. */
function appConfigDirs(home: string): string[] {
    const id = 'com.bismuth.app'
    if (MAC) return [join(home, 'Library', 'Application Support', id)]
    if (WIN) return [join(home, 'AppData', 'Roaming', id), join(process.env.APPDATA!, id)]
    return [join(home, '.config', id)]
}

/** Stop a process we started and everything under it. */
export function killTree(child: ChildProcess | undefined): void {
    if (!child?.pid || child.exitCode !== null) return
    try {
        if (WIN) spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true })
        else process.kill(-child.pid, 'SIGKILL')
    } catch {
        try {
            child.kill('SIGKILL')
        } catch {
            /* already gone */
        }
    }
}

export type Parts = {
    /** the compiled core sidecar */
    sidecar: string
    /** the directory holding relay/, bismuth-tools/, ort/ (Tauri's staged resources) */
    resources: string
    /** how to start the whole app, when the bundle has one */
    appCommand?: { cmd: string; args: string[]; env?: Record<string, string> }
}

const exe = (name: string) => (WIN ? `${name}.exe` : name)

/** The resources directory is the parent of `bismuth-tools`, wherever the bundle put it. */
function resourcesAround(root: string): string {
    const tools = findFirst(root, (p, d) => d && basename(p) === 'bismuth-tools')
    if (!tools) throw new Error(`no bismuth-tools resource under ${root}`)
    return dirname(tools)
}

export function installerFor(dir: string): string {
    const { installers } = currentPlatform()
    // the first installer of a platform is the one that is tested (the AppImage on Linux)
    const hit = readdirSync(dir).find(f => {
        const v = versionInName(f)
        return v !== null && f === installers(v)[0]
    })
    if (!hit) throw new Error(`no installer for this machine in ${dir} (wanted ${installers('<version>')[0]})`)
    return join(dir, hit)
}

function appParts(app: string): Parts {
    const macos = join(app, 'Contents', 'MacOS')
    const plist = run('plutil', ['-extract', 'CFBundleExecutable', 'raw', join(app, 'Contents', 'Info.plist')], 20_000)
    const main = plist.status === 0 ? plist.out.trim() : 'bismuth'
    return {
        sidecar: join(macos, 'bismuth-core'),
        resources: resourcesAround(join(app, 'Contents')),
        appCommand: { cmd: join(macos, main), args: [] },
    }
}

/** Opens the installer for this machine into `work` and returns what it holds. */
export function openInstaller(installer: string, work: string, cleanups: (() => void)[]): Parts {
    if (MAC) {
        const mnt = join(work, 'mnt')
        mkdirSync(mnt, { recursive: true })
        const at = run('hdiutil', ['attach', '-nobrowse', '-readonly', '-noverify', '-mountpoint', mnt, installer], 180_000)
        if (at.status !== 0) throw new Error(`hdiutil attach failed: ${at.out.trim()}`)
        cleanups.push(() => void run('hdiutil', ['detach', '-force', mnt], 60_000))
        const app = readdirSync(mnt).find(f => f.endsWith('.app'))
        if (!app) throw new Error('the dmg holds no .app')
        const copy = join(work, 'Bismuth.app')
        const cp = run('ditto', [join(mnt, app), copy], 300_000)
        if (cp.status !== 0) throw new Error(`copying the app out of the dmg failed: ${cp.out.trim()}`)
        return appParts(copy)
    }
    if (WIN) {
        const inst = join(work, 'installed')
        // NSIS: /S is silent, /D sets the folder and must be last, unquoted.
        const r = run(installer, ['/S', `/D=${inst}`], 300_000)
        if (r.status !== 0) throw new Error(`the setup exe failed (status ${r.status}): ${r.out.trim()}`)
        return {
            sidecar: join(inst, 'bismuth-core.exe'),
            resources: resourcesAround(inst),
            appCommand: { cmd: join(inst, 'bismuth.exe'), args: [] },
        }
    }
    const image = join(work, basename(installer))
    copyFileSync(installer, image)
    chmodSync(image, 0o755)
    const x = run(image, ['--appimage-extract'], 300_000, { ...process.env, APPIMAGE_EXTRACT_AND_RUN: '1' }, work)
    if (x.status !== 0) throw new Error(`--appimage-extract failed: ${x.out.trim()}`)
    const root = join(work, 'squashfs-root')
    const sidecar = findFirst(root, (p, d) => !d && basename(p) === 'bismuth-core')
    if (!sidecar) throw new Error('the AppImage holds no bismuth-core')
    return {
        sidecar,
        resources: resourcesAround(root),
        appCommand: { cmd: 'xvfb-run', args: ['-a', image], env: { APPIMAGE_EXTRACT_AND_RUN: '1' } },
    }
}

export type Sandbox = { dir: string; vault: string; memory: string; home: string; env: Record<string, string> }

/** A temp home, a temp vault with two linked notes, and the env that points everything at them. */
export function makeSandbox(label: string): Sandbox {
    // the real path: Tauri will not start the sidecar of an app run through a symlink, and a Mac's
    // temp folder is one (/var); on Windows this also spells out a short name (RUNNER~1)
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), `bismuth-${label}-`)))
    const vault = join(dir, 'vault')
    const memory = join(dir, 'memory')
    const home = join(dir, 'home')
    for (const d of [join(vault, 'sub'), memory, join(home, '.bismuth')]) mkdirSync(d, { recursive: true })
    writeFileSync(join(vault, 'a.md'), '# A\n\nSee [[b]].\n')
    writeFileSync(join(vault, 'b.md'), '# B\n\nBack to [[a]].\n')
    const env: Record<string, string> = {
        HOME: home,
        USERPROFILE: home,
        BISMUTH_HOME: join(home, '.bismuth'),
        BISMUTH_VAULT: vault,
        BISMUTH_MEMORY: memory,
        BROWSER: 'none',
    }
    return { dir, vault, memory, home, env }
}

type Check = { name: string; ok: boolean; detail: string }

export async function smoke(argv: string[]): Promise<number> {
    const flag = (n: string) => {
        const i = argv.indexOf(`--${n}`)
        return i >= 0 ? argv[i + 1] : undefined
    }
    const noApp = argv.includes('--no-app') || !!flag('sidecar')
    const checks: Check[] = []
    const record = (name: string, ok: boolean, detail = '') => {
        checks.push({ name, ok, detail })
        console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`)
    }
    const step = async (name: string, fn: () => Promise<string | void> | string | void) => {
        try {
            record(name, true, (await fn()) || '')
            return true
        } catch (e) {
            record(name, false, e instanceof Error ? e.message : String(e))
            return false
        }
    }

    const cleanups: (() => void)[] = []
    const sb = makeSandbox('smoke')
    cleanups.push(() => rmSync(sb.dir, { recursive: true, force: true, maxRetries: 3 }))
    let core: ChildProcess | undefined
    let appProc: ChildProcess | undefined
    try {
        let parts: Parts
        try {
            if (flag('sidecar')) {
                parts = { sidecar: resolve(flag('sidecar')!), resources: resolve(flag('resources') ?? '') }
            } else if (flag('app')) parts = appParts(resolve(flag('app')!))
            else {
                const dir = flag('dir')
                if (!dir) throw new Error('usage: smoke.ts --dir <release-out> | --app <.app> | --sidecar <file> --resources <dir>  [--no-app]')
                parts = openInstaller(installerFor(resolve(dir)), sb.dir, cleanups)
            }
            if (!existsSync(parts.sidecar)) throw new Error(`no sidecar at ${parts.sidecar}`)
            record('bundle opened', true, parts.sidecar)
        } catch (e) {
            record('bundle opened', false, e instanceof Error ? e.message : String(e))
            return 1
        }

        const token = mintOwnerToken()
        const port = await freePort()
        const base = `http://127.0.0.1:${port}`
        const ort = join(parts.resources, 'ort')
        // Only the ort dir is passed on: the install, daemon and relay bundles would register
        // services and shell hooks, which a smoke test must not do even under a temp home.
        const env = {
            ...process.env,
            ...sb.env,
            BISMUTH_OWNER_TOKEN: token,
            BISMUTH_CORE_SIDECAR: '1',
            BISMUTH_ORT_DIR: ort,
            BISMUTH_NO_BOOT_DOCTOR: '1',
        }
        let log = ''
        core = spawn(parts.sidecar, ['--vault', sb.vault, '--memory', sb.memory, '--port', String(port)], {
            env,
            detached: !WIN,
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
        })
        core.stdout?.on('data', d => (log += d))
        core.stderr?.on('data', d => (log += d))
        const api = (path: string, init: RequestInit = {}) =>
            fetch(`${base}${path}`, {
                ...init,
                headers: { 'x-bismuth-token': token, 'content-type': 'application/json', ...(init.headers ?? {}) },
                signal: AbortSignal.timeout(20_000),
            })

        const up = await step('sidecar starts', async () => {
            await waitFor(
                async () => {
                    if (core!.exitCode !== null) throw new Error(`exited with ${core!.exitCode}`)
                    return (await api('/tree')).ok
                },
                90_000,
                'the sidecar to answer /tree',
            )
        })
        if (up) {
            await step('tree lists the vault', async () => {
                const tree = (await (await api('/tree')).json()) as { path: string }[]
                const paths = tree.map(e => e.path)
                for (const p of ['a.md', 'b.md', 'sub']) if (!paths.includes(p)) throw new Error(`${p} missing from ${paths.join(', ')}`)
            })
            await step('graph links the notes', async () => {
                const g = (await (await api('/graph')).json()) as { nodes?: unknown[]; edges?: unknown[]; links?: unknown[] }
                const nodes = g.nodes?.length ?? 0
                const edges = (g.edges ?? g.links)?.length ?? 0
                if (nodes < 2 || edges < 1) throw new Error(`${nodes} nodes, ${edges} edges`)
                return `${nodes} nodes, ${edges} edges`
            })
            await step('writes a note in a subfolder', async () => {
                const put = await api('/file', { method: 'PUT', body: JSON.stringify({ path: 'sub/new.md', contents: '# New\n' }) })
                if (!put.ok) throw new Error(`PUT /file answered ${put.status}`)
                const disk = readFileSync(join(sb.vault, 'sub', 'new.md'), 'utf8')
                if (disk !== '# New\n') throw new Error(`file on disk reads ${JSON.stringify(disk)}`)
                const back = await (await api('/file?path=sub/new.md')).text()
                if (back !== '# New\n') throw new Error(`GET /file reads ${JSON.stringify(back)}`)
            })
            await step('terminal echoes', async () => {
                const typed = WIN ? "echo ('SMOKE_' + (40+2))\r" : 'echo SMOKE_$((40+2))\r'
                const seen = await new Promise<string>((res, rej) => {
                    const ws = new WebSocket(`ws://127.0.0.1:${port}/terminal?cols=80&rows=24&termId=smoke`, {
                        headers: { 'x-bismuth-token': token },
                    } as unknown as string[]) // Bun's client takes headers; the DOM type does not say so
                    ws.binaryType = 'arraybuffer'
                    let out = ''
                    const timer = setTimeout(() => {
                        ws.close(1000)
                        rej(new Error(`no echo within 30s, saw ${JSON.stringify(out.slice(-200))}`))
                    }, 30_000)
                    const done = () => out.includes('SMOKE_42')
                    ws.onopen = () => {
                        const b = new TextEncoder().encode(typed)
                        const frame = new Uint8Array(1 + b.length)
                        frame[0] = 0
                        frame.set(b, 1)
                        // sent after a beat so the shell has drawn its prompt
                        setTimeout(() => ws.send(frame), 1500)
                    }
                    ws.onmessage = ev => {
                        out += typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(ev.data as ArrayBuffer)
                        if (done()) {
                            clearTimeout(timer)
                            ws.close(1000)
                            res(out)
                        }
                    }
                    ws.onerror = () => {
                        clearTimeout(timer)
                        rej(new Error('terminal socket error'))
                    }
                })
                return `${seen.length} bytes`
            })
        } else console.log(`sidecar output:\n${log.slice(-2000)}`)

        const binding = join(ort, 'onnxruntime_binding.node')
        if (MAC && process.arch === 'x64' && !existsSync(binding))
            console.log('SKIP embedder binding loads (onnxruntime has no Intel Mac binding)')
        else await step('embedder binding loads', () => {
            if (!existsSync(ort)) throw new Error(`no ort resource at ${ort}`)
            if (!existsSync(binding)) throw new Error(`${binding} is missing`)
            // BUN_BE_BUN makes the compiled sidecar act as bun, so its own signature and runtime are tested.
            const r = run(
                parts.sidecar,
                ['-e', 'const m={exports:{}};process.dlopen(m,process.env.BINDING);console.log("loaded")'],
                60_000,
                { ...process.env, BUN_BE_BUN: '1', BINDING: binding },
            )
            if (r.status !== 0 || !r.out.includes('loaded')) throw new Error(r.out.trim().slice(-400) || `status ${r.status}`)
        })

        await step('bismuth --help', () => {
            const cli = join(parts.resources, 'bismuth-tools', 'bin', exe('bismuth'))
            const r = run(cli, ['--help'], 60_000, { ...process.env, ...sb.env }, sb.dir)
            if (r.status !== 0 || !r.out.trim()) throw new Error(`status ${r.status}: ${r.out.trim().slice(-300)}`)
        })

        await step('bismuth-mcp answers', async () => {
            const child = spawn(join(parts.resources, 'bismuth-tools', 'bin', exe('bismuth-mcp')), [], {
                env: { ...process.env, ...sb.env },
                cwd: sb.dir,
                windowsHide: true,
                stdio: ['pipe', 'pipe', 'pipe'],
            })
            let out = ''
            child.stdout.on('data', (d: Buffer) => (out += d.toString()))
            child.stdin.on('error', () => {})
            const hello = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } }
            child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: hello }) + '\n')
            try {
                await waitFor(
                    () => {
                        if (out.includes('"serverInfo"')) return true
                        throw new Error(`saw ${JSON.stringify(out.slice(0, 200))}`)
                    },
                    60_000,
                    'an initialize reply',
                )
            } finally {
                child.kill()
            }
        })

        if (noApp || !parts.appCommand) console.log('SKIP app stays up (no window part here)')
        else {
            const a = parts.appCommand
            // With a saved vault the app skips its intro and starts its own backend. That backend
            // installs tools and may register a service, so this runs on CI machines only; a local
            // run opens the intro and checks the window alone.
            const ci = process.env.GITHUB_ACTIONS === 'true'
            const runDir = join(sb.dir, 'app-run')
            if (ci) {
                if (WIN) mkdirSync(join(sb.home, 'AppData', 'Local'), { recursive: true })
                for (const configDir of appConfigDirs(sb.home)) {
                    mkdirSync(configDir, { recursive: true })
                    writeFileSync(join(configDir, 'config.json'), JSON.stringify({ vault: sb.vault, memory: sb.memory }))
                    writeFileSync(join(configDir, 'intro-seen'), '1')
                    cleanups.push(() => rmSync(configDir, { recursive: true, force: true }))
                }
            }
            let exited = ''
            let said = ''
            await step('app stays up 15s', async () => {
                appProc = spawn(a.cmd, a.args, {
                    env: { ...process.env, ...sb.env, BISMUTH_RUN_DIR: runDir, XDG_CONFIG_HOME: join(sb.home, '.config'), ...(a.env ?? {}) },
                    detached: !WIN,
                    windowsHide: true,
                    stdio: ['ignore', 'pipe', 'pipe'],
                })
                for (const out of [appProc.stdout, appProc.stderr])
                    out?.on('data', (d: Buffer) => (said = (said + d.toString()).slice(-4000)))
                appProc.on('exit', (code, sig) => (exited = `exit ${code ?? sig}`))
                await sleep(15_000)
                if (exited) throw new Error(`the app ended early (${exited})`)
            })
            if (!ci) console.log('SKIP app starts its backend (CI only)')
            else
                await step('app starts its backend', async () => {
                    let seen = 'no run record'
                    await waitFor(
                        async () => {
                            const f = existsSync(runDir) ? readdirSync(runDir).find(n => n.endsWith('.json')) : undefined
                            if (!f) throw new Error(exited || 'no run record')
                            const rec = JSON.parse(readFileSync(join(runDir, f), 'utf8')) as { port: number; token: string }
                            const r = await fetch(`http://127.0.0.1:${rec.port}/tree`, {
                                headers: { 'x-bismuth-token': rec.token },
                                signal: AbortSignal.timeout(10_000),
                            })
                            const tree = (await r.json()) as { path: string }[]
                            seen = `port ${rec.port}, ${tree.length} entries`
                            return tree.some(e => e.path === 'a.md')
                        },
                        60_000,
                        "the app's own backend to list the vault",
                    ).catch(e => {
                        // the folder Windows answers with when asked the way the app asks
                        const roaming = WIN
                            ? `\nroaming folder: ${run('powershell', ['-NoProfile', '-Command', "[Environment]::GetFolderPath('ApplicationData')"], 30_000, { ...process.env, ...sb.env }).out.trim()}`
                            : ''
                        const procs = WIN ? run('tasklist', [], 20_000) : run('ps', ['-Ao', 'pid,ppid,etime,command'], 20_000)
                        const ours = procs.out.split('\n').filter(l => /bismuth/i.test(l)).join('\n')
                        // what a Mac app that never got as far as its backend is waiting on
                        const pid = appProc?.pid
                        const stack = MAC && pid ? `\nmain thread:\n${run('sample', [String(pid), '1'], 30_000).out.split('\n').slice(0, 70).join('\n')}` : ''
                        throw new Error(`${(e as Error).message}\nthe app said:\n${said}\nrunning:\n${ours}${roaming}${stack}`)
                    })
                    return seen
                })
        }
    } finally {
        killTree(appProc)
        killTree(core)
        for (const c of cleanups.reverse()) {
            try {
                c()
            } catch {
                /* best effort */
            }
        }
    }
    const failed = checks.filter(c => !c.ok)
    console.log(failed.length ? `smoke FAILED: ${failed.map(c => c.name).join(', ')}` : `smoke passed (${checks.length} checks)`)
    return failed.length ? 1 : 0
}

if (import.meta.main) smoke(process.argv.slice(2)).then(c => process.exit(c))
