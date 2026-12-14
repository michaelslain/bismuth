import { bismuthHome } from './bismuthHome'
import { homedir } from 'node:os'
import { join, win32 } from 'node:path'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { spawn as nodeSpawn } from 'node:child_process'
import type { SpawnedProcess, SpawnOptions } from '@anthropic-ai/claude-agent-sdk'

// Where Bismuth's one-click "free agent" puts the opencode binary it downloads (core/src/freeAgent.ts).
// Appended LAST to claudeLookupPath, so a user's own install always wins over the managed copy.
export const FREE_AGENT_BIN_DIR = bismuthHome('agents', 'bin')
// Where the app installs the bismuth CLI and MCP binaries (core/src/bismuthInstall.ts).
export const BISMUTH_BIN_DIR = bismuthHome('bin')
// Agent CLIs that ship inside a desktop app instead of on PATH, searched after every PATH-style dir
// so a CLI the user installed (npm, Homebrew, the claude installer) wins over a bundled copy:
//  - the ChatGPT app bundles `codex` (a launcher script beside its own CodexCLI.app);
//  - the Claude app downloads a native macOS Claude Code to
//    `~/Library/Application Support/Claude/claude-code/<version>/<hash>/claude.app/Contents/MacOS/claude`,
//    marking a finished download with a `.verified` file beside `claude.app`. Newest version first.
//    (Its sibling `claude-code-vm/` holds a Linux build for the app's VM and is never searched.)
export function appBundledBinDirs(home: string = homedir()): string[] {
    const dirs = ['/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin']
    const root = join(home, 'Library', 'Application Support', 'Claude', 'claude-code')
    let versions: string[] = []
    try {
        versions = readdirSync(root)
    } catch {
        return dirs
    }
    versions.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
    for (const v of versions) {
        let builds: string[] = []
        try {
            builds = readdirSync(join(root, v))
        } catch {
            continue
        }
        for (const b of builds) {
            const macos = join(root, v, b, 'claude.app', 'Contents', 'MacOS')
            if (existsSync(join(root, v, b, '.verified')) && existsSync(join(macos, 'claude')))
                dirs.push(macos)
        }
    }
    return dirs
}

// nvm installs node — and globally-installed CLIs like `claude` (`npm i -g
// @anthropic-ai/claude-code`) — under $NVM_DIR/versions/node/<version>/bin, a dir a
// Homebrew/launchd PATH never sees. Return those bin dirs so `claude` resolves when
// installed via nvm. The default-alias version is preferred; the rest follow (newest
// first) as a fallback. Best-effort + defensive: any fs hiccup yields [].
export function nvmBinPaths(
    env: Record<string, string | undefined> = process.env,
): string[] {
    const nvmDir = env.NVM_DIR || join(homedir(), '.nvm')
    const versionsDir = join(nvmDir, 'versions', 'node')
    let versions: string[]
    try {
        versions = readdirSync(versionsDir)
    } catch {
        return []
    }
    // Newest first, numeric-aware so v20 sorts above v8 (lexicographic would invert that).
    versions.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))

    // Prefer the user's default-alias version when it maps to an installed dir. The alias
    // file stores the version without the `v` prefix the dir carries (e.g. "18.16.0" →
    // "v18.16.0"); implicit aliases like "node"/"stable" don't match a dir and fall through
    // to the newest-first ordering below.
    let preferred: string | undefined
    try {
        const alias = readFileSync(
            join(nvmDir, 'alias', 'default'),
            'utf8',
        ).trim()
        preferred = versions.find(v => v === alias || v === `v${alias}`)
    } catch {}

    const ordered = preferred
        ? [preferred, ...versions.filter(v => v !== preferred)]
        : versions
    return ordered.map(v => join(versionsDir, v, 'bin')).filter(existsSync)
}

// PATH augmented with common install dirs so `claude` resolves even from a minimal
// GUI-app PATH — a Finder-launched bundle's sidecar inherits only
// /usr/bin:/bin:/usr/sbin:/sbin from launchd (verified against a real launchd GUI-domain
// job: `launchctl bootstrap gui/<uid>` with a plist that dumps `env` — it gets exactly
// USER/LOGNAME/HOME/SHELL/TMPDIR/SSH_AUTH_SOCK/XPC_* plus that minimal PATH, nothing from
// homebrew/bun/local/nvm). The base POSIX dirs are appended UNCONDITIONALLY (not just
// relied on via `env.PATH`) — BUG #8 (4th bounce): reproduced a case where `env.PATH` was
// completely empty/undefined, which used to produce a PATH with ONLY the augmentation
// dirs and no `/usr/bin` at all; `claude` shells out to `/usr/bin/security` (see
// claudeSpawnEnv below) via a bare command name in at least one internal path, and
// without `/usr/bin` on PATH that lookup fails, surfacing as "Not logged in" even though
// $USER/$HOME were both correct. Cheap insurance: duplicates in PATH are harmless.
export function claudeLookupPath(
    env: Record<string, string | undefined> = process.env,
    platform: NodeJS.Platform = process.platform,
): string {
    // Windows separates PATH entries with `;` (a `:` is the drive letter's) and may spell the
    // variable `Path`.
    const sep = platform === 'win32' ? ';' : ':'
    const base = platform === 'win32' ? (env.PATH ?? env.Path) : env.PATH
    return [base, ...installBinDirs(env, platform)].filter(Boolean).join(sep)
}

