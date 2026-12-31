// core/src/agentBackends/sandboxWrapper.ts
//
// OS-level read-deny wrapper for a non-Claude agent backend, on macOS only: wraps a spawn argv in
// `sandbox-exec` (Seatbelt) so a vault's restricted files are unreadable to the wrapped process's
// Read tool AND its Bash `cat`/`grep`, with ZERO cooperation from the wrapped CLI — the kernel VFS
// enforces it against the whole process tree. This is what gives a backend with no native per-path
// deny a REAL gate instead of "none": every backend whose catalog entry says `wrapper-macos` (opencode
// and the ACP agents goose, gemini, cline and hermes), plus the MCP servers codex starts outside its own
// sandbox. See docs/vault/visibility.md. The same profile keeps the process from handing work to a
// program outside it: it reads everything but the hidden files, and writes and connects only to what
// agentReach.ts lists.
//
// Preconditions, ALL of which must hold or the wrapper is UNAVAILABLE — the caller MUST then refuse
// the session for a restricted vault rather than spawn unwrapped (see checkSandboxWrapperAvailability):
//  - P1 `process.platform === "darwin"` AND `/usr/bin/sandbox-exec` exists on disk.
//  - P2 the backend must not apply its OWN Seatbelt profile. Verified live: Seatbelt profiles do NOT
//    nest — an inner profile that isn't byte-identical to an outer one fails the WHOLE spawn with
//    `sandbox_apply: Operation not permitted` (exit 71). Claude Code (`sandbox.enabled: true`) and
//    Codex (`codex-rs/sandboxing/src/seatbelt.rs`) both self-sandbox, so wrapping either of them is a
//    bug (a spawn that can never start), never a stronger gate. See catalog.ts's `selfSandboxes`.
//  - P3 (asserted by the CALLER, not here — see chatProviders/opencode.ts) the wrapped process must
//    be a dedicated per-session-or-per-turn process for ONE vault. opencode's shared `serve` process
//    multiplexes every vault a core process hosts, so it can never carry a profile scoped to one
//    vault's restricted files; a restricted vault gets its own confined `serve`, and `run` mode is
//    only for an opencode that cannot serve.
//  - P4 exit code 71 from a WRAPPED spawn means `sandbox_apply` itself failed to apply the profile —
//    see {@link isSandboxApplyFailure}. Treat that as a REFUSAL, never as a signal to retry the same
//    turn unwrapped: the failure means the OS-level gate never engaged, not that the CLI misbehaved.
//
// Pure profile-text/argv building ({@link buildSeatbeltProfile}, {@link wrapArgv}) is separated
// from the one effectful helper ({@link materializeSandboxProfile}) so the interesting logic is
// unit-testable with no filesystem or subprocess involved. WHICH paths a profile denies is not
// decided here — every agent spawn, this one included, resolves that from visibility.ts's
// `buildSandboxDenyPaths` so the set cannot drift between backends.
import { isNowStore } from '../oldCopies/places'
import { existsSync, lstatSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { createHash, randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { helperSecretPaths, homeWriteProtectedPaths, realOr, vaultWriteProtectedPaths, type AgentEnv } from '../visibility'
import { homeLinksInto, resolveReach, type AgentReach } from './agentReach'
import { keepWhileRunning } from './agentTemp'
import type { BackendId } from './catalog'

/** Where `sandbox-exec` lives on every Mac — a normal, Apple-signed, stock part of the OS (no
 *  install needed). It carries a decade-old "(DEPRECATED)" man-page label with no runtime warning
 *  on any invocation (verified — see spike-seatbelt.md §6); Bismuth's existing, shipped, Claude-only
 *  `sandbox.filesystem.denyRead` almost certainly rests on the same substrate already, so this
 *  isn't a new platform risk, just an explicit one. Overridable only for tests. */
export const SANDBOX_EXEC_PATH = '/usr/bin/sandbox-exec'

/** `sandbox_apply` failed — Seatbelt could not apply THIS profile to the spawned process (most
 *  commonly: nesting inside an already-sandboxed parent — see P2/P4 above). MUST be surfaced as a
 *  refusal, never treated as an ordinary nonzero exit to retry unwrapped. */
export const SANDBOX_APPLY_FAILURE_EXIT_CODE = 71

export function isSandboxApplyFailure(
    exitCode: number | null | undefined,
): boolean {
    return exitCode === SANDBOX_APPLY_FAILURE_EXIT_CODE
}

export interface SandboxWrapperCheckOpts {
    /** Test seam — defaults to `process.platform`. */
    platform?: NodeJS.Platform
    /** Test seam — defaults to {@link SANDBOX_EXEC_PATH}. */
    sandboxExecPath?: string
    /** The backend's own `catalog.ts` `selfSandboxes` flag (P2). */
    selfSandboxes?: boolean
}

/** Named so a refusal message can explain itself precisely instead of a bare "unavailable". */
export type SandboxWrapperUnavailableReason =
    'unsupported-platform' | 'sandbox-exec-missing' | 'backend-self-sandboxes'

export type SandboxWrapperAvailability =
    | { available: true }
    | { available: false; reason: SandboxWrapperUnavailableReason }

/**
 * Assert every precondition (P1, P2) rather than assume them. Order matters only for which reason
 * a caller sees first when multiple fail; darwin is checked first because it's the cheapest and
 * most common reason on this codebase's non-macOS CI/dev hosts.
 */
export function checkSandboxWrapperAvailability(
    opts: SandboxWrapperCheckOpts = {},
): SandboxWrapperAvailability {
    if ((opts.platform ?? process.platform) !== 'darwin')
        return { available: false, reason: 'unsupported-platform' }
    if (opts.selfSandboxes)
        return { available: false, reason: 'backend-self-sandboxes' }
    if (!existsSync(opts.sandboxExecPath ?? SANDBOX_EXEC_PATH))
        return { available: false, reason: 'sandbox-exec-missing' }
    return { available: true }
}

/** A short, user-facing explanation of why the wrapper can't run — for a refusal message. Never
 *  claims a mechanism that wasn't checked. */
export function describeSandboxWrapperUnavailable(
    reason: SandboxWrapperUnavailableReason,
): string {
    switch (reason) {
        case 'unsupported-platform':
            return 'the OS read-deny sandbox is only available on macOS'
        case 'sandbox-exec-missing':
            return 'the OS read-deny sandbox (sandbox-exec) is not present on this machine'
        case 'backend-self-sandboxes':
            return "this backend applies its own OS sandbox, which can't be nested inside another one"
    }
}

/** Escape a path for a Seatbelt profile string literal: backslash first (so a literal backslash in
 *  a later quote-escape isn't double-escaped), then the double quote. The profile language is a
 *  Scheme-like S-expression grammar with C-style string escapes. */
function seatbeltQuote(path: string): string {
    return `"${path.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

const subpath = (p: string) => `(subpath ${seatbeltQuote(p)})`
const literal = (p: string) => `(literal ${seatbeltQuote(p)})`
const prefix = (p: string) => `(prefix ${seatbeltQuote(p)})`

/** `text` for a Seatbelt regex, in either case when `anyCase`. A path that does not exist yet is matched
 *  as the caller spelled it, and the disk folds case, so `.MODS` would otherwise become `.mods`. */
const pattern = (text: string, anyCase = false) =>
    text.replace(/[.^$*+?()[\]{}|\\]/g, '\\$&').replace(anyCase ? /[a-z]/gi : /$^/, c => `[${c.toLowerCase()}${c.toUpperCase()}]`)
const regex = (source: string) => `(regex ${seatbeltQuote(source)})`

/** How many path rules share one table. Seatbelt keeps the paths of neighbouring rules with one verdict in
 *  a table of at most 64 KiB, about 1,700 long paths, and refuses a profile that needs more. A rule with
 *  the other verdict starts the next table. */
const PATHS_PER_TABLE = 100

/** One `(deny <ops> <path>)` per path, in as many tables as it takes. */
function denyEach(ops: string, paths: string[], filter: (p: string) => string): string[] {
    return paths.flatMap((p, i) => [
        ...(i > 0 && i % PATHS_PER_TABLE === 0 ? [`(allow ${ops} ${literal(`/nonexistent/${i}`)})`] : []),
        `(deny ${ops} ${filter(p)})`,
    ])
}

/** Writing in every form. Creating is named because the profile has rules for that operation alone, and
 *  Seatbelt prefers a rule naming an operation to a later one naming its whole class. */
const WRITE = 'file-write* file-write-create'

/** Everything denied but what `r` lists. Rule order is load-bearing: the last matching rule wins. */
function reachRules(r: AgentReach): string[] {
    const all = (filter: (p: string) => string, paths: string[]) => paths.map(filter).join(' ')
    const closed = all(prefix, r.closed)
    const inVault = (p: string) => p.startsWith(`${r.folders[0]}/`)
    const rule = (verdict: string, ops: string, filters: string) => (filters ? [`(${verdict} ${ops} ${filters})`] : [])
    return [
        '(deny file-write* file-link)',
        `(allow file-write* ${subpath('/dev')})`,
        ...rule('allow', 'file-write*', all(subpath, r.folders)),
        // Only between its own temp and cache, for package managers: git and the rest copy or rename
        // instead, and no file of the vault, hidden or not, can then be linked to another name.
        ...rule('allow', 'file-link', all(subpath, r.folders.slice(1))),
        ...rule('deny', 'file-write*', closed),
        ...rule('allow', 'file-write*', [all(subpath, r.state), all(prefix, [...r.stateFiles, ...r.once])].filter(Boolean).join(' ')),
        ...rule('allow', 'file-write-mode', all(literal, r.modeOnly)),
        // A program outside the sandbox that uses the same state would follow a link left in it.
        '(deny file-write-create (vnode-type SYMLINK))',
        ...rule('allow', 'file-write-create', all(subpath, r.folders)),
        ...rule('deny', 'file-write-create', closed),
        // State kept inside the vault, which the two rules above closed again.
        ...rule('allow', 'file-write-create', [all(subpath, r.state.filter(inVault)), all(prefix, [...r.stateFiles, ...r.once].filter(inVault))].filter(Boolean).join(' ')),
        '(deny user-preference-write)',
        '(deny network-outbound)',
        // `*`, not `localhost`: a `localhost` rule does not cover the IPv4-mapped ::ffff:127.0.0.1.
        ...rule('allow', 'network-outbound', r.ports.map(p => `(remote ip "*:${p}")`).join(' ')),
        ...rule('allow', 'network-outbound', all(subpath, r.sockets)),
    ]
}

/** A vault has rule files and programs of its own, which the daemon and the app read whenever they open
 *  it. Nothing can be made under those names where a folder could be moved into a vault from, so a tree
 *  holding them cannot be built and carried in. `bases` are regex starts that end where a name may begin. */
function nameRules(bases: string[]): string[] {
    const at = (name: string, end: string) => bases.map(b => regex(`${b}${pattern(name, true)}${end}`)).join(' ')
    return [
        `(deny ${WRITE} ${['.settings', '.mods', '.daemon/processes'].map(n => at(n, '(/|$)')).join(' ')})`,
        `(deny file-write-create file-write-unlink ${at('.daemon', '$')})`,
    ]
}

/** {@link nameRules} for every place the process may write. The vault's own top level keeps the rules it
 *  has; below it, and everywhere else from the top, the names are closed. The state of the agent itself
 *  holds none of them. */
function nestedNameRules(r: AgentReach): string[] {
    const folder = (p: string) => `^${pattern(p)}/(.+/)?`
    // A state file and what starts with its name, or a path a first run makes by its start.
    const named = (p: string) => (p.endsWith('/') ? `^${pattern(p)}(.+/)?` : `^${pattern(p)}[^/]*/(.+/)?`)
    return nameRules([
        `^${pattern(r.folders[0]!)}/.+/`,
        ...[...r.folders.slice(1), ...r.state].map(folder),
        ...[...r.stateFiles, ...r.once].map(named),
    ])
}

/** What a profile holds besides the hidden paths. */
export interface ProfileLimits {
    /** What the process may write and connect to. */
    reach: AgentReach
    /** Paths it may read and never write, move or link, inside what `reach` opens. */
    writeProtected: string[]
    /** The hidden paths that are files, for a rule that is cheaper to load than a folder's. */
    files: ReadonlySet<string>
}

/**
 * PURE. The Seatbelt profile that keeps `denyPaths` unreadable: `(allow default)` and one rule per path.
 * Without `limits` the process may write and connect anywhere else.
 *
 * `subpath` covers a folder and everything in it, and for a file it means the file alone, so any path can
 * go in without being classified. `limits.files` names the ones known to be files: a `literal` rule does
 * the same for them and loads in about half the time.
 *
 * Deduplicates and sorts its input first so the same logical deny set always produces byte-identical
 * profile text regardless of the caller's array order, which is what lets
 * {@link materializeSandboxProfile} reuse a file by its content.
 */
export function buildSeatbeltProfile(denyPaths: string[], profileFolder?: string, limits?: ProfileLimits): string {
    const unique = Array.from(new Set(denyPaths)).sort()
    const reach = limits?.reach
    const roots = reach ? [...reach.folders, ...reach.state, ...reach.stateFiles] : []
    const within = (p: string, root: string) => p === root || p.startsWith(`${root}/`)
    const rootOf = (p: string) => roots.find(r => within(p, r))
    // Outside `reach` nothing can be written in the first place.
    const readOnly = Array.from(new Set(limits?.writeProtected ?? [])).filter(p => rootOf(p)).sort()
    // A path rule stops matching once the file sits at another path, so a denied path must not move:
    // neither itself (file-write*), nor through a hard link, nor by renaming a folder above it.
    // The profile's own folder is held the same way: moving a folder above it would let a later spawn
    // read a file the agent placed at the same path.
    const ancestors = new Set<string>(reach ? [...reach.folders, ...reach.state] : [])
    const held = [...unique, ...readOnly]
    if (profileFolder) held.push(join(profileFolder, 'x'))
    for (const p of held)
        for (let d = dirname(p); d !== dirname(d) && (!reach || rootOf(d)); d = dirname(d)) ancestors.add(d)
    const files = unique.filter(p => limits?.files.has(p))
    const folders = unique.filter(p => !limits?.files.has(p))
    const lines = [
        '(version 1)',
        '(allow default)',
        ...(reach ? reachRules(reach) : []),
        ...denyEach(reach ? `file-read* ${WRITE}` : 'file-read* file-write* file-link', folders, subpath),
        ...denyEach('file-read* file-write*', files, literal),
        ...readOnly.map(p => {
            const root = rootOf(p)!
            return `(deny ${WRITE} ${regex(`^${pattern(root)}${pattern(p.slice(root.length), true)}(/|$)`)})`
        }),
        ...(reach ? nestedNameRules(reach) : []),
        ...denyEach('file-write-unlink', Array.from(ancestors).sort(), literal),
        ...(profileFolder
            ? [`(deny ${reach ? WRITE : 'file-write*'} ${subpath(profileFolder)})`]
            : []),
        // A process started for the agent by launchd, LaunchServices or another app is outside this
        // profile, so the agent may not ask for one.
        '(deny job-creation)',
        '(deny lsopen)',
        '(deny appleevent-send)',
        // Spotlight answers a content query ("which files hold this word") from its index without opening
        // a file, so a hidden file's words can be confirmed by name or by word through `mdfind`.
        '(deny mach-lookup (global-name-prefix "com.apple.metadata.mds"))',
        '(deny process-exec (literal "/bin/launchctl"))',
    ]
    return `${lines.join('\n')}\n`
}

/**
 * PURE. The profile for a process in a vault that hides nothing, which keeps it from the places `shut` of other vaults and
 * from writing the files `kept`, and leaves all else as it is. A place must not move either, so no folder above one can be
 * renamed. `folder` holds the profile. What it starts through another program, such as `open`, is not held.
 */
export function buildShellProfile(shut: string[], kept: string[], folder: string): string {
    const closed = Array.from(new Set(shut)).sort()
    const readOnly = Array.from(new Set(kept)).sort()
    const ancestors = new Set<string>()
    for (const p of [...closed, ...readOnly, join(folder, 'x')]) for (let d = dirname(p); d !== dirname(d); d = dirname(d)) ancestors.add(d)
    return `${[
        '(version 1)',
        '(allow default)',
        ...denyEach('file-read* file-write* file-link', closed, subpath),
        // `git commit` asks whether the objects in there exist
        ...closed.filter(isNowStore).map(p => `(allow file-read-metadata ${subpath(p)})`),
        ...readOnly.map(p => `(deny file-write* file-link ${regex(`^${pattern(p, true)}(/|$)`)})`),
        ...denyEach('file-write-unlink', Array.from(ancestors).sort(), literal),
        `(deny file-write* ${subpath(folder)})`,
        // programs of the system that cannot run in a sandbox: `ps` runs as root, and `swift build` and the like start a
        // sandbox of their own with the other
        ...['/bin/ps', '/usr/bin/sandbox-exec'].map(p => `(allow process-exec (literal "${p}") (with no-sandbox))`),
    ].join('\n')}\n`
}

/** The env each profile's process is started with, by profile path. It names folders the profile opens,
 *  so it goes wherever the profile does. */
const profileEnv = new Map<string, string[]>()

/** From now on a process under the profile at `path` is started with `env`, each as `NAME=value`. */
export const setProfileEnv = (path: string, env: string[]): void => void profileEnv.set(path, env)

/** Keep the temp and cache folders of the process started under the profile at `path` until it has ended. */
export function keepProfileFolders(path: string, exited: Promise<unknown>): void {
    const own = profileFolders.get(path)
    if (own) keepWhileRunning(own, exited)
}

/** The temp and cache folder each profile opens, by profile path. */
const profileFolders = new Map<string, string[]>()

/** What each profile stands for, by profile path: its text without what is open only for a first run and what is
 *  no reason for another key. */
const profileKeys = new Map<string, string>()

/** The key of the profile at `path`. It is the same before and after an agent's first run, so a chat is
 *  not restarted for writing its own start-up files. */
export const profileKey = (path: string): string => profileKeys.get(path) ?? path

/**
 * PURE. Prefix a spawn argv with the `sandbox-exec -f <profile>` wrapper. Returns `argv` UNCHANGED
 * when `profilePath` is null — an unrestricted vault (nothing to deny) must never pay sandbox-exec's
 * spawn overhead or its exit-71 risk, and a caller with no profile (wrapper unavailable) must not
 * silently wrap with nothing, which would be indistinguishable from "protected" while doing nothing.
 * A profile made by {@link materializeSandboxProfile} also brings the env that points the process at the
 * temp and cache folders the profile opens.
 */
export function wrapArgv(
    argv: string[],
    profilePath: string | null,
    sandboxExecPath: string = SANDBOX_EXEC_PATH,
): string[] {
    if (!profilePath) return argv
    const env = profileEnv.get(profilePath)
    return [sandboxExecPath, '-f', profilePath, ...(env ? ['/usr/bin/env', ...env] : []), ...argv]
}

/** `<vault>/.daemon/tmp/sandbox` — where a materialized profile lives. Reused across turns whose deny set
 *  is byte-identical (content-addressed by {@link materializeSandboxProfile}); a vault whose
 *  restricted-note set keeps changing across turns accumulates one file per distinct set with no
 *  pruning here — small, static text files, and out of this module's scope to garbage-collect. */
function profileDir(vaultRoot: string): string {
    return join(vaultRoot, '.daemon', 'tmp', 'sandbox')
}

/**
 * Effectful: write a Seatbelt profile for `denyPaths` to a content-addressed file under
 * `<vaultRoot>/.daemon/tmp/sandbox/visibility-<hash>.sb`, mode 0600 (this profile's text is never sensitive
 * on its own — it names restricted paths, not their contents — but 0600 costs nothing and matches
 * the run-record's own posture). An unchanged deny set reuses the same file rather than rewriting
 * it turn after turn. Returns null when there is nothing to deny — the caller's signal that
 * {@link wrapArgv} should leave the spawn unwrapped.
 */
export async function materializeSandboxProfile(
    vaultRoot: string,
    denyPaths: string[],
    /** The env the agent will run with: it moves its state, and names the servers it talks to. */
    env: AgentEnv = process.env,
    /** Whose state the process may write. Without one it may write only the vault and its own temp. */
    backendId?: BackendId,
    /** Tells those of `denyPaths` that are closed and are no reason for another key: a chat is not restarted for one. */
    isUnkeyed: (path: string) => boolean = () => false,
): Promise<string | null> {
    if (denyPaths.length === 0) return null
    const dir = profileDir(vaultRoot)
    const home = env.HOME || homedir()
    await mkdir(dir, { recursive: true })
    const denied = [...denyPaths, ...helperSecretPaths(home, env, vaultRoot)].sort()
    const writeProtected = [
        ...vaultWriteProtectedPaths(vaultRoot),
        ...homeWriteProtectedPaths(home, env),
        ...homeLinksInto(home, vaultRoot),
    ]
    const keyed = denied.filter(p => !isUnkeyed(p))
    const { reach, env: own } = await resolveReach(backendId, vaultRoot, keyed.join('\0'), writeProtected, home, env)
    const files = new Set(denied.filter(isFile))
    const build = (r: AgentReach, paths = denied) => buildSeatbeltProfile(paths, realOr(dir), { reach: r, writeProtected, files })
    const profile = build(reach)
    const pathOf = (text: string) =>
        join(dir, `visibility-${createHash('sha256').update(text).digest('hex').slice(0, 16)}.sb`)
    const path = pathOf(profile)
    profileKeys.set(path, reach.once.length > 0 || keyed.length < denied.length ? pathOf(build({ ...reach, once: [] }, keyed)) : path)
    profileFolders.set(path, reach.folders.slice(1))
    profileEnv.set(path, Object.entries(own).map(([k, v]) => `${k}=${v}`))
    // The vault is writable by every agent, so the file is trusted only if its text is this profile.
    if ((await readFile(path, 'utf8').catch(() => null)) === profile) return path
    const tmp = `${path}.${process.pid}-${randomBytes(4).toString('hex')}`
    await writeFile(tmp, profile, { mode: 0o600 })
    await rename(tmp, path)
    return path
}

function isFile(path: string): boolean {
    try {
        return lstatSync(path).isFile()
    } catch {
        return false
    }
}
