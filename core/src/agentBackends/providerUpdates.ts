// core/src/agentBackends/providerUpdates.ts
// An agent CLI's installed version, the newest one published, and updating it in place.
//
// How a CLI is updated follows how it was installed, read off the binary's real path: Homebrew, npm and
// bun update what they installed, Bismuth's own opencode download is downloaded again, a copy inside a
// desktop app belongs to that app, and anything else runs the CLI's own update command.
//
// The newest version is asked of the npm registry (or GitHub), only for the provider named, only when a
// caller wants it, and at most every LATEST_TTL_MS.
import { existsSync, realpathSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { FREE_AGENT_BIN_DIR, claudeSpawnEnv, whichBinary } from '../claudeWhich'
import { installFreeAgent } from '../freeAgent'
import { isUnderPath } from '../posixPath'
import { BACKENDS, type BackendId } from './catalog'
import { probeVersion } from './doctor'
import { providerConfigPath } from './providerConfig'
import { spawnWithTimeout, type SpawnResult } from './spawnWithTimeout'

const LATEST_TTL_MS = 10 * 60_000
const LATEST_TIMEOUT_MS = 8_000
const UPDATE_TIMEOUT_MS = 15 * 60_000

export interface ProviderStatus {
    id: BackendId
    label: string
    installed: boolean
    /** `2.1.316`, or null when it is not installed or did not say. */
    version: string | null
    /** The newest published version; null when it was not asked for or could not be read. */
    latest: string | null
    newer: boolean
    updating: boolean
    /** Why the last update did not work, until the next one starts. */
    problem?: string
    /** Why this copy cannot be updated from here. */
    fixed?: string
    /** `fixed` because the copy comes with a desktop app, which updates it. */
    byApp?: boolean
    /** Its config file. */
    config: string
}

/** Where the newest version is published. Hermes tags releases by date, so its version is read from the
 *  tagged release's own pyproject.toml. */
type Source = { npm: string } | { github: string; versionFile?: string }
const SOURCES: Partial<Record<BackendId, Source>> = {
    claude: { npm: '@anthropic-ai/claude-code' },
    opencode: { npm: 'opencode-ai' },
    codex: { npm: '@openai/codex' },
    cline: { npm: 'cline' },
    gemini: { npm: '@google/gemini-cli' },
    openclaw: { npm: 'openclaw' },
    goose: { github: 'aaif-goose/goose' },
    hermes: { github: 'NousResearch/hermes-agent', versionFile: 'pyproject.toml' },
}

/** Each CLI's own update command, answering its questions where it asks any. Gemini has none. */
const SELF_UPDATE: Partial<Record<BackendId, string[]>> = {
    claude: ['update'],
    opencode: ['upgrade'],
    codex: ['update'],
    cline: ['update'],
    goose: ['update'],
    openclaw: ['update', '--yes'],
    hermes: ['update', '--yes'],
}

export interface UpdatesIO {
    which(name: string): string | null
    realpath(path: string): string
    exists(path: string): boolean
    version(path: string): Promise<{ version: string | null; problem?: string }>
    run(argv: string[], ms: number): Promise<SpawnResult>
    fetch(url: string): Promise<Response>
    /** Download Bismuth's own opencode again; an error message, or null once it is in place. */
    reinstallManaged(): Promise<string | null>
    readText(path: string): Promise<string | null>
    now(): number
    platform: NodeJS.Platform
    managedDir: string
}

const realIO: UpdatesIO = {
    which: whichBinary,
    realpath: p => {
        try {
            return realpathSync(p)
        } catch {
            return p
        }
    },
    exists: existsSync,
    version: probeVersion,
    run: (argv, ms) => spawnWithTimeout(argv, ms, { env: claudeSpawnEnv() }),
    fetch: url => fetch(url, { signal: AbortSignal.timeout(LATEST_TIMEOUT_MS) }),
    reinstallManaged: async () => {
        const r = await installFreeAgent(undefined, undefined, { replaceManaged: true })
        return r.phase === 'ready' ? null : (r.message ?? 'the download did not finish')
    },
    readText: p => readFile(p, 'utf8').catch(() => null),
    now: Date.now,
    platform: process.platform,
    managedDir: FREE_AGENT_BIN_DIR,
}

/** The version number in what a CLI prints for `--version`. */
export function versionNumber(text: string | null): string | null {
    return /\d+(?:\.\d+)+(?:-[0-9A-Za-z.]+)?/.exec(text ?? '')?.[0] ?? null
}

/** Whether `latest` is newer than `version`. A prerelease is older than its release. */
export function isNewer(latest: string | null, version: string | null): boolean {
    if (!latest || !version) return false
    const split = (v: string) => {
        const [main, ...pre] = v.split('-')
        return { nums: main!.split('.').map(Number), pre: pre.length > 0 }
    }
    const [a, b] = [split(latest), split(version)]
    for (let i = 0; i < Math.max(a.nums.length, b.nums.length); i++) {
        const d = (a.nums[i] ?? 0) - (b.nums[i] ?? 0)
        if (d) return d > 0
    }
    return b.pre && !a.pre
}

export type UpdatePlan = { run: string[] } | { managed: true } | { fixed: string; byApp?: true }

/** How the copy of `id` at `path` is updated. `tag` is the npm release channel it follows. */
export function planUpdate(id: BackendId, path: string, io: UpdatesIO = realIO, tag = 'latest'): UpdatePlan {
    const label = BACKENDS[id].label
    if (id === 'opencode' && isUnderPath(path, io.managedDir)) return { managed: true }
    const real = io.realpath(path).replaceAll('\\', '/')
    const app = /\/([^/]+)\.app\/Contents\//.exec(real)
    // the Claude app keeps its copy in a claude.app of its own, under its Application Support folder
    if (real.includes('/Application Support/Claude/')) return { fixed: 'comes with the Claude app, which updates it', byApp: true }
    if (app && !real.includes('/Caskroom/')) return { fixed: `comes with the ${app[1]} app, which updates it`, byApp: true }

    const brew = /^(.*)\/(Cellar|Caskroom)\/([^/]+)\//.exec(real)
    if (brew) {
        const own = `${brew[1]}/bin/brew`
        const bin = io.exists(own) ? own : io.which('brew')
        if (!bin) return { fixed: 'installed with Homebrew, which is not on this computer any more' }
        return { run: [bin, 'upgrade', ...(brew[2] === 'Caskroom' ? ['--cask'] : []), brew[3]!] }
    }
    const pkg = /\/node_modules\/((?:@[^/]+\/)?[^/]+)\//
    const bun = /\/install\/global(?=\/node_modules\/)/.exec(real)
    if (bun) {
        const bin = io.which('bun')
        const name = pkg.exec(real)?.[1]
        if (bin && name) return { run: [bin, 'add', '-g', `${name}@${tag}`] }
    }
    const npm = /^(.*)\/lib\/node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(real)
    if (npm) {
        const own = `${npm[1]}/bin/npm`
        const bin = io.exists(own) ? own : io.which('npm')
        if (bin) return { run: [bin, 'install', '-g', '--prefix', npm[1]!, `${npm[2]}@${tag}`] }
    }
    const source = SOURCES[id]
    if (io.platform === 'win32' && /\.cmd$/i.test(real) && source && 'npm' in source) {
        const bin = io.which('npm')
        if (bin) return { run: [bin, 'install', '-g', `${source.npm}@${tag}`] }
    }
    const self = SELF_UPDATE[id]
    return self ? { run: [path, ...self] } : { fixed: `${label} is updated the way it was installed` }
}

const latestSeen = new Map<string, { at: number; version: string }>()

/** The npm tag the copy at `path` follows. Claude Code has two channels: Homebrew has a cask for each,
 *  and every other copy follows the one its own settings name. */
async function npmTag(id: BackendId, path: string, io: UpdatesIO): Promise<string> {
    if (id !== 'claude') return 'latest'
    const cask = /\/Caskroom\/(claude-code[^/]*)\//.exec(io.realpath(path))?.[1]
    if (cask) return cask === 'claude-code' ? 'stable' : 'latest'
    try {
        const s = JSON.parse((await io.readText(providerConfigPath('claude'))) ?? '{}')
        return s?.autoUpdatesChannel === 'stable' ? 'stable' : 'latest'
    } catch {
        return 'latest'
    }
}

async function latestVersion(id: BackendId, tag: string, io: UpdatesIO): Promise<string | null> {
    const source = SOURCES[id]
    if (!source) return null
    const key = `${id}@${tag}`
    const seen = latestSeen.get(key)
    if (seen && io.now() - seen.at < LATEST_TTL_MS) return seen.version
    try {
        const json = async (url: string) => {
            const res = await io.fetch(url)
            return res.ok ? ((await res.json()) as { version?: unknown; tag_name?: unknown }) : null
        }
        let text: unknown
        if ('npm' in source)
            text = (await json(`https://registry.npmjs.org/${source.npm}/${tag}`))?.version
        else {
            const tag = (await json(`https://api.github.com/repos/${source.github}/releases/latest`))?.tag_name
            text = tag
            if (source.versionFile && typeof tag === 'string') {
                const res = await io.fetch(
                    `https://raw.githubusercontent.com/${source.github}/${encodeURIComponent(tag)}/${source.versionFile}`,
                )
                text = res.ok ? /^version\s*=\s*"([^"]+)"/m.exec(await res.text())?.[1] : null
            }
        }
        const version = versionNumber(typeof text === 'string' ? text : null)
        if (version) latestSeen.set(key, { at: io.now(), version })
        return version
    } catch {
        return null
    }
}