// The install dirs claudeLookupPath appends after the caller's PATH, in search order: Homebrew,
// /usr/local, bun, ~/.local, the bismuth CLI's own dir (so a shell an agent runs from here resolves
// a bare `bismuth` even when no PATH symlink was installed), nvm, the base POSIX dirs, agent CLIs
// bundled in desktop apps, and the free agent's managed copy last. The daemon appends the same list
// to the PATH it hands its sessions and cron workers (daemon/src/lib/childEnv.ts).
export function installBinDirs(
    env: Record<string, string | undefined> = process.env,
    platform: NodeJS.Platform = process.platform,
): string[] {
    // Windows: no Homebrew or POSIX dirs; npm's global bin (where `claude.cmd`/`codex.cmd` land) and
    // the per-user dirs the installers use.
    if (platform === 'win32')
        return [
            join(homedir(), '.bun', 'bin'),
            join(homedir(), '.local', 'bin'),
            ...(env.APPDATA ? [join(env.APPDATA, 'npm')] : []),
            ...(env.LOCALAPPDATA ? [join(env.LOCALAPPDATA, 'Programs', 'claude')] : []),
            BISMUTH_BIN_DIR,
            FREE_AGENT_BIN_DIR,
        ]
    return [
        '/opt/homebrew/bin',
        '/usr/local/bin',
        join(homedir(), '.bun', 'bin'),
        join(homedir(), '.local', 'bin'),
        BISMUTH_BIN_DIR,
        ...nvmBinPaths(env),
        '/usr/bin',
        '/bin',
        '/usr/sbin',
        '/sbin',
        ...appBundledBinDirs(),
        FREE_AGENT_BIN_DIR,
    ]
}

// Resolve any binary by name against the augmented PATH (see claudeLookupPath), or null when not
// found. Shared by every agent-CLI detector (core/src/agentBackends/mcpRegistrars.ts) so they all
// see the same nvm/homebrew/launchd-minimal-PATH augmentation `whichClaude` already needed.
export function whichBinary(name: string): string | null {
    return Bun.which(name, { PATH: claudeLookupPath() })
}

/** What `agentSpawn` reads from the machine; injectable so the Windows branches test anywhere. */
export interface AgentSpawnDeps {
    /** The start of a text file (a shim, a script's shebang line), or null when unreadable. */
    readText(path: string): string | null
    exists(path: string): boolean
    /** `node` on the lookup PATH, or null. */
    whichNode(): string | null
}

const defaultSpawnDeps: AgentSpawnDeps = {
    readText(path) {
        try {
            return readFileSync(path).subarray(0, 8192).toString('utf8')
        } catch {
            return null
        }
    },
    exists: existsSync,
    whichNode: () => whichBinary('node'),
}

/** The program an npm cmd-shim runs, found without cmd.exe. A shim ends in
 *  `"%dp0%\<path>" %*` (older ones `"%~dp0\<path>"`); the path is resolved against the shim's folder
 *  and must exist. A `.exe` runs as is. A `.js`/`.cjs`/`.mjs` file, or an extension-less one whose
 *  first line is a node shebang, runs under node (`node.exe` beside the shim, else the one on PATH).
 *  Null when the shim is not of that shape, so the caller falls back to cmd.exe. */
