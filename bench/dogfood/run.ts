// bench/dogfood/run.ts — once a day, a Claude does real work in Bismuth and writes down what got
// in its way.
//
//   bun bench/dogfood/run.ts                 # one run now (what launchd calls)
//   bun bench/dogfood/run.ts --dry           # seed, start the app, print the brief, run no agent
//   bun bench/dogfood/run.ts --install [--hour 13]   # turn the daily run on (a launchd agent)
//   bun bench/dogfood/run.ts --uninstall     # turn it off
//
// Flags: --model (sonnet), --max-turns (80), --errands (3 a day), --minutes (wall-clock cap, 45),
// --day YYYY-MM-DD (which errands), --keep (leave the app up after the run, to look at it).
//
// WHAT IT DOES. It keeps a made-up vault (vault.ts) under DOGFOOD_HOME (~/.bismuth/dogfood), starts
// this checkout's core and Vite on free ports with one owner token, opens the app in a headless
// Chrome held by the driver (driver.ts), and runs headless Claude Code in a fresh run folder with
// the day's errands (errands.ts). The agent works the app only through `./drive` and `./bismuth`.
// Its structured answer is appended to `finds.md` (ledger.ts), deduped against earlier finds; the
// Roadmap's daily review turns open lines into Roadmap items.
//
// WHAT IT COSTS. The agent runs on Sonnet with none of the user's rules, memories, hooks, skills or
// MCP servers loaded (CLAUDE_CODE_DISABLE_CLAUDE_MDS, --setting-sources project, an empty
// --mcp-config), three built-in tools, and a hard --max-turns. Each run writes usage.json beside its
// transcript, so the cost is read, never guessed.

import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, chmodSync, openSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { launchChrome } from '../chromeSession'
import { arg, has } from '../args'
import { seedFiles } from './vault'
import { brief, errandsFor, RESULT_SCHEMA, type RunResult } from './errands'
import { appendFindings, knownProblems } from './ledger'
import { startDriver } from './driver'

const REPO = resolve(import.meta.dir, '../..')
const HOME = process.env.DOGFOOD_HOME ?? join(homedir(), '.bismuth', 'dogfood')
const VAULT = join(HOME, 'vault')
const LEDGER = join(HOME, 'finds.md')
const CLAUDE = process.env.CLAUDE_BIN ?? join(homedir(), '.local', 'bin', 'claude')
const LABEL = 'com.bismuth.dogfood'
const PLIST = join(homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`)

const log = (s: string) => console.log(`[dogfood] ${s}`)

// Nothing a run starts may reach the person's own app or ~/.bismuth: a run started from a Bismuth
// terminal inherits the address of the real core, and core registers every vault it opens.
const ISOLATED_HOME = join(HOME, 'home')
const cleanEnv = (): Record<string, string> => {
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env))
        if (v !== undefined && !k.startsWith('BISMUTH_') && k !== 'CLAUDE_RELAY_URL' && k !== 'CLAUDE_ENV_FILE') env[k] = v
    return { ...env, BISMUTH_HOME: ISOLATED_HOME }
}

if (has('install') || has('uninstall')) {
    if (has('install')) {
        const common = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: REPO, encoding: 'utf8' }).stdout.trim()
        if (common && resolve(common, '..') !== REPO) {
            log(`install from the main checkout (${resolve(common, '..')}): a worktree's path is gone once it is removed`)
            process.exit(1)
        }
    }
    spawnSync('launchctl', ['bootout', `gui/${process.getuid!()}/${LABEL}`], { stdio: 'ignore' })
    if (has('uninstall')) {
        rmSync(PLIST, { force: true })
        log('off: the daily run is uninstalled')
        process.exit(0)
    }
    const hour = Number(arg('hour', '13'))
    const bun = process.execPath
    mkdirSync(HOME, { recursive: true })
    mkdirSync(join(homedir(), 'Library', 'LaunchAgents'), { recursive: true })
    writeFileSync(
        PLIST,
        `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key><string>${LABEL}</string>
    <key>ProgramArguments</key>
    <array><string>${bun}</string><string>${join(REPO, 'bench/dogfood/run.ts')}</string></array>
    <key>WorkingDirectory</key><string>${REPO}</string>
    <key>StartCalendarInterval</key>
    <dict><key>Hour</key><integer>${hour}</integer><key>Minute</key><integer>0</integer></dict>
    <key>EnvironmentVariables</key>
    <dict>
        <key>PATH</key><string>${join(homedir(), '.local/bin')}:${join(homedir(), '.bun/bin')}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
        <key>BROWSER</key><string>none</string>
    </dict>
    <key>StandardOutPath</key><string>${join(HOME, 'launchd.log')}</string>
    <key>StandardErrorPath</key><string>${join(HOME, 'launchd.log')}</string>
</dict>
</plist>
`,
    )
    const r = spawnSync('launchctl', ['bootstrap', `gui/${process.getuid!()}`, PLIST], { stdio: 'inherit' })
    log(r.status === 0 ? `on: runs daily at ${hour}:00 (${PLIST})` : 'launchctl refused the agent')
    process.exit(r.status ?? 1)
}

