// core/src/closedShell.ts
// The shell of a Claude session in a vault that hides nothing itself. Claude Code's own sandbox is off there: it would
// hold the network and every write to a list, and ask the person about the rest. Its shell is started through this
// script instead, which keeps what the other vaults of this computer hide shut and leaves all else as it is: no read or
// write of a hidden place, and no change of the files that decide what is hidden. The shell alone runs in it, so
// `bismuth_cli`, the hooks and Claude Code itself see the disk as they do without it.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { accessSync, chmodSync, constants, existsSync, globSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { claudeProjectDirs } from '@bismuth/memory'
import { buildShellProfile, SANDBOX_EXEC_PATH, setProfileEnv } from './agentBackends/sandboxWrapper'
import { writeFileAtomicSync } from './atomicWrite'
import { bismuthHome } from './bismuthHome'
import { copiesRoot } from './hiddenFreeCopy'
import { loadedSettings, type Settings, type SettingSource } from './claudeSettings'
import { closedWhole, foldedOfOthers, hidesAnything, leadsTo, OTHERS_SHUT, realOr, sandboxForms, secondNamesOfOthers, settingsOfOthers, shutPlacesOfOthers, storesOfOthers, strayCheckOf, vaultsThatHide, type DenyEntry } from './visibility'

type Env = Record<string, string | undefined>

/** How much of the settings of a session the closed places may be, twice: Linux allows 128 KB for one argument. */
const MOST_BYTES = 24 * 1024

/** Single-quoted for a POSIX shell. */
const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

const isWithin = (path: string, folder: string) => path === folder || path.startsWith(folder.endsWith('/') ? folder : `${folder}/`)
/** `paths` without those that are in another one. */
const outermost = (paths: string[]): string[] => {
    const all = Array.from(new Set(paths)).sort((a, b) => a.length - b.length)
    const kept = new Set<string>()
    const isIn = (p: string): boolean => kept.has(p) || (p !== dirname(p) && isIn(dirname(p)))
    for (const p of all) if (!isIn(p)) kept.add(p)
    return Array.from(kept)
}

/** The shell Claude Code would start by itself: the person's own when it is a bash or a zsh, or else one it finds. */
function shellOf(env: Env, platform: NodeJS.Platform): string | undefined {
    const canRun = (path: string) => {
        try {
            accessSync(path, constants.X_OK)
            return true
        } catch {
            return false
        }
    }
    const kinds = env.SHELL?.includes('bash') ? ['bash', 'zsh'] : platform === 'darwin' || env.SHELL?.includes('zsh') ? ['zsh', 'bash'] : ['bash', 'zsh']
    const found = kinds.flatMap(kind => ['/bin', '/usr/bin', '/usr/local/bin', '/opt/homebrew/bin'].map(dir => join(dir, kind)))
    // never a script of this module: a sandbox does not start in another one on macOS
    const isOwn = (path: string) => dirname(dirname(realOr(path))) === realOr(bismuthHome('shell'))
    return [env.CLAUDE_CODE_SHELL, env.SHELL, ...found].find((p): p is string => !!p && /^(bash|zsh)$/.test(basename(p)) && !isOwn(p) && canRun(p))
}

/** What `sandbox-exec` is started with. */
const macScript = (shell: string, profile: string) => `exec ${SANDBOX_EXEC_PATH} -f ${quote(profile)} ${quote(shell)} "$@"\n`