function shimCommand(bin: string, deps: AgentSpawnDeps): string[] | null {
    const text = deps.readText(bin)
    if (text === null) return null
    const found = [...text.matchAll(/"%(?:~dp0|dp0%)\\([^"%\r\n]+)"\s*%\*/g)]
    const rel = found[found.length - 1]?.[1]
    if (!rel) return null
    const target = win32.join(win32.dirname(bin), rel)
    if (!deps.exists(target)) return null
    if (/\.exe$/i.test(target)) return [target]
    const viaNode = () => {
        const beside = win32.join(win32.dirname(bin), 'node.exe')
        const node = deps.exists(beside) ? beside : deps.whichNode()
        return node ? [node, target] : null
    }
    if (/\.(js|cjs|mjs)$/i.test(target)) return viaNode()
    if (win32.extname(target) === '' && /^#!.*\bnode\b/.test(deps.readText(target)?.split(/\r?\n/, 1)[0] ?? ''))
        return viaNode()
    return null
}

/** One argument for a `cmd.exe /c <batch file>` line, escaped the way Rust's standard library does
 *  it: always quoted, `"` doubled, backslashes doubled where they stand before a quote or the end,
 *  and `%` written as `%%cd:~,%` so cmd never expands a variable. A line break or NUL cannot be
 *  carried through cmd at all, so it is an error. */
export function batchArg(arg: string): string {
    if (/[\r\n\0]/.test(arg)) throw new Error('an argument holds a line break or NUL, which cmd.exe cannot pass to a batch file')
    let out = '"'
    let backslashes = 0
    for (const ch of arg) {
        if (ch === '\\') {
            backslashes++
            out += ch
            continue
        }
        if (ch === '"') out += '\\'.repeat(backslashes) + '""'
        else if (ch === '%') out += '%%cd:~,%'
        else out += ch
        backslashes = 0
    }
    return `${out}${'\\'.repeat(backslashes)}"`
}

/** The argv to start an agent CLI found by `whichBinary`. npm installs agents on Windows as
 *  `<name>.cmd`, a batch file Bun cannot start as a program. Its shim is read and the program it
 *  names is started directly (`shimCommand`), so the arguments, a person's chat text among them,
 *  reach it untouched and no shell parses them. Only a shim of another shape, or a `.bat`, goes
 *  through `cmd.exe /e:ON /v:OFF /d /c` with every argument escaped by `batchArg`;
 *  `windowsVerbatimArguments` then keeps Bun from quoting that line again. Every other binary, and
 *  every other platform, is `[bin, ...args]` untouched (`options` is spread into `Bun.spawn`). */
export function agentSpawn(
    bin: string,
    args: string[],
    platform: NodeJS.Platform = process.platform,
    env: Record<string, string | undefined> = process.env,
    deps: AgentSpawnDeps = defaultSpawnDeps,
): { cmd: string[]; options: { windowsVerbatimArguments?: true } } {
    if (platform !== 'win32' || !/\.(cmd|bat)$/i.test(bin)) return { cmd: [bin, ...args], options: {} }
    const direct = shimCommand(bin, deps)
    if (direct) return { cmd: [...direct, ...args], options: {} }
    const line = [bin, ...args].map(batchArg).join(' ')
    return {
        cmd: [env.ComSpec || 'cmd.exe', '/e:ON', '/v:OFF', '/d', '/c', `"${line}"`],
        options: { windowsVerbatimArguments: true },
    }
}

/** The `spawnClaudeCodeProcess` option for an Agent SDK `query()`, to spread into its options:
 *  `...claudeSdkSpawnOption()`. The SDK starts any `pathToClaudeCodeExecutable` that is not a
 *  `.js`/`.mjs`/`.ts` file as the program itself, which cannot work for an npm `claude.cmd` on
 *  Windows, so there the process is started from `agentSpawn`'s argv (the shim's own target, or the
 *  escaped `cmd.exe` line) with the options the SDK's default spawn uses. On every other platform it
 *  is `{}`: the key is absent and the SDK spawns exactly as before. */
export function claudeSdkSpawnOption(
    platform: NodeJS.Platform = process.platform,
    spawnFn: typeof nodeSpawn = nodeSpawn,
    env: Record<string, string | undefined> = process.env,
    deps: AgentSpawnDeps = defaultSpawnDeps,
): { spawnClaudeCodeProcess?: (o: SpawnOptions) => SpawnedProcess } {
    if (platform !== 'win32') return {}
    return {
        spawnClaudeCodeProcess: o => {
            const s = agentSpawn(o.command, o.args, platform, env, deps)
            return spawnFn(s.cmd[0]!, s.cmd.slice(1), {
                cwd: o.cwd,
                env: o.env,
                signal: o.signal,
                stdio: ['pipe', 'pipe', 'ignore'],
                windowsHide: true,
                ...s.options,
            }) as unknown as SpawnedProcess
        },
    }
}

// Resolve the real `claude` binary against the augmented PATH, or null when not found.
export function whichClaude(): string | null {
    return whichBinary('claude')
}

// Real OS username, independent of $USER/$LOGNAME. node:os's `userInfo().username` looks robust
// (docs promise a getpwuid-style native lookup) but Bun's implementation of it ACTUALLY falls back
// to the literal string "unknown" once both env vars are absent (verified: Node's own userInfo()
// resolves the real name with zero env vars; Bun's does not) — so it can't be trusted here, of all
// places. `id -un` is a tiny, always-present macOS/Linux binary that reads the real account for the
// running UID regardless of environment (verified under a fully-stripped env). Spawned via its
// absolute path, so it needs no PATH either. Best-effort: any failure yields null (caller leaves
// USER/LOGNAME unset rather than poisoning them with a fake value).
function realUsername(): string | null {
    if (process.platform === 'win32') return null // no `id`; Windows names the user in USERNAME
    try {
        const r = Bun.spawnSync(['/usr/bin/id', '-un'])
        if (r.exitCode !== 0) return null
        const name = r.stdout.toString().trim()
        return name || null
    } catch {
        return null
    }
}

/**
 * The per-session markers a running Claude Code exports to its children. Every `claude` Bismuth
 * starts (a terminal tab, a chat, the daemon) is an independent session, so each is removed from
 * its env. A child marker in an interactive session turns transcript saving off. The first nine
 * are the list Claude Code itself deletes before starting an independent session (claude
 * v2.1.316); the rest point at the host session's process, messaging socket and effort dial.
 */
export const HOST_CLAUDE_SESSION_VARS = [
    'CLAUDECODE',
    'CLAUDE_CODE_SESSION_ID',
    'CLAUDE_CODE_CHILD_SESSION',
    'CLAUDE_CODE_SESSION_ATTENDED',
    'CLAUDE_CODE_CHROME_MCP_ORG_DENIED',
    'CLAUDE_CODE_EVAL_INTERVIEW_SESSION',
    'CLAUDE_CODE_BRIDGE_SESSION_ID',
    'CLAUDE_CODE_HOST_WORKTREE',
    'CLAUDE_CODE_HOST_WORKTREE_FENCE',
    'CLAUDE_CODE_MESSAGING_SOCKET',
    'CLAUDE_CODE_MESSAGING_TOKEN',
    'CLAUDE_CODE_ENTRYPOINT',
    'CLAUDE_CODE_EXECPATH',
    'CLAUDE_PID',
    'CLAUDE_EFFORT',
] as const

/** `env` without the host Claude Code session's markers (HOST_CLAUDE_SESSION_VARS). */
export function withoutHostClaudeSession(
    env: Record<string, string | undefined>,
): Record<string, string | undefined> {
    const out = { ...env }
    for (const k of HOST_CLAUDE_SESSION_VARS) delete out[k]
    return out
}

// BUG #8 (4th bounce) ROOT CAUSE: the spawned CHILD PROCESS needs a WORKING env to actually
// authenticate, not just a resolvable binary path. `claude` reads its Keychain-stored OAuth
// credentials via `security find-generic-password -a "$USER" -s "Claude Code-credentials" -w`
// (macOS) — reproduced directly, twice over:
//   1. With `$USER`/`$LOGNAME` unset, the lookup account resolves to "" and MISSES the item
//      (stored under the real username) — every call reports "Not logged in · Please run /login".
//   2. With `$USER` correct but `$PATH` lacking `/usr/bin` (see the empty-`env.PATH` case fixed in
//      claudeLookupPath above), the bare `security` shellout itself can't be found — SAME symptom.
// Both surface as a completely normal-looking `result` message (`is_error: true`, not a spawn
// crash) even though the user genuinely IS logged in — see consumeModelStream's `is_error` check
// in searchPrompt.ts for why that used to be silently swallowed into an empty `[]`. (A real
// launchd GUI-domain job — verified via `launchctl bootstrap gui/<uid>` — DOES get $USER/$LOGNAME/
// $HOME/a minimal $PATH; this is defense-in-depth for whatever narrower environment a given host
// process actually ends up with, not a claim that launchd itself omits them.) The Agent SDK's
// `env` option REPLACES the child's environment when set (never merged with `process.env`), so
// passing `env` at all means the caller owns building a COMPLETE one — this is that builder,
// reused by every `query()` call that spawns the user's own `claude` (searchPrompt.ts and
// chat.ts).
//
// `agentChannel`, when given, stamps `BISMUTH_AGENT_CHANNEL` into the returned env — the signal
// core/src/visibilityCliGate.ts's CLI-dispatch gate reads to tell an agent's own hand from the
// vault owner's. Every caller that spawns a CHAT backend (this is the shared builder for the
// codex/ACP chat drivers) passes `"chat"`; callers with no channel concept (searchPrompt.ts, and
// anything not spawning an agent that could itself invoke `bismuth`) simply omit it, unchanged from
// before this parameter existed.
export function claudeSpawnEnv(
    env: Record<string, string | undefined> = process.env,
    agentChannel?: 'chat' | 'daemon',
): Record<string, string | undefined> {
    const out: Record<string, string | undefined> = {
        ...withoutHostClaudeSession(env),
        PATH: claudeLookupPath(env),
        HOME: env.HOME || homedir(),
    }
    if (!out.USER || !out.LOGNAME) {
        const username = realUsername()
        if (username) {
            out.USER = out.USER || username
            out.LOGNAME = out.LOGNAME || username
        }
    }
    if (agentChannel) out.BISMUTH_AGENT_CHANNEL = agentChannel
    return out
}
