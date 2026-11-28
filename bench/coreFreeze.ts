// bench/coreFreeze.ts — does core's JS thread stall while a window is attached, and does core answer
// SIGTERM afterwards?
//
//   bun bench/coreFreeze.ts --vault <dir> --core-port <n> --vite-port <n> [--secs <n>]
//       [--home <dir>] [--core-bin <path>] [--daemon-bundle <dir>] [--tabs <file>] [--detach] [--hidden] [--inspect-port <n>] [--sample-dir <dir>]
//
// Boots core (`core/src/server.ts`) and Vite on the given ports against <dir>, sharing one minted owner
// token the way app/scripts/dev.ts does, attaches a headless Chrome window (chromeSession.ts) to the app,
// and probes core's event loop: one owner-token request at a time, every 250 ms, from the moment core
// spawns. A probe's latency is the time core's JS thread could not answer. After --secs seconds with
// the window attached (default 60; --detach closes the tab first), it sends core SIGTERM and times the
// exit, SIGKILLing it after 30 s.
//
// stdout is one JSON line:
//   { "maxStallMs": number, "stalls": [{ "atMs": number, "ms": number }], "sigtermExitMs": number | null, "killed": boolean }
// `stalls` lists probes that took 1000 ms or more, `atMs` measured from core's spawn; a boot that kept core
// from answering for 1000 ms or more is the stall at atMs 0. Exit 0 always: the
// numbers are the result. stderr carries the diagnosis: core requests from the window that were in
// flight during a stall, the slowest core requests overall, and, with --inspect-port, the JS stack
// core's inspector reports when paused mid-stall. --sample-dir also saves `sample <pid> 3` per stall.
//
// --home is core's BISMUTH_HOME (and gcal dir). Default: a fresh temp dir, so a run never registers
// the vault with the user's daemon, writes a run record into ~/.bismuth or syncs Google Calendar.
// --tabs seeds a saved tab layout (localStorage `bismuth-tabs-v1` JSON) so the window restores those panes.
// --hidden makes the page report `document.visibilityState === 'hidden'`, as a hidden app window does.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { launchChrome } from './chromeSession'