const DRY = has('dry')
const KEEP = has('keep')
const MODEL = arg('model', 'sonnet')
const MAX_TURNS = Number(arg('max-turns', '80'))
const MINUTES = Number(arg('minutes', '45'))
const today = new Date()
const DAY = arg('day', `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`)

// One run at a time: a second start (a manual run while launchd fires) leaves at once.
mkdirSync(HOME, { recursive: true })
const lock = join(HOME, '.lock')
try {
    mkdirSync(lock)
} catch {
    // A lock without its pid yet is a run that started a moment ago: give it time to write one.
    let pid = 0
    for (let i = 0; i < 20 && !pid; i++) {
        try {
            pid = Number(readFileSync(join(lock, 'pid'), 'utf8').trim() || 0)
        } catch {}
        if (!pid) Bun.sleepSync(100)
    }
    let alive = false
    try {
        alive = pid > 0 && process.kill(pid, 0)
    } catch {}
    if (alive) {
        log(`a run is already going (pid ${pid})`)
        process.exit(0)
    }
}
writeFileSync(join(lock, 'pid'), String(process.pid))

const children: ChildProcess[] = []
const cleanups: (() => void)[] = []
let cleaned = false
const cleanup = () => {
    if (cleaned) return
    cleaned = true
    for (const c of cleanups.splice(0).reverse()) {
        try {
            c()
        } catch {}
    }
    // Each child leads its own process group (detached), so Vite's esbuild goes with it.
    for (const c of children)
        if (c.pid && c.exitCode === null) {
            try {
                process.kill(-c.pid, 'SIGTERM')
            } catch {}
        }
    rmSync(lock, { recursive: true, force: true })
}
process.on('exit', cleanup)
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => process.exit(130))

const freePort = () =>
    new Promise<number>((res, rej) => {
        const s = createServer()
        s.once('error', rej)
        s.listen(0, '127.0.0.1', () => {
            const port = (s.address() as { port: number }).port
            s.close(() => res(port))
        })
    })

const start = (name: string, cmd: string, args: string[], cwd: string, env: Record<string, string>, out: string) => {
    const fd = openSync(out, 'a')
    const c = spawn(cmd, args, { cwd, env: { ...cleanEnv(), ...env }, stdio: ['ignore', fd, fd], detached: true })
    children.push(c)
    c.on('exit', code => {
        if (!cleaned) log(`${name} exited (${code})`)
    })
    return c
}

const waitFor = async (url: string, what: string, seconds = 120) => {
    for (let i = 0; i < seconds * 4; i++) {
        try {
            await fetch(url)
            return
        } catch {}
        await Bun.sleep(250)
    }
    throw new Error(`${what} did not come up at ${url}`)
}