type Job = { version: string | null; done: Promise<string | null> }
const jobs = new Map<BackendId, Job>()
/** Why an update failed, and the version it left: another version since means the problem is over. */
const problems = new Map<BackendId, { text: string; version: string | null }>()

/** The version the CLI at `path` answers with. One that stops with an error has none, whatever it printed. */
async function installedVersion(path: string, io: UpdatesIO): Promise<{ version: string | null; problem?: string }> {
    const probe = await io.version(path)
    if (probe.problem) return { version: null, problem: probe.problem }
    return { version: versionNumber(probe.version) }
}

/** What a person needs to know about one provider. `latest` also asks which version is newest. */
export async function providerStatus(
    id: BackendId,
    opts: { latest?: boolean } = {},
    io: UpdatesIO = realIO,
): Promise<ProviderStatus> {
    const path = io.which(BACKENDS[id].binary)
    const base = { id, label: BACKENDS[id].label, config: providerConfigPath(id) }
    const job = jobs.get(id)
    // The binary is being replaced, so it is not asked for its version now.
    if (job) return { ...base, installed: true, version: job.version, latest: null, newer: false, updating: true }
    if (!path) return { ...base, installed: false, version: null, latest: null, newer: false, updating: false }
    const tag = await npmTag(id, path, io)
    const [{ version, problem: broken }, latest] = await Promise.all([
        installedVersion(path, io),
        opts.latest ? latestVersion(id, tag, io) : null,
    ])
    const plan = planUpdate(id, path, io, tag)
    const failed = problems.get(id)
    if (failed && version && failed.version !== version) problems.delete(id)
    const problem = problems.get(id)?.text ?? (broken && `it does not start: ${broken}`)
    return {
        ...base,
        installed: true,
        version,
        latest,
        newer: isNewer(latest, version),
        updating: false,
        ...(problem ? { problem } : {}),
        ...('fixed' in plan ? plan : {}),
    }
}