const argv = Bun.argv.slice(2)
const flag = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`)
    return i >= 0 ? argv[i + 1] : undefined
}
const has = (name: string) => argv.includes(`--${name}`)

const vault = flag('vault')
const corePort = Number(flag('core-port'))
const vitePort = Number(flag('vite-port'))
if (!vault || !corePort || !vitePort) {
    console.error(
        'usage: bun bench/coreFreeze.ts --vault <dir> --core-port <n> --vite-port <n> [--secs <n>] [--home <dir>] [--core-bin <path>] [--daemon-bundle <dir>] [--tabs <file>] [--detach] [--hidden] [--inspect-port <n>] [--sample-dir <dir>]',
    )
    process.exit(0)
}
const secs = Number(flag('secs') ?? 60)
const inspectPort = flag('inspect-port') ? Number(flag('inspect-port')) : null
const sampleDir = flag('sample-dir') ? resolve(flag('sample-dir')!) : null
const ownHome = flag('home') === undefined
const home = resolve(flag('home') ?? mkdtempSync(join(tmpdir(), 'bismuth-corefreeze-home-')))
if (resolve(home) === resolve(homedir(), '.bismuth')) {
    console.error('[coreFreeze] --home must not be the real ~/.bismuth')
    process.exit(0)
}
const repo = resolve(import.meta.dir, '..')
const vaultDir = resolve(vault)

const PROBE_EVERY_MS = 250
const STALL_MS = 1000
const DIAG_MS = 2000
const SIGTERM_GRACE_MS = 30_000
const BOOT_LIMIT_MS = 180_000

const log = (...a: unknown[]) => console.error('[coreFreeze]', ...a)
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

const token = [...crypto.getRandomValues(new Uint8Array(32))]
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')

// ── children: each in its own process group, all killed by a reaper if this process dies ──
const children: ChildProcess[] = []
const killAll = () => {
    for (const c of children)
        try {
            if (c.pid) process.kill(-c.pid, 'SIGKILL')
        } catch {}
}
process.on('exit', () => {
    killAll()
    // the default --home is this run's throwaway; a --home the caller named is theirs to keep
    if (ownHome) rmSync(home, { recursive: true, force: true })
})
const env: Record<string, string | undefined> = { ...process.env, BROWSER: 'none' }
// machine-wide knobs never leak in from the caller's shell: bundle/sidecar flags are applied only from this harness's own flags
for (const k of [
    'BISMUTH_DAEMON_BIN',
    'BISMUTH_DAEMON_DIR',
    'BISMUTH_DAEMON_BUNDLE',
    'BISMUTH_INSTALL_SRC',
    'BISMUTH_RELAY_BUNDLE',
    'BISMUTH_RUN_DIR',
    'BISMUTH_TOOLS_DIR',
    'BISMUTH_CHAT_DIR',
    'BISMUTH_API',
    'BISMUTH_MEMORY_DIR',
    'BISMUTH_APP_PATH',
    'BISMUTH_CORE_SIDECAR',
])
    delete env[k]

const t0 = Date.now()
// --core-bin <path>: run a compiled core (an installed app's Contents/MacOS/bismuth-core) instead of
// core/src/server.ts, with the env the app's launcher gives it: BISMUTH_CORE_SIDECAR=1 and, inside an
// .app, BISMUTH_APP_PATH. Never BISMUTH_INSTALL_SRC / BISMUTH_DAEMON_BUNDLE / BISMUTH_RELAY_BUNDLE:
// those install the CLI, the daemon service and the Claude Code plugin machine-wide.
// --daemon-bundle <dir>: BISMUTH_DAEMON_BUNDLE for core, so boot runs installDaemonFromBundle. Point it
// only at a stand-in bundle (<dir>/bin/bismuth-daemon a stub) with a throwaway --home: core runs
// `<home>/bin/bismuth-daemon --ensure-installed`, which against a real install reloads the daemon.
const coreBin = flag('core-bin') ? resolve(flag('core-bin')!) : null
const appPath = coreBin?.match(/^(.*\.app)\/Contents\/MacOS\//)?.[1]
const core = spawn(
    coreBin ?? 'bun',
    [
        ...(inspectPort && !coreBin ? [`--inspect=127.0.0.1:${inspectPort}/corefreeze`] : []),
        ...(coreBin ? [] : ['core/src/server.ts']),
        '--vault',
        vaultDir,
        '--memory',
        join(vaultDir, '.daemon', 'memory'),
        '--port',
        String(corePort),
    ],
    {
        cwd: repo,
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
            ...env,
            BISMUTH_VAULT: vaultDir,
            BISMUTH_OWNER_TOKEN: token,
            BISMUTH_HOME: home,
            BISMUTH_GCAL_DIR: join(home, 'gcal'),
            ...(coreBin ? { BISMUTH_CORE_SIDECAR: '1' } : {}),
            ...(appPath ? { BISMUTH_APP_PATH: appPath } : {}),
            ...(flag('daemon-bundle') ? { BISMUTH_DAEMON_BUNDLE: resolve(flag('daemon-bundle')!) } : {}),
        },
    },
)
children.push(core)
let coreExited: number | null = null
core.on('exit', (code, sig) => {
    coreExited = Date.now()
    log(`core exited at ${coreExited - t0}ms (code ${code}, signal ${sig})`)
})
const coreLog: string[] = []
for (const s of [core.stdout, core.stderr])
    s?.on('data', d => {
        for (const line of String(d).split('\n')) if (line) coreLog.push(`${Date.now() - t0}ms ${line}`)
    })

const vite = spawn(
    join(repo, 'app', 'node_modules', '.bin', 'vite'),
    ['--port', String(vitePort), '--strictPort', '--host', '127.0.0.1'],
    {
        cwd: join(repo, 'app'),
        detached: true,
        stdio: 'ignore',
        env: {
            ...env,
            VITE_OWNER_TOKEN: token,
            VITE_API_BASE: `http://localhost:${corePort}`,
        },
    },
)
children.push(vite)