// --- the vault: seeded once, then the agent's to keep -------------------------------------------
const memory = join(VAULT, '.daemon', 'memory')
if (!existsSync(VAULT)) {
    for (const [rel, text] of Object.entries(seedFiles(DAY))) {
        const abs = join(VAULT, rel)
        mkdirSync(resolve(abs, '..'), { recursive: true })
        writeFileSync(abs, text)
    }
    log(`seeded the made-up vault at ${VAULT}`)
}
mkdirSync(memory, { recursive: true })
mkdirSync(ISOLATED_HOME, { recursive: true })

const stamp = `${DAY}-${String(today.getHours()).padStart(2, '0')}${String(today.getMinutes()).padStart(2, '0')}${String(today.getSeconds()).padStart(2, '0')}`
const runDir = join(HOME, 'runs', stamp)
mkdirSync(runDir, { recursive: true })

try {
    // --- the app: this checkout's core + Vite, one owner token ----------------------------------
    const token = [...crypto.getRandomValues(new Uint8Array(32))].map(b => b.toString(16).padStart(2, '0')).join('')
    const corePort = await freePort()
    const appPort = await freePort()
    const api = `http://localhost:${corePort}`
    const appUrl = `http://localhost:${appPort}`
    start('core', process.execPath, ['run', 'core/src/server.ts', '--port', String(corePort), '--vault', VAULT, '--memory', memory], REPO,
        { BISMUTH_OWNER_TOKEN: token, BISMUTH_VAULT: VAULT, BISMUTH_MEMORY: memory }, join(runDir, 'core.log'))
    // Its own dep cache: one shared with the person's dev:browser re-optimizes under their open tab.
    const viteConfig = join(runDir, 'vite.config.ts')
    writeFileSync(viteConfig, `import config from '${join(REPO, 'app/vite.config.ts')}'\nexport default async (env: any) => ({ ...(await (typeof config === 'function' ? config(env) : config)), cacheDir: '${join(HOME, 'vite-cache')}' })\n`)
    start('vite', process.execPath, ['x', 'vite', '--config', viteConfig, '--port', String(appPort), '--strictPort'], join(REPO, 'app'),
        { VITE_OWNER_TOKEN: token, VITE_API_BASE: api, BROWSER: 'none' }, join(runDir, 'vite.log'))
    await waitFor(api, 'core')
    await waitFor(appUrl, 'the app')
    log(`app at ${appUrl} (core ${api}), run folder ${runDir}`)

    // --- the browser and its driver --------------------------------------------------------------
    const chrome = await launchChrome({ label: 'dogfood', width: 1440, height: 900 })
    cleanups.push(chrome.close)
    await chrome.page('Page.navigate', { url: appUrl })
    for (let i = 0; i < 120; i++) {
        const ready = (await chrome.page('Runtime.evaluate', {
            expression: `document.readyState === 'complete' && document.body.innerText.trim().length > 0`,
            returnByValue: true,
        })).result?.value
        if (ready) break
        await Bun.sleep(500)
    }
    await Bun.sleep(1500)
    const driver = await startDriver({ page: chrome.page, ws: chrome.ws, shotsDir: join(runDir, 'shots') })
    cleanups.push(driver.close)

    // --- the agent's folder: two wrappers, an empty MCP config, the brief -----------------------
    const drive = join(runDir, 'drive')
    writeFileSync(drive, `#!/bin/sh\nexec "${process.execPath}" "${join(REPO, 'bench/dogfood/drive.ts')}" --url http://127.0.0.1:${driver.port} "$@"\n`)
    const cli = join(runDir, 'bismuth')
    writeFileSync(cli, `#!/bin/sh\nBISMUTH_VAULT="${VAULT}" BISMUTH_HOME="${ISOLATED_HOME}" BISMUTH_API="${api}" exec "${process.execPath}" "${join(REPO, 'cli/src/index.ts')}" "$@"\n`)
    chmodSync(drive, 0o755)
    chmodSync(cli, 0o755)
    writeFileSync(join(runDir, 'mcp.json'), '{"mcpServers":{}}\n')
    const ledger = existsSync(LEDGER) ? readFileSync(LEDGER, 'utf8') : ''
    const prompt = brief({ day: DAY, errands: errandsFor(DAY, Number(arg('errands', '3'))), appUrl, vault: VAULT, known: knownProblems(ledger), maxTurns: MAX_TURNS })
    writeFileSync(join(runDir, 'brief.md'), prompt)

    if (DRY) {
        console.log(prompt)
        log(`dry run: no agent. Try the driver with ${drive} look`)
        if (KEEP) {
            log('--keep: the app stays up until you press Ctrl-C')
            await new Promise(() => {})
        }
        process.exit(0)
    }

    // --- the agent ------------------------------------------------------------------------------
    log(`agent: ${MODEL}, up to ${MAX_TURNS} turns, ${MINUTES} minutes`)
    const transcript = join(runDir, 'transcript.jsonl')
    const agent = spawn(
        CLAUDE,
        [
            '-p', '--model', MODEL, '--output-format', 'stream-json', '--verbose',
            '--json-schema', JSON.stringify(RESULT_SCHEMA),
            '--max-turns', String(MAX_TURNS + 10), '--no-session-persistence',
            '--setting-sources', 'project', '--strict-mcp-config', '--mcp-config', join(runDir, 'mcp.json'),
            '--disable-slash-commands', '--tools', 'Bash,Read',
            '--allowedTools', 'Bash(./drive:*),Bash(./bismuth:*),Read',
        ],
        { cwd: runDir, env: { ...cleanEnv(), CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1', BROWSER: 'none' }, stdio: ['pipe', openSync(transcript, 'w'), openSync(join(runDir, 'agent.err'), 'w')], detached: true },
    )
    children.push(agent)
    agent.stdin!.end(prompt)
    const timer = setTimeout(() => {
        log(`the agent hit the ${MINUTES}-minute cap; stopping it`)
        try {
            process.kill(-agent.pid!, 'SIGTERM')
        } catch {}
    }, MINUTES * 60_000)
    await new Promise(r => agent.on('exit', r))
    clearTimeout(timer)

    // --- what it found and what it cost ---------------------------------------------------------
    const lines = readFileSync(transcript, 'utf8').split('\n').filter(Boolean)
    const final = lines.map(l => { try { return JSON.parse(l) } catch { return null } }).filter(m => m?.type === 'result').pop()
    if (!final) throw new Error(`the agent left no result; see ${transcript} and ${join(runDir, 'agent.err')}`)
    const result: RunResult | undefined = final.structured_output
    writeFileSync(join(runDir, 'usage.json'), JSON.stringify({
        model: MODEL, turns: final.num_turns, minutes: Math.round(final.duration_ms / 6000) / 10,
        stop: final.subtype, usage: final.usage, modelUsage: final.modelUsage, total_cost_usd: final.total_cost_usd,
    }, null, 2) + '\n')
    if (!result) throw new Error(`the agent ended without findings (${final.subtype}); see ${transcript}`)
    writeFileSync(join(runDir, 'result.json'), JSON.stringify(result, null, 2) + '\n')
    const { text, added } = appendFindings(existsSync(LEDGER) ? readFileSync(LEDGER, 'utf8') : '', DAY, result.findings)
    writeFileSync(LEDGER, text)
    const u = final.usage ?? {}
    const read = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)
    log(`${result.findings.length} problems found, ${added} new in ${LEDGER}`)
    log(`${final.num_turns} turns, ${(read / 1e6).toFixed(2)}M tokens read, ${u.output_tokens ?? 0} written`)
    for (const e of result.errands) log(`errand: ${e}`)

    if (KEEP) {
        log(`--keep: the app stays at ${appUrl} until you press Ctrl-C`)
        await new Promise(() => {})
    }
} catch (e) {
    log(`failed: ${(e as Error).message}`)
    process.exitCode = 1
} finally {
    if (!KEEP) cleanup()
}
