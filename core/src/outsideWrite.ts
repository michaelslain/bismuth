// core/src/outsideWrite.ts
// Where an agent's `bismuth` may write: in the vault. A link in the vault can lead anywhere on the disk, to a notes
// folder the person keeps elsewhere or to a file such as `~/.zshrc`, whose text runs outside every sandbox. An agent
// writes through such a link only where the person said yes. The person's own commands and the app are never checked:
// only a process that works for an agent calls `guardOutsideWrites`.
//
// The check throws before anything is written and never waits for an answer, since a writer may hold the note. The
// command ends, the person is asked, and on a yes the command runs again (cli/src/outsideWrite.ts).
import { lstatSync, readlinkSync, realpathSync, statSync } from 'node:fs'
import { dirname, join, parse, relative, resolve, sep } from 'node:path'
import { createError } from './error'
import { allowOnce, commandPrint, isAlwaysAllowed, takeOnce, type Command } from './outsideWriteStore'
import { toPosix } from './posixPath'

export type OutsideWrite = {
    /** The vault's real folder. */
    vault: string
    /** What was to be written, vault-relative. */
    path: string
    /** Where it would land, every link followed. */
    landing: string
    /** The link that leads there, vault-relative. */
    link: string
    /** Where that link leads: the folder it opens, or the file itself. */
    place: string
    /** Whether `place` is a folder. */
    folder: boolean
    /** The write takes the place of the entry at `path`, so a link there is not followed. */
    replaces: boolean
}

/** As many links as a system follows at the most. */
const MAX_LINKS = 64

const isGone = (e: unknown) => ['ENOENT', 'ENOTDIR', 'ENAMETOOLONG'].includes((e as NodeJS.ErrnoException)?.code ?? '')

/** What the link `path` holds, undefined for anything else. Throws when that cannot be told. */
function linkAt(path: string): string | undefined {
    try {
        return lstatSync(path).isSymbolicLink() ? readlinkSync(path) : undefined
    } catch (e) {
        if (isGone(e)) return undefined
        throw e
    }
}

/** `path`, which holds no link, as the disk spells it, whether or not all of it is there. */
function asSpelled(path: string): string {
    try {
        return realpathSync.native(path)
    } catch {
        const above = dirname(path)
        return above === path ? path : join(asSpelled(above), relative(above, path))
    }
}

/** Where `path` leads, links followed as the system does, a link to nothing included: a write there makes its target.
 *  Null for a loop. */
function follow(path: string): string | null {
    const root = (p: string) => parse(p).root
    let at = root(path)
    let names = path.slice(at.length).split(sep)
    let links = 0
    while (names.length > 0) {
        const [name, ...rest] = names as [string, ...string[]]
        names = rest
        if (name === '' || name === '.') continue
        if (name === '..') {
            at = dirname(at)
            continue
        }
        const next = join(at, name)
        const to = linkAt(next)
        if (to === undefined) {
            at = next
            continue
        }
        if (++links > MAX_LINKS) return null
        const target = to.replaceAll('/', sep)
        if (root(target)) at = root(target)
        names = [...target.slice(root(target).length).split(sep), ...rest]
    }
    return asSpelled(at)
}

const isWithin = (path: string, folder: string) => path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep)

/**
 * The way a write to `path` leaves `vault`, or null when it stays in it. `path` is absolute or relative to the vault,
 * and lies in the vault as it is written. Throws when it cannot be told where it leads.
 */
export function outsideWriteAt(vault: string, path: string, { replaces = false }: { replaces?: boolean } = {}): OutsideWrite | null {
    const root = resolve(vault)
    const abs = resolve(root, path)
    const real = follow(root)
    const names = relative(root, abs).split(sep)
    const last = replaces ? names.pop()! : undefined
    const folder = join(root, ...names)
    const to = follow(folder)
    if (real === null || to === null) throw createError('EINVAL', `"${toPosix(relative(root, abs))}" is a link that leads in a circle`, 409)
    const landing = last === undefined ? to : join(to, last)
    if (isWithin(landing, real)) return null
    // the last link on the way is the one that leads there
    let n = names.length
    while (n > 1 && linkAt(join(follow(join(root, ...names.slice(0, n - 1))) ?? root, names[n - 1]!)) === undefined) n--
    const link = join(root, ...names.slice(0, n))
    const place = follow(link) ?? landing
    return {
        vault: real,
        path: toPosix(relative(root, abs)),
        landing,
        link: toPosix(relative(root, link)),
        place,
        folder: place !== landing || statSync(place, { throwIfNoEntry: false })?.isDirectory() === true,
        replaces,
    }
}