if (coreBin) log(`core binary ${coreBin}${appPath ? `, BISMUTH_APP_PATH=${appPath}` : ''}`)
const reaper = spawn(
    '/bin/sh',
    [
        '-c',
        `while kill -0 ${process.pid} 2>/dev/null; do sleep 1; done; kill -9 -${core.pid} -${vite.pid} 2>/dev/null`,
    ],
    { stdio: 'ignore', detached: true },
)
reaper.unref()

// ── the event-loop probe ──
type Probe = { atMs: number; ms: number }
const probes: Probe[] = []
let probing = true
let inFlightSince: number | null = null
let diagnosedAt = -1
let ready = false
let readyAt = 0

async function probeLoop() {
    while (probing && coreExited === null) {
        const start = Date.now()
        inFlightSince = start
        try {
            const res = await fetch(`http://127.0.0.1:${corePort}/__corefreeze-probe`, {
                headers: { 'x-bismuth-token': token },
                signal: AbortSignal.timeout(SIGTERM_GRACE_MS * 4),
            })
            await res.arrayBuffer()
            if (!ready) {
                ready = true
                readyAt = Date.now()
                log(`core answering at ${readyAt - t0}ms`)
            } else probes.push({ atMs: start - t0, ms: Date.now() - start })
        } catch {
            // not listening yet (boot) or exiting: try again; a probe that hung while ready still counts its elapsed time
            if (ready && Date.now() - start >= STALL_MS) probes.push({ atMs: start - t0, ms: Date.now() - start })
        }
        inFlightSince = null
        await sleep(Math.max(0, PROBE_EVERY_MS - (Date.now() - start)))
    }
}

// ── stall diagnosis: in-flight window requests, sample, inspector pause ──
type Req = { url: string; start: number; end?: number; type?: string }
const reqs = new Map<string, Req>()

let inspector: WebSocket | null = null
const scripts = new Map<string, string>()
let inspectorId = 0
const inspectorWaiters = new Map<number, (m: any) => void>()
let onPaused: ((frames: any[]) => void) | null = null

async function connectInspector() {
    if (!inspectPort) return
    const ws = new WebSocket(`ws://127.0.0.1:${inspectPort}/corefreeze`)
    await new Promise<void>((ok, fail) => {
        ws.onopen = () => ok()
        ws.onerror = () => fail(new Error('inspector connect failed'))
    })
    ws.onmessage = ev => {
        const m = JSON.parse(String(ev.data))
        if (m.id !== undefined) inspectorWaiters.get(m.id)?.(m)
        else if (m.method === 'Debugger.scriptParsed') scripts.set(m.params.scriptId, m.params.url)
        else if (m.method === 'Debugger.paused') onPaused?.(m.params.callFrames ?? [])
    }
    inspector = ws
    const replies: string[] = []
    for (const method of ['Inspector.enable', 'Runtime.enable', 'Debugger.enable', 'Inspector.initialized']) {
        const r = await inspectorCall(method, {}, 5000)
        replies.push(`${method}=${r.timeout ? 'timeout' : r.error ? 'error' : 'ok'}`)
    }
    log(`inspector attached (${replies.join(' ')}), ${scripts.size} scripts`)
}
function inspectorCall(method: string, params: Record<string, unknown> = {}, timeoutMs = 120_000) {
    const id = ++inspectorId
    inspector?.send(JSON.stringify({ id, method, params }))
    return new Promise<any>(r => {
        inspectorWaiters.set(id, r)
        setTimeout(() => r({ timeout: true }), timeoutMs)
    })
}

async function pauseForStack(label: string, waitMs = 120_000) {
    if (!inspector) return
    const t = Date.now()
    const frames = await new Promise<any[]>(r => {
        onPaused = r
        void inspectorCall('Debugger.pause', {}, waitMs)
        setTimeout(() => r([]), waitMs)
    })
    onPaused = null
    const stack = frames.map(
        f =>
            `${f.functionName || '(anonymous)'} ${scripts.get(f.location.scriptId) ?? f.location.scriptId}:${f.location.lineNumber + 1}:${f.location.columnNumber + 1}`,
    )
    log(`${label}: paused after ${Date.now() - t}ms, JS stack:\n    ${stack.join('\n    ') || '(none)'}`)
    await inspectorCall('Debugger.resume', {}, waitMs)
}

