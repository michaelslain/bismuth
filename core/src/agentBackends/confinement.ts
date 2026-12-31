// core/src/agentBackends/confinement.ts
// How one agent process is kept away from a vault's hidden files. Every driver resolves this at every
// spawn and every turn, so a chat started outside the router (headlessTurn.ts) is held the same way.
//
// Two mechanisms, by the catalog's `visibilityGate.chat`:
//  - 'wrapper-macos': the process runs under Bismuth's Seatbelt profile (sandboxWrapper.ts).
//  - codex ('native'): codex sandboxes itself and profiles do not nest, so its own permission profile
//    carries the denied paths. The chat and the daemon are held the same way.
// Anything that cannot be proved to hold is `refused`, and a refused agent is never spawned.
import { createHash } from 'node:crypto'
import { existsSync, realpathSync, statSync } from 'node:fs'
import { mkdir, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { readFolderVisibilityResult } from '../folderVisibility'
import {
    buildSandboxDenyPaths,
    foldedOfOthers,
    foldInto,
    helperSecretPaths,
    hiddenCounts,
    hidesAnything,
    unnamedRefusal,
    isVisibleToChannel,
    leadsTo,
    otherVaultsOf,
    realOr,
    resolveDenyPlan,
    settingsOfOthers,
    shutPlacesOfOthers,
    storesOfOthers,
    strayCheckOf,
    vaultsThatHide,
    vaultWriteProtectedPaths,
    visibilityRefusalMessage,
    withOtherVaults,
    type AgentEnv,
    type DenyEntry,
    type VisibilityChannel,
} from '../visibility'
import { otherVaults } from '../strayLink'
import { profileForOthers, shutMarker } from '../closedShell'
import { OTHERS_SHUT } from '../shellKey'
import { agentSettingsDir } from '../claudeArgs'
import { copiesOf, copiesShutTo, copyRecordsDir, readyAsideFolder, strayCheck, strayCopies } from '../hiddenFreeCopy'
import { keysDir } from '../keysDir'
import { BACKENDS, type BackendId } from './catalog'
import { codexWorkspace, type CodexWorkspace } from './codexWorkspace'
import {
    checkSandboxWrapperAvailability,
    describeSandboxWrapperUnavailable,
    materializeSandboxProfile,
    profileKey,
    wrapArgv,
} from './sandboxWrapper'

export type Confinement =
    | { kind: 'open' }
    /** `elsewhere`: the vault hides nothing, and the profile keeps the agent from what other vaults hide alone. */
    | { kind: 'wrapped'; key: string; profilePath: string; elsewhere?: true }
    /** `profilePath` is the same hidden set as a Seatbelt profile, for the processes codex starts
     *  outside its own sandbox (its MCP servers). Null where there is no wrapper. `held` names the hidden
     *  set alone: a thread run under another one may hold what is hidden now. A refusal's words are for a
     *  chat, or for a daemon run whose caller says what happens to it instead. `elsewhere` as for `wrapped`: what
     *  codex starts outside its own sandbox stays as the person set it up. `told` goes to the model with it. */
    | { kind: 'codex'; key: string; held?: string; args: string[]; profilePath: string | null; elsewhere?: true; told?: string }
    | { kind: 'refused'; message: string }

/** Whose hidden files a turn in an empty folder is kept from: it runs for an agent of `channel` that may
 *  answer for any of `vaults`. */
export type TurnHold = { vaults: string[]; channel: VisibilityChannel }

const holds = new Map<string, TurnHold>()

/** Hold every agent process started in the folder `cwd`, made for one turn, to `hold`. It is never let go:
 *  a driver may still be starting when its turn has ended, and would then start open. */
export function holdTurn(cwd: string, hold: TurnHold): void {
    // Both names of the folder: once it is deleted it no longer resolves.
    for (const at of [cwd, realOr(cwd)]) holds.set(at, hold)
}

/** What {@link holdTurn} set for `cwd`. */
export const turnHold = (cwd: string): TurnHold | undefined => holds.get(cwd) ?? holds.get(realOr(cwd))

/** Equal keys mean a running process already enforces this hidden set. A refusal equals nothing. */
export function confinementKey(c: Confinement): string {
    return c.kind === 'open' ? 'open' : c.kind === 'refused' ? `refused:${c.message}` : c.key
}

/** The argv to spawn. Codex carries its confinement in its own flags, so its argv is unchanged. */
export function confineArgv(argv: string[], c: Confinement): string[] {
    if (c.kind === 'refused') throw new Error(c.message)
    return c.kind === 'wrapped' ? wrapArgv(argv, c.profilePath) : argv
}

/** A TOML basic string: JSON's escapes plus U+007F, with a lone surrogate made well formed. */
export function tomlString(value: string): string {
    return JSON.stringify(value.toWellFormed()).replace(/\x7f/g, '\\u007f')
}

/** The characters codex reads as a glob in a permission path. */
const CODEX_GLOB = /[*?[\]]/

/** Codex reads a path holding `*`, `?` or `[` as a glob, so `a[b].md` would deny `ab.md` and leave the
 *  real file open. Each such character goes in a class of its own. A glob also matches only the path
 *  itself, never what is under it, so a folder needs its second rule. */
function codexRules(path: string): string[] {
    if (!CODEX_GLOB.test(path)) return [path]
    const glob = path.replace(/[*?[\]{}\\]/g, c => (c === '\\' ? '\\\\' : `[${c}]`))
    return [glob, `${glob}/**`]
}

type CodexRule = 'none' | 'read' | 'write'

/** Bubblewrap makes a mount point for a rule on a name that is not there: a file, which nothing can then be
 *  made below, so a second rule under it stops the whole sandbox (`Can't mkdir <vault>/.claude: Not a
 *  directory`). One rule on that name stands for them all, and keeps anything from being made there. The
 *  same holds below a name that is a file. */
function mountable(rules: Map<string, CodexRule>): Map<string, CodexRule> {
    const seen = new Map<string, string | undefined>()
    /** The first name of `path`, from the top, that is not a folder. */
    const blocker = (path: string): string | undefined => {
        if (seen.has(path)) return seen.get(path)
        let at = dirname(path) === path ? undefined : blocker(dirname(path))
        if (!at)
            try {
                if (!statSync(path).isDirectory()) at = path
            } catch {
                at = path
            }
        seen.set(path, at)
        return at
    }
    // A rule that keeps writes out of a missing folder lands on its first missing name by itself.
    const single = new Set<string>()
    for (const [path, rule] of rules) {
        const at = blocker(path)
        if (at && (at === path ? !existsSync(path) : rule === 'read' || existsSync(at))) single.add(at)
    }
    const out = new Map<string, CodexRule>()
    for (const [path, rule] of rules) {
        const at = blocker(path)
        const to = at && single.has(at) ? at : path
        if (out.get(to) !== 'none') out.set(to, rule)
    }
    return out
}

/** `readOnly` paths may be read and not written (the vault's write-protected paths). A path that is
 *  also denied, or inside a denied folder, stays denied: codex lets the longer path win. On Linux the
 *  rules are those Bubblewrap can mount ({@link mountable}). */
export function codexConfinementArgs(
    denyPaths: string[],
    readOnly: string[] = [],
    platform: NodeJS.Platform = process.platform,
    /** What the person's own settings give the sandbox that this takes the place of. */
    own: CodexWorkspace = { network: false, writable: [], readOnlyTemp: [] },
): string[] {
    const denied = new Set(denyPaths)
    const isDenied = (p: string) => {
        for (let d = p; d !== dirname(d); d = dirname(d)) if (denied.has(d)) return true
        return false
    }
    // codex keeps these in a folder it may write from being written
    const kept = own.writable.flatMap(root => ['.git', '.codex', '.agents'].map(name => join(root, name))).filter(p => existsSync(p))
    let rules = new Map<string, CodexRule>([
        ...own.writable.filter(p => !isDenied(p)).map(p => [p, 'write'] as const),
        ...kept.filter(p => !isDenied(p)).map(p => [p, 'read'] as const),
        ...Array.from(denied, p => [p, 'none'] as const),
        ...readOnly.filter(p => !isDenied(p)).map(p => [p, 'read'] as const),
    ])
    if (platform === 'linux') rules = mountable(rules)
    const files = (['none', 'read', 'write'] as const).flatMap(rule =>
        Array.from(rules)
            .filter(([, r]) => r === rule)
            .map(([p]) => p)
            .sort()
            .flatMap(codexRules)
            .map(p => `${tomlString(p)}="${rule}"`),
    )
    files.push(...own.readOnlyTemp.map(name => `${tomlString(name)}="read"`))
    return [
        '--config',
        'default_permissions="bismuth"',
        '--config',
        `permissions.bismuth={extends=":workspace",filesystem={${files.join(',')}}${own.network ? ',network={enabled=true}' : ''}}`,
    ]
}

/** The exit code, 'slow' when it is not back in `limit` ms, or null when it cannot be run. `input` is
 *  what the process reads on its stdin. */
async function exitCode(argv: string[], cwd: string, limit: number, input = '', env?: AgentEnv): Promise<number | 'slow' | null> {
    try {
        const p = Bun.spawn(argv, {
            cwd,
            stdin: Buffer.from(input),
            stdout: 'ignore',
            stderr: 'ignore',
            ...(env ? { env: { ...process.env, ...env } } : {}),
        })
        let slow = false
        const timer = setTimeout(() => {
            slow = true
            p.kill(9)
        }, limit)
        const code = await p.exited
        clearTimeout(timer)
        return slow ? 'slow' : p.signalCode ? null : code
    } catch {
        return null
    }
}

/** The paths each rule set was seen to hold, by rule set, the one used last at the end. */
const proven = new Map<string, Set<string>>()

/** How many paths `proven` keeps across rule sets. One dropped is only tried again. */
const PROVEN_MAX = 200_000

function prove(id: string, paths: string[]): void {
    const set = proven.get(id) ?? new Set<string>()
    for (const p of paths) set.add(p)
    proven.delete(id)
    proven.set(id, set)
    let total = 0
    for (const s of proven.values()) total += s.size
    for (const [old, s] of proven) {
        if (total <= PROVEN_MAX || old === id) break
        proven.delete(old)
        total -= s.size
    }
}

/** Well under macOS's 1 MiB limit on a command line plus its environment. */
const CODEX_ARGS_MAX = 500_000

/** The longest one argument of a program may be on Linux, its closing byte included (MAX_ARG_STRLEN). The rules are
 *  one argument, and codex hands them on to its own sandbox as one, so no way of passing them gets past it. */
const LINUX_ARG_MAX = 131_072

/** Whether codex can be given these `args` at all. */
export const codexRulesFit = (args: string[], platform: NodeJS.Platform = process.platform): boolean =>
    args.join('').length <= CODEX_ARGS_MAX && (platform !== 'linux' || args.every(a => Buffer.byteLength(a) < LINUX_ARG_MAX))

/** Above this many paths, a codex sandbox that does not start is taken to be out of room for them. */
const CODEX_MANY = 200

/** The visible file the probe must be able to open, so a check that ran nothing cannot pass. */
const CONTROL = '/bin/sh'
const PROBE_OK = 42
const PROBE_OPENED = 9

/** How long one check may take. Loading the rules grows with the number of paths, and a busy Mac takes
 *  several times what an idle one does. */
const checkLimit = (paths: number) => 10_000 + 30 * paths

/** Exits 42 only when the shell ran, opened the control file (its first argument), could open none of the
 *  other arguments and none of the paths on its stdin, and read as many paths there as the count on the
 *  first line says, files and folders alike. Exit 0 proves nothing: a binary that ignores its arguments
 *  exits 0. */
const PROBE =
    '{ :; } 2>/dev/null < "$1" || exit 8; shift; ' +
    'for p do if { :; } 2>/dev/null < "$p"; then exit 9; fi; done; ' +
    'read -r n || exit 8; i=0; ' +
    'while IFS= read -r p; do if { :; } 2>/dev/null < "$p"; then exit 9; fi; i=$((i+1)); done; ' +
    '[ "$i" = "$n" ] || exit 8; exit 42'

type Check = 'held' | 'opened' | 'slow' | 'failed'

/** Try every hidden path through the mechanism, once per rule set and binary. An agent CLI too old to know
 *  a rule ignores it silently, and one that reads a path differently denies the wrong file; this is what
 *  notices either. The same rules can come to stand for more paths (a file made in a hidden folder), so a
 *  path not tried under them yet is tried then. */
async function check(
    id: string,
    wrap: (argv: string[]) => string[],
    /** Every hidden path, and every path that has a rule. */
    paths: string[],
    cwd: string,
    /** The env of the run, when the mechanism is the agent's own binary, which reads its home from it. */
    env?: AgentEnv,
): Promise<Check> {
    const before = proven.get(id)
    const present = paths.filter(p => !before?.has(p) && existsSync(p))
    // With no path to try the probe still runs once, which shows that the mechanism starts and reads the
    // paths it is given (a vault whose only rule is on a folder that is not there yet).
    if (present.length === 0 && before) return 'held'
    // The paths go on stdin, one per line, so the command line stays the same length however many there are.
    // A name with a line break cannot be a line and goes on the command line.
    const lines = present.filter(p => !p.includes('\n'))
    const argv = ['/bin/sh', '-c', PROBE, 'sh', CONTROL, ...present.filter(p => p.includes('\n'))]
    const input = `${lines.length}\n${lines.map(p => `${p}\n`).join('')}`
    const code = await exitCode(wrap(argv), cwd, checkLimit(present.length), input, env)
    if (code !== PROBE_OK) return code === 'slow' ? 'slow' : code === PROBE_OPENED ? 'opened' : 'failed'
    prove(id, present)
    return 'held'
}

const tooSlow = (files: number) =>
    `checking that they stay hidden took too long (${files} hidden files). Try again when this Mac is less busy, or hide whole folders instead of single files`

/** Each folder that a rule hides and that holds nothing visible, in both spellings of the vault. One rule
 *  for it stands in for its files: a file made in it later is then hidden too, and a folder of thousands
 *  costs one rule. */
async function wholeFolders(entries: DenyEntry[], cwd: string, channel: VisibilityChannel): Promise<string[]> {
    const rules = await readFolderVisibilityResult(cwd)
    if (!rules.ok) return []
    const root = realpathSync(cwd)
    const hidden = new Set(entries.filter(e => e.kind !== 'chat').map(e => e.rel))
    const whole: string[] = []
    /** Whether everything under `rel` is hidden; a subfolder that is, inside one that is not, is kept. */
    const look = async (rel: string): Promise<boolean> => {
        const list = await readdir(join(root, rel), { withFileTypes: true })
        let all = !isVisibleToChannel(rules.map[rel] ?? 'hidden', channel)
        const full: string[] = []
        for (const d of list) {
            const at = `${rel}/${d.name}`
            if (d.isDirectory() && d.name !== '.git') {
                if (await look(at)) full.push(at)
                else all = false
                // A link is followed to a place no rule on this folder covers.
            } else if (d.isSymbolicLink() || !(hidden.has(at) || d.name === '.git' || d.name === '.settings')) all = false
        }
        if (!all) whole.push(...full)
        return all
    }
    for (const [rel, v] of Object.entries(rules.map)) {
        // A folder reached through a link has no rule under its own name.
        if (isVisibleToChannel(v, channel) || !rel || realOr(join(root, rel)) !== join(root, rel)) continue
        if (await look(rel).catch(() => false)) whole.push(rel)
    }
    return Array.from(new Set(whole.flatMap(rel => [join(root, rel), join(cwd, rel)])))
}

function binaryStamp(bin: string): string {
    try {
        const real = realpathSync(bin)
        const st = statSync(real)
        return `${real}:${st.size}:${st.mtimeMs}`
    } catch {
        return bin
    }
}

/** For an agent in a vault that hides nothing: a profile that keeps it from what the other vaults of this computer hide and
 *  leaves all else as it is. Open where the system has none for it, since a chat in such a vault works there all the same. */
async function keptFromOthers(backendId: BackendId, cwd: string, bin: string, env: AgentEnv): Promise<Confinement> {
    const { visibilityGate, selfSandboxes } = BACKENDS[backendId].capabilities
    if (backendId === 'codex') return codexKeptFromOthers(cwd, bin, env)
    if (visibilityGate.chat !== 'wrapper-macos' || !checkSandboxWrapperAvailability({ selfSandboxes }).available) return { kind: 'open' }
    const others = await withOtherVaults([], cwd, 'chat').catch(() => undefined)
    if (!others) {
        console.warn('[visibility] this agent can read what other vaults hide: what that is could not be told')
        return { kind: 'open' }
    }
    const profile = profileForOthers(others)
    if (!profile) return { kind: 'open' }
    const { path, key, shut } = profile
    if ((await check(path, a => wrapArgv(a, path), shut, cwd)) === 'held') return { kind: 'wrapped', key, profilePath: path, elsewhere: true }
    console.warn('[visibility] this agent can read what other vaults hide: the sandbox for it did not start or did not hold')
    return { kind: 'open' }
}

/** What a codex that names no closed path to the model leaves out besides, in words of its own. */
const codexToldInstead = (cwd: string, own: CodexWorkspace): string =>
    [
        `The working directory is ${cwd}. Today is ${new Date().toLocaleDateString('en-CA')}, in the timezone ${Intl.DateTimeFormat().resolvedOptions().timeZone}.`,
        `Commands run in a sandbox. They may read files, but for those that other vaults on this computer hide from AI. They may write in the working directory${own.readOnlyTemp.length > 0 ? '' : ', in the temp folders'}${own.writable.map(p => ` and in ${p}`).join('')}. The network is ${own.network ? 'on' : 'off'}.`,
        'No approval can be asked for: never send `sandbox_permissions`.',
    ].join('\n')

/** {@link keptFromOthers} for codex, whose own sandbox takes the places. Hooks, plugins, MCP servers and `notify` run outside
 *  that one, and stay as the person set them up. */
async function codexKeptFromOthers(cwd: string, bin: string, env: AgentEnv): Promise<Confinement> {
    const others = await withOtherVaults([], cwd, 'chat').catch(() => undefined)
    if (!others) {
        console.warn('[visibility] this agent can read what other vaults hide: what that is could not be told')
        return { kind: 'open' }
    }
    const isLinux = process.platform === 'linux'
    // bubblewrap would make a file in place of a missing one, and mounts nothing on a link
    const there = (paths: string[]) => (isLinux ? Array.from(new Set(paths.map(leadsTo))).filter(p => existsSync(p)) : paths)
    const all = there(shutPlacesOfOthers(others))
    const kept = there(settingsOfOthers(others))
    // the rules of sessions alone, left from a time when something was hidden, are no reason to hold it
    if (all.length === 0 && vaultsThatHide(others).length === 0) return { kind: 'open' }
    const isStray = strayCheckOf(others)
    // codex holds no rule below a folder with such a character in its name
    const isHoldable = (p: string) => !CODEX_GLOB.test(dirname(p))
    const asked = codexWorkspace(cwd, env)
    // and none at all that lets a folder with one be written
    const own = { ...asked, writable: asked.writable.filter(p => !CODEX_GLOB.test(p)) }
    if (own.writable.length < asked.writable.length) console.warn('[visibility] Codex may not write in a folder of its writable_roots with [, ], * or ? in its name, while another vault hides something')
    // codex would tell the model every path it closes, by name, and each one is a hidden note of another vault
    const quiet = ['include_permissions_instructions=false', 'include_environment_context=false'].flatMap(c => ['--config', c])
    // where each place by itself is too much, folders are closed in place of many files
    const folded = foldInto(all, [...there(foldedOfOthers(others)), ...there(storesOfOthers(others))])
    // and a name that codex does not read as the pattern it is given leaves the rest held
    const choices = [all, folded, folded.filter(p => !CODEX_GLOB.test(p))].map(paths => paths.filter(isHoldable))
    for (const shut of choices) {
        const argsFor = (paths: string[]) => [
            ...codexConfinementArgs(paths, kept.filter(isHoldable), process.platform, own),
            '--config',
            `shell_environment_policy.set.${OTHERS_SHUT}=${tomlString(shutMarker(others))}`,
            ...quiet,
        ]
        const args = argsFor(shut)
        if (!codexRulesFit(args)) continue
        const short = (parts: string[]) => createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, 16)
        // a folder of copies of no vault now ends no thread
        const key = `codex:${short(argsFor(shut.filter(p => !isStray(p))))}`
        const wrap = (a: string[]) => [bin, 'sandbox', '--permission-profile', 'bismuth', ...args, '--cd', cwd, '--', ...a]
        if ((await check(`codex:${short(args)}:${binaryStamp(bin)}`, wrap, shut, cwd, env)) !== 'held') continue
        if (!all.every(isHoldable) || shut === choices[2]) console.warn('[visibility] this agent can read some of what other vaults hide: Codex holds no rule for some names with [, ], * or ?')
        return { kind: 'codex', key, args, profilePath: null, elsewhere: true, told: codexToldInstead(cwd, own) }
    }
    console.warn('[visibility] this agent can read what other vaults hide: the sandbox of Codex did not take the places or did not hold')
    return { kind: 'open' }
}