type Guard = {
    /** Each vault this process works in, as it was named and as it really is. */
    roots: string[]
    /** Folders the command names as a vault that are none. */
    others: string[]
    /** The command this process runs, for a yes that was given to it alone. */
    command?: () => Command
    /** The landings the person said yes to for this command. */
    allowed: Set<string>
    /** Folders outside, checked as a whole, that this process fills. */
    filled: string[]
    /** The vaults whose list was asked what this run may reach. */
    asked: Set<string>
    blocked?: OutsideWrite
    /** What was let through to be written at once, in the vault or out of it. */
    passed: Set<string>
}

let guard: Guard | undefined

/** From here on, has every write of this process checked that names a path of one of `vaults`,
 *  and every write to one of `others` refused. `command` gives what this process
 *  was started to do; one that does many things has none, and no yes to one run counts for it. */
export function guardOutsideWrites({ vaults, others = [] }: { vaults: string[]; others?: string[] }, command?: () => Command): void {
    const spelled = (folders: string[]) => folders.flatMap(v => [resolve(v), follow(resolve(v)) ?? resolve(v)])
    const roots = spelled(vaults)
    // the inner one of two nested vaults comes first: a path belongs to the nearest
    guard = { roots: [...new Set(roots)].sort((a, b) => b.length - a.length), others: spelled(others), command, allowed: new Set(), filled: [], asked: new Set(), passed: new Set() }
}

function verdict(abs: string, replaces: boolean): OutsideWrite | null {
    const path = resolve(abs)
    const root = guard!.roots.find(r => isWithin(path, r))
    if (root === undefined && guard!.others.some(r => isWithin(path, r)))
        throw createError('NOT_A_VAULT', "refused: that folder is not a vault, and an agent's command writes only in one", 403)
    if (root === undefined || path === root) return null
    const out = outsideWriteAt(root, path, { replaces })
    if (out === null || guard!.allowed.has(out.landing) || guard!.filled.some(f => isWithin(out.landing, f)) || isAlwaysAllowed(out.vault, out.landing)) return null
    if (!guard!.command || guard!.asked.has(out.vault)) return out
    guard!.asked.add(out.vault)
    for (const landing of takeOnce(out.vault, commandPrint(guard!.command()))) guard!.allowed.add(landing)
    return guard!.allowed.has(out.landing) ? null : out
}

/** Before a write to `abs`, or to each of them: throws where a link has it land outside the vault and the person has
 *  not said yes. Nothing in a process that works for the person. `replaces` for a rename, a delete and a write that puts
 *  a new file in the place of `abs`, which do not follow a link at that name itself. `ahead` when other work comes
 *  before the write, which has a check of its own. */
export function checkOutsideWrite(abs: string | string[], { replaces = false, ahead = false }: { replaces?: boolean; ahead?: boolean } = {}): void {
    if (!guard) return
    const paths = [abs].flat()
    const out = paths.map(p => verdict(p, replaces)).find(o => o !== null)
    if (!out) {
        if (!ahead) for (const p of paths) if (guard.roots.some(r => isWithin(resolve(p), r))) guard.passed.add(resolve(p))
        return
    }
    guard.blocked ??= out
    throw createError('OUTSIDE_VAULT', `refused: "${out.link}" is a link that leads outside the vault, and only the person can allow a write there`, 403)
}

/** Whether {@link checkOutsideWrite} would pass, for a record the app can do without: nobody is asked about it. */
export function mayWriteAt(abs: string): boolean {
    try {
        return !guard || verdict(abs, false) === null
    } catch {
        return false
    }
}

/** The first write this process was refused, and whether anything had been written before it. */
export function blockedWrite(): { write: OutsideWrite; partly: boolean } | undefined {
    return guard?.blocked && { write: guard.blocked, partly: guard.passed.size > 0 }
}

/** Forget the refusal, and let writes to its landing through from now on when the person said yes. */
export function settleBlockedWrite(allowed: boolean): void {
    if (!guard) return
    if (allowed && guard.blocked) guard.allowed.add(guard.blocked.landing)
    guard.blocked = undefined
    guard.passed.clear()
}

/** Keeps what the person said yes to for the next run of this command: this one ends without having done its work. */
export function keepAllowed(vault: string, lasts: { inInbox?: boolean } = {}): void {
    if (guard?.command && guard.allowed.size > 0) allowOnce(vault, commandPrint(guard.command()), [...guard.allowed], lasts)
}

/** After a check of `folder` passed: writes that land in it pass too. A link in it that leads elsewhere is still checked. */
export function fillFolder(folder: string): void {
    const root = guard?.roots.find(r => isWithin(resolve(folder), r))
    const out = root === undefined || resolve(folder) === root ? null : outsideWriteAt(root, resolve(folder))
    if (out) guard!.filled.push(out.landing)
}

/** Runs `work` with nothing checked: its writes are Bismuth's own. */
export async function unchecked<T>(work: () => T | Promise<T>): Promise<T> {
    const kept = guard
    guard = undefined
    try {
        return await work()
    } finally {
        guard = kept
    }
}

/** For tests: check nothing again. */
export function unguardOutsideWrites(): void {
    guard = undefined
}