/** Files of the system's ssh settings that ssh takes only from root or from the person, and what each of them says. */
export function sshIncludes(from = '/etc/ssh/ssh_config'): Map<string, string> {
    const found = new Map<string, string>()
    const read = (file: string, isFirst = false) => {
        try {
            const at = realOr(file)
            if (found.has(at) || (!isFirst && statSync(at).uid !== 0)) return
            const text = readFileSync(at, 'utf8')
            if (!isFirst) found.set(at, text)
            for (const [, list] of text.matchAll(/^[ \t]*include[ \t]+(.+)$/gim))
                for (const pattern of list!.replace(/"/g, '').trim().split(/\s+/)) for (const next of globSync(resolve(dirname(from), pattern))) read(next)
        } catch {
            // one that cannot be read is no use to ssh either
        }
    }
    read(from, true)
    return found
}

export type LinuxPlaces = {
    /** What is shut, and what may be read and not written. */
    shut: string[]
    kept: string[]
    /** The folder of the scripts. */
    folder: string
    /** The vaults, the folders of their chats, that of Bismuth and that of the vault copies that those places are in. */
    tops: string[]
    /** Files to have in place of others, by the path of the other. */
    instead?: Map<string, string>
    isRoot?: boolean
}

/** How many places `bwrap` is given itself. It reads the list of all mounts for each, so the time grows with their square:
 *  0.06 s for 200, 2.5 s for 2,000. {@link linuxManyScripts} takes 0.5 s for 3,000 in one folder, 3 s for as many folders. */
const FEW = 200

/** What the scripts for Linux go by: what is shut, what is read alone, the folders on the way, the deepest first, and those
 *  around all of these, the outermost last. */
function mountsFor({ shut, kept, folder, tops }: LinuxPlaces) {
    const closed = outermost(shut.map(leadsTo))
    const readOnly = Array.from(new Set([...kept.map(leadsTo), folder]))
    const real = tops.map(leadsTo)
    const above = new Set<string>()
    for (const p of [...closed, ...readOnly]) for (let d = dirname(p); !above.has(d) && real.some(t => isWithin(d, t)); d = dirname(d)) above.add(d)
    const around = new Set<string>()
    for (const t of [...real, ...closed, ...readOnly]) for (let d = dirname(t); d !== dirname(d) && !around.has(d); d = dirname(d)) if (!above.has(d)) around.add(d)
    const deepest = (folders: Set<string>) => Array.from(folders).sort((a, b) => b.length - a.length)
    return { closed, readOnly, ways: deepest(above), around: deepest(around) }
}
/** Tells in a script of a folder that is locked: what is in it cannot be told, and a command could unlock it. Nobody can
 *  read in it, so it is shut whole. */
const isLocked = (p: string) => `[ -d ${quote(p)} ] && [ ! -x ${quote(p)} ]`
const putArgs = (p: string, test: string, options: string) => `[ ${test} ${quote(p)} ] && set -- ${options} "$@"`
// root starts it with no user namespace, and could take the mounts away
const ROOT_DROPS = 'set -- --cap-drop CAP_SYS_ADMIN --cap-drop CAP_SYS_PTRACE "$@"'
const readAlone = (readOnly: string[]) => readOnly.map(p => putArgs(p, '-e', `--ro-bind ${quote(p)} ${quote(p)}`))
const inPlace = (instead: Map<string, string>) => Array.from(instead, ([p, by]) => putArgs(p, '-f', `--ro-bind ${quote(by)} ${quote(p)}`))

/**
 * What `bwrap` is started with: the whole disk as it is, with an empty folder or an empty file over each place that is
 * shut and each kept one to be read alone. Whether a place is there is asked at each command. The folders on the way, from
 * the one of `tops` down, are mounts of their own, since a folder that is one cannot be renamed to read what is in it under
 * another name. A file moves between mounts by a copy alone, so the folders above are none. The arguments are put together
 * from the last to the first.
 */
export function linuxScript(shell: string, bwrap: string, places: LinuxPlaces): string {
    const { closed, readOnly, ways, around } = mountsFor(places)
    const shutFolder = (p: string) => `--tmpfs ${quote(p)} --remount-ro ${quote(p)}`
    return [
        `set -- -- ${quote(shell)} "$@"`,
        ...(places.isRoot ? [ROOT_DROPS] : []),
        ...inPlace(places.instead ?? new Map()),
        ...closed.map(p => `${putArgs(p, '-d', shutFolder(p))} || { ${putArgs(p, '-e', `--ro-bind /dev/null ${quote(p)}`)}; }`),
        ...readAlone(readOnly),
        ...ways.map(p => `if ${isLocked(p)}; then set -- ${shutFolder(p)} "$@"; else ${putArgs(p, '-d', `--bind ${quote(p)} ${quote(p)}`)}; fi`),
        ...around.map(p => `${isLocked(p)} && set -- ${shutFolder(p)} "$@"`),
        `exec ${quote(bwrap)} --dev-bind / / "$@"`,
        '',
    ].join('\n')
}

/** `path` as a line of `/etc/fstab` has it. */
const inTable = (path: string) => path.replace(/[ \t\n\\]/g, c => `\\${c.charCodeAt(0).toString(8).padStart(3, '0')}`)

/**
 * {@link linuxScript} for very many places, as two scripts. `first` starts `inner`, which is saved at a path of its own, in
 * a sandbox where it may mount. There one `mount` takes all places from a table, and a second sandbox around the shell has
 * no right to undo them. A mount that fails ends the command.
 */
export function linuxManyScripts(shell: string, bwrap: string, mount: string, places: LinuxPlaces, ids = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 }) {
    const { closed, readOnly, ways, around } = mountsFor(places)
    // a mount of `/dev/null` that may be neither read nor written, which each of its copies keeps to
    const nothing = join(places.folder, 'nothing')
    // `mount` reads a table from a file alone. In memory it leaves nothing behind, and no full disk cuts it
    const tables = join(places.folder, 'tables')
    const table = quote(join(tables, 'fstab'))
    const row = (from: string, at: string, rest: string) => `printf '%s\\n' ${quote(`${from} ${inTable(at)} ${rest} 0 0`)} || exit 1`
    const shutFolder = (p: string) => row('tmpfs', p, 'tmpfs ro')
    const inner = [
        'bismuth_table() {',
        ...around.toReversed().map(p => `if ${isLocked(p)}; then ${shutFolder(p)}; fi`),
        ...ways.toReversed().map(p => `if ${isLocked(p)}; then ${shutFolder(p)}; elif [ -d ${quote(p)} ]; then ${row(inTable(p), p, 'none rbind')}; fi`),
        ...closed.map(p => `if [ -d ${quote(p)} ]; then ${shutFolder(p)}; elif [ -e ${quote(p)} ]; then ${row(inTable(nothing), p, 'none bind')}; fi`),
        '}',
        `bismuth_mount() { (bismuth_table > ${table}) && ${quote(mount)} -a -T ${table} >&2 < /dev/null; }`,
        // a file may be deleted while the table is read
        'bismuth_mount 2> /dev/null || bismuth_mount 2> /dev/null || bismuth_mount || exit 125',
        `rm -f ${table}`,
        `set -- -- ${quote(shell)} "$@"`,
        ...(places.isRoot ? [ROOT_DROPS] : [`set -- --unshare-user --uid ${ids.uid} --gid ${ids.gid} "$@"`]),
        ...inPlace(places.instead ?? new Map()),
        ...readAlone(readOnly),
        `exec ${quote(bwrap)} --dev-bind / / "$@"`,
        '',
    ].join('\n')
    const rights = places.isRoot ? '' : ' --unshare-user --uid 0 --gid 0 --cap-add CAP_SYS_ADMIN --cap-add CAP_SETFCAP'
    return { inner, nothing, tables, first: (at: string) => `exec ${quote(bwrap)} --dev-bind / / --ro-bind /dev/null ${quote(nothing)} --tmpfs ${quote(tables)}${rights} -- /bin/sh ${quote(at)} "$@"\n` }
}

/** Ends with 42 where a file that anyone may read can be read, and nothing in the other arguments can: not a line of a
 *  file, not a name in a folder. A pipe is passed by, since reading one may never end. */
const PROBE =
    'read -r x < "$1" || [ -n "$x" ] || exit 8; shift; ' +
    'for p do x=; if [ -d "$p" ]; then for f in "$p"/* "$p"/.[!.]*; do [ -e "$f" ] && exit 9; done; ' +
    'elif [ -f "$p" ]; then { IFS= read -r x < "$p"; } 2>/dev/null && exit 9; [ -n "$x" ] && exit 9; fi; done; exit 42'
const HELD = 42
/** How many paths one try takes, and how many bytes of them: `bwrap` takes 9,000 arguments, and a command line on macOS holds 1 MB. */
const MOST_TRIED = { paths: 4_000, bytes: 500_000 }

/** The scripts that held when they were tried, each with the places it was tried on. */
const proven = new Set<string>()

/** Tries every place in `shut` through the script at `path`, which is the file that has to stay readable. */
function holds(path: string, shut: string[], env: Env): boolean {
    const key = createHash('sha256').update([path, ...shut.filter(p => existsSync(p))].join('\0')).digest('hex')
    if (proven.has(key)) return true
    const parts: string[][] = [[]]
    let size = 0
    for (const p of shut) {
        size += Buffer.byteLength(p) + 1
        if (size > MOST_TRIED.bytes || parts.at(-1)!.length === MOST_TRIED.paths) {
            parts.push([])
            size = Buffer.byteLength(p) + 1
        }
        parts.at(-1)!.push(p)
    }
    const isHeld = parts.every(part => spawnSync(path, ['-c', 'exec /bin/sh "$@"', 'sh', '-c', PROBE, 'sh', path, ...part], { env: env as NodeJS.ProcessEnv, stdio: 'ignore', timeout: 15_000 }).status === HELD)
    if (isHeld) proven.add(key)
    return isHeld
}

/** The path of the file `name` in `folder`, which has `text` from now on. */
function put(folder: string, name: string, text: string, mode: number): string {
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    const at = join(folder, name)
    let had: string | undefined
    try {
        had = readFileSync(at, 'utf8')
    } catch {
        // not there yet
    }
    if (had !== text) writeFileAtomicSync(at, text, { mode })
    if ((statSync(at).mode & 0o777) !== mode) chmodSync(at, mode)
    return at
}

/** Where the scripts and profiles are, which no shell started by one may change, those of sessions in other vaults included. */
function shellHome(): string {
    const home = bismuthHome('shell')
    mkdirSync(home, { recursive: true, mode: 0o700 })
    return home
}
const folderFor = (text: string) => join(realOr(shellHome()), createHash('sha256').update(text).digest('hex').slice(0, 16))

/** The value of {@link OTHERS_SHUT}. */
const marker = (entries: DenyEntry[]) => ['1', ...secondNamesOfOthers(entries)].join(' ')

/** The profile for an agent on macOS that is no Claude session and runs whole under it, in a vault that hides nothing:
 *  kept from what the other vaults hide, for `entries` of `withOtherVaults`. `key` is the same for one that differs in the
 *  copies of no vault alone (hiddenFreeCopy.ts). Undefined when they hide nothing. */
export function profileForOthers(entries: DenyEntry[]): { path: string; key: string; shut: string[] } | undefined {
    const shut = shutPlacesOfOthers(entries)
    const kept = settingsOfOthers(entries)
    if (shut.length + kept.length === 0) return undefined
    const text = buildShellProfile(shut, kept, realOr(shellHome()))
    const path = put(folderFor(text), 'profile.sb', text, 0o600)
    setProfileEnv(path, [`${OTHERS_SHUT}=${marker(entries)}`])
    const isStray = strayCheckOf(entries)
    return { path, key: join(folderFor(buildShellProfile(shut.filter(p => !isStray(p)), kept, realOr(shellHome()))), 'profile.sb'), shut }
}

export type ClosedShellOptions = {
    /** The environment the session starts with. */
    env?: Env
    /** The Claude Code settings the session loads. */
    sources?: readonly SettingSource[]
    platform?: NodeJS.Platform
    /** For tests: `bwrap`, or null where there is none. */
    bwrap?: string | null
}

/** What a Claude session is started with so that its shell is held: variables, and settings that win over the person's own. */
export type ClosedShell = { env: Record<string, string>; settings: { env?: Record<string, string>; sandbox?: Record<string, unknown> } }

/** Whether the settings turn Claude Code's own sandbox on: those of a company first, then the last that says anything. */
function hasOwnSandbox(settings: Settings[], fromPerson: number): boolean {
    const at = settings.length - fromPerson
    return [...settings.slice(0, at), ...settings.slice(at).reverse()].find(s => s.sandbox?.enabled !== undefined)?.sandbox?.enabled === true
}

/**
 * What a Claude session in `vaultRoot` needs so that its shell keeps out of what the other vaults hide. `entries` are of
 * `withOtherVaults`. Undefined when no other vault hides anything, when the vault hides something itself, and where no
 * sandbox starts or one does not hold: what another vault hides is no reason to do without a shell here, and the
 * file tools go by the rules. Where the settings turn on Claude Code's sandbox, that one gets the same places.
 */
export function closedShell(entries: DenyEntry[], vaultRoot: string, { env = process.env, sources, platform = process.platform, bwrap = Bun.which('bwrap', { PATH: env.PATH ?? '' }) }: ClosedShellOptions = {}): ClosedShell | undefined {
    if (hidesAnything(entries)) return undefined
    const shut = shutPlacesOfOthers(entries)
    const kept = settingsOfOthers(entries)
    if (shut.length + kept.length === 0) return undefined
    const isMac = platform === 'darwin'
    const settings = loadedSettings(vaultRoot, sources)
    if (hasOwnSandbox(settings, sources?.length ?? 3)) {
        const there = (paths: string[]) => sandboxForms(isMac ? paths : paths.filter(p => existsSync(p)))
        // it goes in one argument with the rules of the session, so where that is too much, folders are closed in place of
        // many files, and then those vaults whole
        const fits = (paths: string[]) => Buffer.byteLength(JSON.stringify(paths)) <= MOST_BYTES
        const stores = storesOfOthers(entries)
        const choices = [shut, [...foldedOfOthers(entries), ...stores]].map(there)
        const roots = vaultsThatHide(entries).map(realOr)
        const outside = shut.filter(p => !roots.some(r => isWithin(p, r)))
        const places = choices.find(fits) ?? there([...roots.flatMap(r => closedWhole(r, realOr(vaultRoot))), ...outside, ...stores])
        return { env: {}, settings: { sandbox: { filesystem: { denyRead: places, denyWrite: [...places, ...there(kept)] } } } }
    }
    // started from such a shell itself, which holds all that it starts: there no script can be written
    if (env[OTHERS_SHUT]) return undefined
    if (!isMac && !(platform === 'linux' && bwrap)) return undefined
    // a variable that the settings name wins over the one the session is started with
    const shell = shellOf({ ...env, ...Object.assign({}, ...settings.map(s => s.env ?? {})) }, platform)
    if (!shell) return undefined

    const start = `#!/bin/sh\nexport ${OTHERS_SHUT}=${quote(marker(entries))}\nunset CLAUDE_CODE_SHELL\n`
    const home = realOr(shellHome())
    /** The script with this text, once it was tried. */
    const tried = (body: string): string | undefined => {
        const script = put(folderFor(start + body), basename(shell), start + body, 0o700)
        return holds(script, shut, env) ? script : undefined
    }
    const forMac = () => {
        const profile = buildShellProfile(shut, kept, home)
        return tried(macScript(shell, put(folderFor(profile), 'profile.sb', profile, 0o600)))
    }
    const forLinux = () => {
        // in a sandbox that a user starts, the files of root are nobody's
        const isRoot = process.getuid?.() === 0
        const instead = new Map(isRoot ? [] : Array.from(sshIncludes(), ([p, text]) => [p, put(folderFor(text), basename(p), text, 0o600)] as const))
        const places = { shut, kept, folder: home, tops: [...vaultsThatHide(entries).flatMap(v => [v, ...claudeProjectDirs([v, realOr(v)])]), bismuthHome(), copiesRoot()], instead, isRoot }
        const one = () => tried(linuxScript(shell, bwrap!, places))
        const mount = Bun.which('mount', { PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/run/current-system/sw/bin' })
        if (shut.length <= FEW || !mount) return one()
        const { inner, nothing, tables, first } = linuxManyScripts(shell, bwrap!, mount, places)
        put(dirname(nothing), basename(nothing), '', 0o600)
        mkdirSync(tables, { recursive: true, mode: 0o700 })
        // some systems let no sandbox start in another one
        return tried(first(put(folderFor(inner), 'mounts.sh', inner, 0o600))) ?? one()
    }
    const script = isMac ? forMac() : forLinux()
    if (!script) {
        console.warn('[visibility] the shell of this session can read what other vaults hide: the sandbox for it did not start or did not hold')
        return undefined
    }
    return { env: { CLAUDE_CODE_SHELL: script }, settings: { env: { CLAUDE_CODE_SHELL: script } } }
}