export async function resolveConfinement(
    backendId: BackendId,
    cwd: string,
    bin: string,
    /** The env the agent will run with. */
    env: AgentEnv = process.env,
    /** Who runs the process: the catalog's mechanism for it, and unless a turn is held, the notes hidden from it. */
    runs: VisibilityChannel = 'chat',
    /** More places codex may not open, when the run is confined at all. */
    alsoClosed: string[] = [],
): Promise<Confinement> {
    try {
        // A held turn is kept from its vaults' hidden files and works in its own folder.
        const hold = turnHold(cwd)
        const { vaults, channel } = hold ?? { vaults: [cwd], channel: runs }
        const plans: { vault: string; entries: DenyEntry[] }[] = []
        for (const vault of vaults) {
            const plan = await resolveDenyPlan(vault, channel)
            if (!plan.determined)
                return {
                    kind: 'refused',
                    message:
                        runs === 'chat'
                            ? "Bismuth couldn't read this vault's visibility settings, so this chat wasn't started rather " +
                              `than risk running without them (${plan.reason}). Check the vault's \`.settings\` file, then try again.`
                            : `Bismuth couldn't read this vault's visibility settings (${plan.reason}).`,
                }
            const unnamed = unnamedRefusal(plan.entries, runs)
            if (unnamed) return { kind: 'refused', message: unnamed }
            if (!hidesAnything(plan.entries)) {
                if (runs !== 'daemon' || hold) continue
                // Nothing of its own to hide, and an unattended run still keeps to what the other vaults here hide.
                for (const other of otherVaultsOf(await withOtherVaults(plan.entries, vault, channel))) {
                    const theirs = await resolveDenyPlan(other, channel)
                    // the reason can name a file there, and this message is kept where the run's agent reads
                    if (!theirs.determined)
                        return { kind: 'refused', message: "Bismuth couldn't read what another vault on this computer hides." }
                    const unnamedThere = unnamedRefusal(theirs.entries, runs)
                    if (unnamedThere) return { kind: 'refused', message: unnamedThere }
                    if (hidesAnything(theirs.entries)) plans.push({ vault: other, entries: theirs.entries })
                }
                continue
            }
            // its sandbox closes what the other vaults here hide too. A held turn has the lists of its vaults
            plans.push({ vault, entries: vault === cwd ? await withOtherVaults(plan.entries, vault, channel) : plan.entries })
        }
        if (plans.length === 0) return hold || (backendId === 'codex' && runs !== 'chat') ? { kind: 'open' } : await keptFromOthers(backendId, cwd, bin, env)
        const { notes, chats } = hiddenCounts(plans.flatMap(p => p.entries))
        const backend = BACKENDS[backendId]
        const gate = backend.capabilities.visibilityGate[runs]
        // The rule files under `.daemon` are held by name, which needs the folder to exist.
        await mkdir(join(cwd, '.daemon'), { recursive: true })
        // Bubblewrap puts a file where a folder it has to close is missing, and nothing could be made in it afterwards.
        for (const dir of [agentSettingsDir(), copyRecordsDir(), keysDir()]) await mkdir(dir, { recursive: true, mode: 0o700 })
        readyAsideFolder()
        // One list, made from every hidden file. The rules are that list folded, and the check tries all of it.
        // The copies made for agents are closed too, but for those the run may work in (hiddenFreeCopy.ts).
        const known = [...plans.flatMap(p => [p.vault, ...otherVaultsOf(p.entries)]), cwd, ...(otherVaults(realOr(cwd)) ?? [])]
        const copies = [...plans.flatMap(p => (p.vault === cwd ? copiesShutTo(channel, cwd, otherVaults(realOr(cwd))) : copiesOf(p.vault))), ...strayCopies(known)]
        const hidden = Array.from(new Set([...plans.flatMap(p => buildSandboxDenyPaths(p.entries, p.vault)), ...copies]))
        const whole = await Promise.all(plans.map(p => wholeFolders(p.entries, p.vault, channel)))
        const denyPaths = foldInto(hidden, whole.flat())
        // a folder of copies of no vault now is closed, and one that comes neither restarts a chat nor ends a thread
        const isStray = strayCheck(known)
        const secrets = helperSecretPaths(env.HOME || homedir(), env, cwd)
        const tried = Array.from(new Set([...denyPaths, ...hidden, ...secrets]))
        const refuse = (why: string): Confinement => ({
            kind: 'refused',
            message: `This vault hides files from AI sessions, and ${why}.${runs === 'chat' ? " Rather than run unprotected, this chat won't start." : ''}`,
        })
        if (gate === 'wrapper-macos') {
            const ok = checkSandboxWrapperAvailability({
                selfSandboxes: backend.capabilities.selfSandboxes,
            })
            if (!ok.available) return refuse(describeSandboxWrapperUnavailable(ok.reason))
            const profilePath = await materializeSandboxProfile(cwd, denyPaths, env, backendId, isStray)
            if (!profilePath) return refuse('the hidden files could not be listed')
            const result = await check(profilePath, a => wrapArgv(a, profilePath), tried, cwd)
            if (result === 'slow') return refuse(tooSlow(notes + chats))
            if (result !== 'held') return refuse('the OS read-deny sandbox did not hold when it was tested')
            return { kind: 'wrapped', key: profileKey(profilePath), profilePath }
        }
        if (gate === 'native' && backendId === 'codex') {
            // Codex holds no rule below such a folder, whatever its version (codexRules covers a file name).
            const globbed = [cwd, ...plans.flatMap(p => [p.vault, ...otherVaultsOf(p.entries)])].find(p => CODEX_GLOB.test(p))
            if (globbed)
                return refuse(
                    "Codex can't keep them hidden when a vault's folder path contains [, ], * or ?. " +
                        `One is at ${globbed}: rename that folder, or use another agent`,
                )
            // Codex's own sandbox writes only inside the vault and opens no socket or port, so of the
            // rules about other programs it needs just the files it could read a password from.
            const argsFor = (paths: string[]) => codexConfinementArgs([...paths, ...secrets, ...alsoClosed], vaultWriteProtectedPaths(cwd))
            const args = argsFor(denyPaths)
            if (!codexRulesFit(args))
                return refuse(`it hides more files than Codex can be told about at once (${denyPaths.length} hidden files and folders). Hide whole folders instead of single files, or use another agent`)
            const short = (parts: string[]) => createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, 16)
            const key = `codex:${short(argsFor(denyPaths.filter(p => !isStray(p))))}`
            const wrap = (a: string[]) => [
                bin, 'sandbox', '--permission-profile', 'bismuth', ...args, '--cd', cwd, '--', ...a,
            ]
            const result = await check(`codex:${short(args)}:${binaryStamp(bin)}`, wrap, [...tried, ...alsoClosed], cwd, env)
            if (result === 'slow') return refuse(tooSlow(notes + chats))
            if (result === 'failed' && denyPaths.length > CODEX_MANY)
                return refuse(`Codex's own sandbox doesn't start with this many rules (${denyPaths.length} hidden files and folders). Hide whole folders instead of single files, or use another agent`)
            if (result !== 'held')
                return refuse('Codex did not block every hidden file when it was tested (an update to Codex may fix that)')
            // The MCP servers codex starts are arbitrary programs: they get the vault and a temp of their own.
            const profilePath = checkSandboxWrapperAvailability().available
                ? await materializeSandboxProfile(cwd, denyPaths, env, backendId, isStray)
                : null
            return { kind: 'codex', key, held: short(hidden.filter(p => !isStray(p)).sort()), args, profilePath }
        }
        return {
            kind: 'refused',
            message: visibilityRefusalMessage(backend.label, notes, chats),
        }
    } catch (e) {
        return {
            kind: 'refused',
            message: `Bismuth couldn't check this vault's hidden files${runs === 'chat' ? ", so this chat wasn't started" : ''} (${e instanceof Error ? e.message : String(e)}).`,
        }
    }
}