/** The last thing a failed command said, on one line. */
function lastLine(r: SpawnResult): string {
    const lines = `${r.stdout}\n${r.stderr}`
        // eslint-disable-next-line no-control-regex
        .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
        .split(/[\r\n]+/)
        .map(l => l.trim())
        .filter(l => /\w/.test(l))
    return (lines.find(l => /\berror\b|EACCES|denied/i.test(l)) ?? lines.at(-1) ?? '').slice(0, 300)
}

async function runUpdate(id: BackendId, path: string, before: string | null, io: UpdatesIO): Promise<string | null> {
    const tag = await npmTag(id, path, io)
    const plan = planUpdate(id, path, io, tag)
    if ('fixed' in plan) return plan.fixed
    let said = ''
    if ('managed' in plan) {
        const problem = await io.reinstallManaged()
        if (problem) return problem
    } else {
        const r = await io.run(plan.run, UPDATE_TIMEOUT_MS)
        if (r.error) return r.error
        if (r.timedOut) return 'the update did not finish in 15 minutes'
        said = lastLine(r)
        if (r.code !== 0) return said || `${basename(plan.run[0]!)} stopped with code ${r.code}`
    }
    const now = io.which(BACKENDS[id].binary)
    if (!now) return 'it is not installed any more'
    let after = await installedVersion(now, io)
    // The first start of a new binary can be slow (macOS checks it), so one miss is not a verdict.
    if (!after.version) after = await installedVersion(now, io)
    const { version } = after
    if (!version) return `it does not start after the update: ${after.problem ?? 'no version'}`
    if (version !== before) return null
    // A package manager can be behind, and says so with a success.
    return isNewer(await latestVersion(id, tag, io), version) ? `still ${version} after updating. ${said}`.trim() : null
}

/** Start updating `id`, or join the update already running. Resolves to what went wrong, or null. */
export async function updateProvider(id: BackendId, io: UpdatesIO = realIO): Promise<string | null> {
    const running = jobs.get(id)
    if (running) return running.done
    const path = io.which(BACKENDS[id].binary)
    if (!path) return `${BACKENDS[id].label} is not installed`
    problems.delete(id)
    const job: Job = { version: null, done: Promise.resolve(null) }
    // Registered before the first await, so a second press joins this update.
    jobs.set(id, job)
    job.done = (async () => {
        try {
            job.version = (await installedVersion(path, io)).version
            return await runUpdate(id, path, job.version, io)
        } catch (e) {
            return e instanceof Error ? e.message : String(e)
        }
    })().then(async text => {
        if (text) {
            const now = io.which(BACKENDS[id].binary)
            const version = now ? (await installedVersion(now, io).catch(() => null))?.version : null
            problems.set(id, { text, version: version ?? null })
        }
        jobs.delete(id)
        return text
    })
    return job.done
}

/** Tests only: forget running updates, their problems and the versions seen. */
export function resetProviderUpdates(): void {
    jobs.clear()
    problems.clear()
    latestSeen.clear()
}