function inFlightWindowRequests(now: number) {
    return [...reqs.values()]
        .filter(r => r.end === undefined && r.type !== 'EventSource' && !/\/events\b/.test(r.url))
        .map(r => `${now - r.start}ms ${r.url.replace(`http://localhost:${corePort}`, '')}`)
}

async function diagnose() {
    while (probing && coreExited === null) {
        await sleep(200)
        const now = Date.now()
        if (!ready) {
            if (now - t0 < DIAG_MS || diagnosedAt === 0) continue
            diagnosedAt = 0
            log(`boot stall: core not answering ${now - t0}ms after spawn`)
            if (sampleDir) {
                mkdirSync(sampleDir, { recursive: true })
                spawn('sample', [String(core.pid), '3', '-file', join(sampleDir, 'sample-boot.txt')], { stdio: 'ignore' })
            }
            await pauseForStack('boot stall')
            continue
        }
        if (inFlightSince === null || now - inFlightSince < DIAG_MS) continue
        if (diagnosedAt === inFlightSince) continue
        diagnosedAt = inFlightSince
        const label = `stall at ${inFlightSince - t0}ms (probe out ${now - inFlightSince}ms)`
        log(`${label}: window requests in flight:\n    ${inFlightWindowRequests(now).join('\n    ') || '(none)'}`)
        if (sampleDir) {
            mkdirSync(sampleDir, { recursive: true })
            const file = join(sampleDir, `sample-${inFlightSince - t0}.txt`)
            spawn('sample', [String(core.pid), '3', '-file', file], { stdio: 'ignore' })
            log(`${label}: sampling into ${file}`)
        }
        await pauseForStack(label)
    }
}

// ── run ──
void probeLoop()
if (inspectPort)
    void (async () => {
        for (let i = 0; i < 100 && !inspector; i++) {
            await connectInspector().catch(() => {})
            if (!inspector) await sleep(100)
        }
    })()
void diagnose()
const bootDeadline = Date.now() + BOOT_LIMIT_MS
while (!ready && Date.now() < bootDeadline && coreExited === null) await sleep(100)
if (!ready) {
    // nothing to attach a window to: report the boot as the stall and stop
    log(`core never answered (exited: ${coreExited !== null})\n${coreLog.slice(-20).join('\n')}`)
    probing = false
    const bootMs = Date.now() - t0
    console.log(JSON.stringify({ maxStallMs: bootMs, stalls: [{ atMs: 0, ms: bootMs }], sigtermExitMs: null, killed: coreExited === null }))
    process.exit(0)
}

let viteUp = false
while (!viteUp && Date.now() < bootDeadline) {
    try {
        viteUp = (await fetch(`http://127.0.0.1:${vitePort}/`)).ok
    } catch {
        await sleep(200)
    }
}
log(`vite ${viteUp ? 'up' : 'never answered'} at ${Date.now() - t0}ms`)

const chrome = await launchChrome({ label: 'corefreeze', width: 1440, height: 900 })
const page = chrome.page
chrome.ws.addEventListener('message', ev => {
    const m = JSON.parse(String(ev.data))
    const p = m.params
    if (m.method === 'Network.requestWillBeSent' && p.request.url.includes(`:${corePort}/`))
        reqs.set(p.requestId, { url: p.request.url, start: Date.now(), type: p.type })
    else if (m.method === 'Network.loadingFinished' || m.method === 'Network.loadingFailed') {
        const r = reqs.get(p.requestId)
        if (r) r.end = Date.now()
    }
})
await page('Network.enable')
if (has('hidden'))
    await page('Runtime.evaluate', {
        expression: `Object.defineProperty(document, 'visibilityState', { get: () => 'hidden' }); Object.defineProperty(document, 'hidden', { get: () => true })`,
    })
        .then(() =>
            page('Page.addScriptToEvaluateOnNewDocument', {
                source: `Object.defineProperty(document, 'visibilityState', { get: () => 'hidden' }); Object.defineProperty(document, 'hidden', { get: () => true })`,
            }),
        )
        .catch(e => log(`--hidden: ${e}`))
const windowAt = Date.now()
await page('Page.navigate', { url: `http://127.0.0.1:${vitePort}/` })
log(`window attached at ${windowAt - t0}ms`)
// --tabs <file>: a saved tab layout (the JSON the app keeps under localStorage `bismuth-tabs-v1`). A cold
// launch restores only pinned tabs, so the layout is written and the page RELOADED, which restores all.
const tabsFile = flag('tabs')
if (tabsFile) {
    await sleep(3000)
    const layout = await Bun.file(resolve(tabsFile)).text()
    await page('Runtime.evaluate', {
        expression: `localStorage.setItem('bismuth-tabs-v1', ${JSON.stringify(layout)})`,
    })
    await page('Page.reload')
    log(`tab layout seeded + reloaded at ${Date.now() - t0}ms`)
}

while (Date.now() - windowAt < secs * 1000 && coreExited === null) await sleep(250)

const state = await page('Runtime.evaluate', {
    expression: `JSON.stringify({ tabsKey: (localStorage.getItem('bismuth-tabs-v1') || '').length, text: document.body.innerText.replace(/\\s+/g, ' ').slice(0, 300) })`,
    returnByValue: true,
}).catch(() => null)
const paths = new Map<string, number>()
for (const r of reqs.values()) {
    const p = new URL(r.url).pathname
    paths.set(p, (paths.get(p) ?? 0) + 1)
}
log(`window: ${reqs.size} core requests over ${paths.size} routes (${[...paths].map(([p, n]) => `${p}×${n}`).join(' ')}); page ${state?.result?.value ?? '?'}`)
if (has('detach')) {
    chrome.close()
    log(`window detached at ${Date.now() - t0}ms`)
    await sleep(2000)
}

// ── SIGTERM ──
const goneBeforeTerm = coreExited !== null
const termAt = Date.now()
if (goneBeforeTerm) log('core exited before SIGTERM')
else {
    try {
        process.kill(core.pid!, 'SIGTERM')
    } catch {}
}
let killed = false
while (coreExited === null && Date.now() - termAt < SIGTERM_GRACE_MS) await sleep(50)
const sigtermExitMs = !goneBeforeTerm && coreExited !== null ? coreExited - termAt : null
if (coreExited === null) {
    killed = true
    log(`core ignored SIGTERM for ${SIGTERM_GRACE_MS}ms: SIGKILL`)
    if (inspector) await pauseForStack('after SIGTERM', 5000).catch(() => {})
    killAll()
}
probing = false
chrome.close()
killAll()
try {
    spawnSync('kill', ['-9', String(reaper.pid)])
} catch {}

const slow = [...reqs.values()]
    .filter(r => r.end !== undefined && r.type !== 'EventSource')
    .map(r => ({ ms: r.end! - r.start, at: r.start - t0, url: r.url.replace(`http://localhost:${corePort}`, '') }))
    .sort((a, b) => b.ms - a.ms)
    .slice(0, 12)
log(`slowest window requests:\n    ${slow.map(r => `${r.ms}ms @${r.at}ms ${r.url}`).join('\n    ')}`)
log(`core log tail:\n    ${coreLog.slice(-15).join('\n    ')}`)

// A boot that keeps core from answering for STALL_MS or more is a stall too: atMs 0, ms = time to its first answer.
const bootMs = ready ? readyAt - t0 : Date.now() - t0
if (bootMs >= STALL_MS) probes.unshift({ atMs: 0, ms: bootMs })
const stalls = probes.filter(p => p.ms >= STALL_MS)
const maxStallMs = probes.reduce((m, p) => Math.max(m, p.ms), 0)
console.log(JSON.stringify({ maxStallMs, stalls, sigtermExitMs, killed }))
process.exit(0)
