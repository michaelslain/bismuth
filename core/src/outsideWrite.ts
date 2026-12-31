// core/src/outsideWrite.ts
// Where an agent's `bismuth` may write: in the vault. A link in the vault can lead anywhere on the disk, to a notes
// folder the person keeps elsewhere or to a file such as `~/.zshrc`, whose text runs outside every sandbox. An agent
// writes through such a link, or to a place outside that its command names, only where the person said yes. The
// person's own commands and the app are never checked: only a process that works for an agent calls
// `guardOutsideWrites`.
//
// The check throws before anything is written and never waits for an answer, since a writer may hold the note. The
// command ends, the person is asked, and on a yes the command runs again (cli/src/outsideWrite.ts).
import { lstatSync, readdirSync, readlinkSync, realpathSync, statSync, type BigIntStats, type Dirent } from 'node:fs'
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { DAEMON_FOLDERS } from './daemonFolderNames'
import { createError } from './error'
import { FULL_AUTO_KEY, fullAutoOf, mayWriteOutside } from './fullAuto'
import { hasHiddenName, isFreePlace } from './freePlace'
import { allowOnce, commandPrint, takeOnce, touchesOwnFolder, type Command } from './outsideWriteStore'
import { asSpelled } from './ownName'
import { toPosix } from './posixPath'
import { followed, namesProtected, protectedPlaces } from './strayLink'
import { readRegisteredVaultRoots } from './vaultRegistry'
import { isSamePlace } from './samePlace'
import { standIn } from './standIn'
import { AGENT_PROTECTED_PATHS, leadsTo } from './visibility'

export type OutsideWrite = {
    /** The vault's real folder. */
    vault: string
    /** What was to be written, vault-relative, or its whole path when the command names a place outside. */
    path: string
    /** Where it would land, every link followed. */
    landing: string
    /** The link that leads there, vault-relative. None when the command names a place outside itself. */
    link?: string
    /** Where that link leads: the folder it opens, or the file itself. Without a link, the folder `landing` is in. */
    place: string
    /** Whether `place` is a folder. */
    folder: boolean
    /** The write takes the place of the entry at `path`, so a link there is not followed. */
    replaces: boolean
}

export type ProcessAction = 'create' | 'on' | 'off' | 'delete'

/** A change of one of the background processes that the daemon runs, which an agent asks for (processChange.ts). */
export type ProcessChange = {
    vault: string
    /** The file that defines it, vault-relative. */
    path: string
    /** What a yes is for: this change of this definition as it reads now, as a key that no path can be. */
    landing: string
    action: ProcessAction
    /** The name the command gave. */
    name: string
    /** The settings of the process in its file, as they are or, for a new one, as they will be. */
    definition: string
}

/** The writes one command was stopped at, one or more, all in the same vault: one question. */
export type OutsideWrites = { vault: string; writes: OutsideWrite[] }

/** What an agent's command was stopped at, for the person to be asked about. */
export type Asked = OutsideWrites | ProcessChange

export const isProcessChange = (asked: Asked): asked is ProcessChange => 'action' in asked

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

/** What is at `path` itself, undefined also when that cannot be told. */
function entryAt(path: string): BigIntStats | undefined {
    try {
        return lstatSync(path, { bigint: true, throwIfNoEntry: false })
    } catch {
        return undefined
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

const circle = (path: string) => createError('EINVAL', `"${toPosix(path)}" is a link that leads in a circle`, 409)

/** Where a write to `abs` lands, every link followed. Null when links lead in a circle. */
function landingOf(abs: string, replaces: boolean): string | null {
    const to = follow(replaces ? dirname(abs) : abs)
    return to !== null && replaces ? join(to, basename(abs)) : to
}

/** {@link outsideWriteAt} for a path outside the vault whose real folder is `real`. */
function outrightAt(real: string | null, abs: string, replaces: boolean): OutsideWrite | null {
    const landing = landingOf(abs, replaces)
    if (real === null || landing === null) throw circle(abs)
    return isWithin(landing, real) ? null : { vault: real, path: toPosix(abs), landing, place: dirname(landing), folder: true, replaces }
}

/**
 * The way a write to `path` leaves `vault`, or null when it stays in it. `path` is absolute or relative to the vault.
 * Throws when it cannot be told where it leads.
 */
export function outsideWriteAt(vault: string, path: string, { replaces = false }: { replaces?: boolean } = {}): OutsideWrite | null {
    const root = resolve(vault)
    const abs = resolve(root, path)
    const real = follow(root)
    if (!isWithin(abs, root) && (real === null || !isWithin(abs, real))) return outrightAt(real, abs, replaces)
    const rel = relative(isWithin(abs, root) ? root : real!, abs)
    const names = rel.split(sep)
    const last = replaces ? names.pop()! : undefined
    const folder = join(root, ...names)
    const to = follow(folder)
    if (real === null || to === null) throw circle(rel)
    const landing = last === undefined ? to : join(to, last)
    if (isWithin(landing, real)) return null
    // the last link on the way is the one that leads there
    let n = names.length
    while (n > 1 && linkAt(join(follow(join(root, ...names.slice(0, n - 1))) ?? root, names[n - 1]!)) === undefined) n--
    const link = join(root, ...names.slice(0, n))
    const place = follow(link) ?? landing
    return {
        vault: real,
        path: toPosix(rel),
        landing,
        link: toPosix(relative(root, link)),
        place,
        folder: place !== landing || statSync(place, { throwIfNoEntry: false })?.isDirectory() === true,
        replaces,
    }
}

type Guard = {
    /** The vault whose person is asked about a place the command names outside every vault. */
    primary?: string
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
    /** What was refused until the person says yes, each place once. */
    blocked: (OutsideWrite | ProcessChange)[]
    /** Files outside that this command has made itself, where that needs no yes, by where they are: which file it was. */
    made: Map<string, string>
    /** Where a write was let through because nothing is there: it must make the file, and replace none. */
    fresh: Set<string>
    /** Where a path must lead as long as a hold on it lasts: {@link pinLanding}. */
    pins: Map<string, Set<{ to: string }>>
    /** What was let through to be written at once, in the vault or out of it. */
    passed: Set<string>
}

let guard: Guard | undefined

/** Where a vault at `path` really is, found as every landing is, so that the two compare: a folder that is not there yet
 *  included, and in the spelling the disk gives. As it is named where that cannot be told, such as in a folder that is
 *  closed to this process: a vault this machine lists must not stop a command that has nothing to do with it. */
export function vaultPlace(path: string): string {
    try {
        return follow(resolve(path)) ?? resolve(path)
    } catch {
        return resolve(path)
    }
}

/** A vault as it was named, and the real place it was judged by. */
export type WriteRoot = { path: string; real: string }

/** From here on, has every write of this process checked that names a path of one of `vaults`,
 *  or a place outside them, and every write to one of `others` refused. `command` gives what this process
 *  was started to do; one that does many things has none, and no yes to one run counts for it. A vault given by its
 *  path alone is looked up here. */
export function guardOutsideWrites({ vaults, others = [] }: { vaults: (string | WriteRoot)[]; others?: string[] }, command?: () => Command): void {
    const spelled = (folders: string[]) => folders.flatMap(v => [resolve(v), vaultPlace(v)])
    const roots = vaults.flatMap(v => (typeof v === 'string' ? spelled([v]) : [v.path, v.real]))
    const first = vaults[0]
    // the inner one of two nested vaults comes first: a path belongs to the nearest
    guard = { primary: typeof first === 'object' ? first.path : first, roots: [...new Set(roots)].sort((a, b) => b.length - a.length), others: spelled(others), command, allowed: new Set(), filled: [], asked: new Set(), blocked: [], made: new Map(), fresh: new Set(), pins: new Map(), passed: new Set() }
}

/** Whether this process works for an agent, so that its writes are checked. */
export const worksForAgent = (): boolean => guard !== undefined

/** The vaults whose files this process writes for an agent, each once. */
export const guardedVaults = (): string[] => [...new Set((guard?.roots ?? []).map(vaultPlace))]

/** Where a write to `path` leaves the vaults of this process, null when it stays in them. */
function leaves(path: string, root: string | undefined, replaces: boolean, vault?: string): OutsideWrite | null {
    if (root !== undefined) return path === root ? null : outsideWriteAt(root, path, { replaces })
    const asked = vault !== undefined && guard!.roots.includes(resolve(vault)) ? vault : guard!.primary
    if (asked === undefined)
        throw createError('OUTSIDE_VAULT', `refused: "${toPosix(path)}" is outside every vault this agent works in, and only the person can write there: they can run this command themselves`, 403)
    const out = outsideWriteAt(asked, path, { replaces })
    return out && guard!.roots.some(r => isWithin(out.landing, r)) ? null : out
}

type Kept = {
    /** The vault's real folder. */
    root: string
    /** Where the files that decide what it hides, and its processes, really are, and each link on the way there. */
    places: string[]
    /** Of those, where the files really are. */
    files: string[]
}

/** Whether `path` is the file at `own` by another of its names (hard links). */
function isOtherName(path: string, own: string): boolean {
    const [a, b] = [entryAt(path), entryAt(own)]
    return !!a?.isFile() && !!b && a.dev === b.dev && a.ino === b.ino && !isSamePlace(path, own)
}

const keptOf = (root: string): Kept => {
    const real = follow(root) ?? root
    const files = AGENT_PROTECTED_PATHS.map(p => follow(join(real, p)) ?? join(real, p))
    // a file with several names may be told by another than the one it is kept by, which is a note like any other
    const places = protectedPlaces(real).filter(p => files.includes(p) || !files.some(f => isOtherName(p, f)))
    return { root: real, files, places: [...files, ...places] }
}

/** Each link that a write to `path` goes through, by its own real place. */
const linksOn = (path: string, replaces: boolean): string[] =>
    followed(replaces ? dirname(path) : path).links.map(l => join(asSpelled(dirname(l)), basename(l)))

/** How long one look at what the vaults keep answers for the writes that {@link sharingKeptPlaces} holds together. */
const SHARED_MS = 100

let shared: { depth: number; at: number; kept?: Kept[] } | undefined

/** Runs `work`, which writes many files one after another, with what the vaults keep looked up every {@link SHARED_MS}
 *  and not for each check of each file. Where a write lands is still looked up every time. */
export async function sharingKeptPlaces<T>(work: () => Promise<T>): Promise<T> {
    shared ??= { depth: 0, at: 0 }
    shared.depth++
    try {
        return await work()
    } finally {
        if (--shared.depth === 0) shared = undefined
    }
}

/** What the vaults of this process and the others this machine knows keep, looked up once for the paths of one check.
 *  Throws when that cannot be told: another vault may keep its files in this one, which only that vault shows. */
function keptPlaces(): () => Kept[] {
    let kept: Kept[] | undefined
    return () => {
        if (kept) return kept
        const at = performance.now()
        if (shared?.kept && at - shared.at < SHARED_MS) return (kept = shared.kept)
        const refuse = (why: string) => createError('EINVAL', `refused: cannot tell which files the vaults on this computer keep from agents, since ${why}`, 409)
        let listed: string[]
        try {
            listed = readRegisteredVaultRoots()
        } catch {
            throw refuse('the list of vaults cannot be read. The person can bring it back by opening a vault in Bismuth. If that does not help, they delete vaults.json in the daemon folder of Bismuth and open each of their vaults')
        }
        try {
            kept = [...new Set([...guard!.roots, ...listed.map(v => resolve(v))])].map(keptOf)
            if (shared) Object.assign(shared, { at, kept })
            return kept
        } catch {
            throw refuse('one of them cannot be opened from here')
        }
    }
}

/** Whether `path` is such a file of the vault at `root`, or of a vault in it, by its own spelling and through no link. */
function isStraight(path: string, root: string, landing: string): boolean {
    const rel = relative(root, path)
    return namesProtected(rel) && landing === join(follow(root) ?? root, rel)
}

/** Whether a write lands where another vault keeps such a file, and none of this process does: what holds also for a
 *  writer that keeps the files of this vault itself, at the place their links lead to. */
function landsInAnother(path: string, root: string, landing: string, kept: Kept[]): boolean {
    // the settings of a vault in this one are written by its own path; no such writer makes a process there
    if (isStraight(path, root, landing) && AGENT_PROTECTED_PATHS.some(p => p === basename(landing))) return false
    const isKeptBy = (own: boolean) => kept.some(k => guard!.roots.includes(k.root) === own && k.places.some(p => isWithin(landing, p)))
    return isKeptBy(false) && !isKeptBy(true)
}

/** Whether a write to `path` lands in what decides what a vault hides, or in a process its daemon runs: by a link, by
 *  the folder the command runs in, or in another vault this machine knows. Also whether it moves or deletes a folder
 *  that holds such a file. The vault's own spelling of its settings is not meant: the few commands that write them there
 *  have a check of their own, and the person may keep them elsewhere through a link. That of a process is not meant
 *  for a writer that `keeps` them: any other gets the name from a note or a setting. */
function landsOffLimits(path: string, root: string | undefined, landing: string, { replaces = false, keeps = false }: CheckOptions, kept: Kept[]): boolean {
    if (root !== undefined && !/[\\/]\.daemon([\\/]|$)/.test(process.cwd())) {
        const isMeant = keeps || AGENT_PROTECTED_PATHS.some(p => p === basename(path))
        if (isMeant && (isStraight(path, root, landing) || AGENT_PROTECTED_PATHS.some(p => isWithin(path, join(root, p))))) return false
    }
    // a file there that is a link itself is known by its own place, which where it leads does not show
    const links = linksOn(path, replaces)
    // a vault inside one of them has such files too, by the same names
    return kept.some(
        ({ root: r, places, files }) =>
            links.some(l => files.some(f => isWithin(l, f))) ||
            (isWithin(landing, r) && namesProtected(relative(r, landing))) ||
            // a folder that is moved or deleted takes what is in it along; a vault that goes as a whole keeps its files
            places.some(p => isWithin(landing, p) || (replaces && isWithin(p, landing) && !isWithin(r, landing))),
    )
}

const offLimits = () => createError('NOTE_NOT_VISIBLE', 'refused: that leads to files that are off-limits to this agent', 403)

/** Whether `path` leads to where every hold on it found it to lead. */
function isPinned(path: string, landing: string): boolean {
    const pins = guard!.pins.get(path)
    return !pins || [...pins].every(p => isSamePlace(p.to, landing))
}

/** Looks up once where `abs` leads, for a check of that very place, and has every write that this process checks until
 *  `release` refused where the path, or its folder, leads elsewhere by then. `moves` is for a rename or a delete, which
 *  goes by the folder alone. Null in a process that works for the person. */
export function pinLanding(abs: string, { moves = false }: { moves?: boolean } = {}): { landing: string; release: () => void } | null {
    if (!guard) return null
    const { pins } = guard
    const path = resolve(abs)
    const [folder, landing] = [landingOf(dirname(path), false), landingOf(path, moves)]
    if (folder === null || landing === null) throw circle(path)
    const own: [string, { to: string }][] = [[dirname(path), { to: folder }], ...(moves ? [] : [[path, { to: landing }] as [string, { to: string }]])]
    for (const [at, pin] of own) pins.set(at, (pins.get(at) ?? new Set()).add(pin))
    const release = () => {
        for (const [at, pin] of own) if (pins.get(at)?.delete(pin) && pins.get(at)!.size === 0) pins.delete(at)
    }
    // looked up apart, so the two may tell of two folders
    if (moves && dirname(landing) !== folder) {
        release()
        throw movedMeanwhile(path)
    }
    return { landing, release }
}

const KEPT_BY_DAEMON = [...DAEMON_FOLDERS, '.daemon/memory']

/** How many folders deep a link is looked for in what a link in a `.daemon` leads to: that may be any folder. */
const DEPTH_BEHIND_LINK = 3

/** What is in the folder `dir`. Empty for a path that is no folder, and for one that is closed to this process, such as a
 *  hidden folder to a sandboxed shell: it must stop no write elsewhere, and its name is not to be told. */
function entriesIn(dir: string): Dirent[] {
    try {
        return readdirSync(dir, { withFileTypes: true })
    } catch (e) {
        if (isGone(e) || ['ELOOP', 'EPERM', 'EACCES'].includes((e as NodeJS.ErrnoException).code ?? '')) return []
        throw createError('EINVAL', 'refused: cannot tell what the vault keeps through links right now. Try again.', 409)
    }
}

/** {@link follow}, null too where the way is closed to this process. */
function followOrNull(path: string): string | null {
    try {
        return follow(path)
    } catch {
        return null
    }
}

/** Where each link in the `.daemon` of the vault at `root` leads, whatever its name. Each folder is looked in once, so links
 *  that lead in a circle end. */
function daemonLinks(root: string): string[] {
    const seen = new Map<string, number>()
    const found: string[] = []
    // `real` is where `dir` is, every link followed. One seen with less depth left is looked in again
    const look = (real: string, depth: number) => {
        if (depth < 1 || (seen.get(real) ?? 0) >= depth) return
        seen.set(real, depth)
        for (const e of entriesIn(real)) {
            if (e.isDirectory()) look(join(real, e.name), depth - 1)
            const to = e.isSymbolicLink() ? followOrNull(join(real, e.name)) : null
            if (to === null) continue
            found.push(to)
            look(to, Math.min(depth - 1, DEPTH_BEHIND_LINK))
        }
    }
    const top = followOrNull(join(root, '.daemon'))
    if (top !== null) look(top, Infinity)
    return found
}

/** Looks for the vaults in the vault at `root`, by the files that make one: this machine may not list them. One folder for each
 *  step, those near the top first, each by `entries`. */
function* innerWalk(root: string, entries = entriesIn): Generator<undefined, string[], undefined> {
    const found: string[] = []
    const dirs = [root]
    // it grows as it goes
    for (const dir of dirs) {
        for (const e of entries(dir)) {
            if (e.name.startsWith('.') || e.name === 'node_modules' || !e.isDirectory()) continue
            const path = join(dir, e.name)
            if (['.daemon', ...AGENT_PROTECTED_PATHS].some(p => entryAt(join(path, p)))) found.push(path)
            if (dirs.length < MOST_FOLDERS || entries === entriesIn) dirs.push(path)
            else if (!cut.has(root)) {
                cut.add(root)
                console.error(`[vaults] ${root} has more than ${MOST_FOLDERS} folders: a vault deep inside it that is not in the list of vaults may be missed`)
            }
        }
        yield
    }
    return found
}

/** Every step of `walk`, one after the other. */
function walked<T>(walk: Generator<undefined, T, undefined>): T {
    for (;;) {
        const step = walk.next()
        if (step.done) return step.value
    }
}

/** How long the vaults found in one are taken for all there are, and how many folders of it are looked in: a check must not
 *  hold up what has nothing to do with that vault. */
const INNER_MS = 10_000
const MOST_FOLDERS = 20_000

const inside = new Map<string, { at: number; found: string[] }>()
/** The looks that go on beside other work, and the vaults too large to look through. */
const looking = new Map<string, Promise<void>>()
const cut = new Set<string>()

/** As long as such a look goes on before other work gets its turn. */
const SLICE_MS = 5

/** {@link entriesIn}, empty for any folder that does not answer: one on a drive that is away stops no write elsewhere. */
function entriesOrNone(dir: string): Dirent[] {
    try {
        return entriesIn(dir)
    } catch {
        return []
    }
}

const isFresh = (root: string): boolean => performance.now() - (inside.get(root)?.at ?? -Infinity) < INNER_MS

async function lookInside(root: string): Promise<void> {
    const walk = innerWalk(root, entriesOrNone)
    for (let until = performance.now() + SLICE_MS; ; ) {
        const step = walk.next()
        if (step.done) return void inside.set(root, { at: performance.now(), found: step.value })
        if (performance.now() < until) continue
        await new Promise<void>(done => void setImmediate(done))
        until = performance.now() + SLICE_MS
    }
}

/** Has {@link vaultsInside} know the vaults in those of `roots` as they are now, while other work goes on. */
export async function findVaultsInside(roots: string[]): Promise<void> {
    await Promise.all(
        roots.filter(root => !isFresh(root)).map(root => {
            const its = looking.get(root) ?? lookInside(root).finally(() => looking.delete(root))
            looking.set(root, its)
            return its
        }),
    )
}

/** The vaults in each vault of `roots`, whichever the machine lists, as of the last look, which is followed by another once it is
 *  old. What cannot be looked in is passed over. */
export function vaultsInside(roots: string[]): string[] {
    void findVaultsInside(roots.filter(root => inside.has(root))).catch(() => {})
    return roots.flatMap(root => {
        const found = inside.get(root)?.found ?? walked(innerWalk(root, entriesOrNone))
        if (!inside.has(root)) inside.set(root, { at: performance.now(), found })
        return found
    })
}

/** What the vaults inside those in `kept` keep behind a link, and the daemon of any vault in `kept`. */
function placesBehindLinks(kept: Kept[]): string[] {
    const isOwn = ({ root }: Kept) => guard!.roots.includes(root)
    const inner = [...kept.filter(isOwn).flatMap(k => walked(innerWalk(k.root))), ...vaultsInside(kept.filter(k => !isOwn(k)).map(k => k.root))]
    const ofInner = (vault: string): string[] => {
        try {
            return [...KEPT_BY_DAEMON.map(f => follow(join(vault, f)) ?? join(vault, f)), ...keptOf(vault).places]
        } catch {
            return []
        }
    }
    return [...[...kept.map(k => k.root), ...inner].flatMap(daemonLinks), ...inner.flatMap(ofInner)]
}

/** The answer of {@link placesBehindLinks}, by what it was asked for: looked up again with that. */
const behindLinks = new WeakMap<Kept[], string[]>()

/** Whether a new file at `landing`, where one needs no yes, would be in what a daemon goes by after all: behind any link in
 *  the `.daemon` of a vault, one inside another vault, which `kept` does not hold, included. */
function isBehindDaemon(landing: string, kept: Kept[]): boolean {
    const places = behindLinks.get(kept) ?? placesBehindLinks(kept)
    behindLinks.set(kept, places)
    return places.some(p => isWithin(landing, p))
}

/** Whether `out` lands in the `.daemon` of a vault, or in a folder of it, that a link keeps elsewhere: what the daemon
 *  runs and records is asked about wherever that is, and by whichever path it is reached. The link's own name tells for a
 *  vault that is not in `kept`, such as one in another. */
const isDaemons = (out: OutsideWrite, kept: Kept[]): boolean =>
    /(^|\/)\.daemon(\/|$)/i.test(out.link ?? '') ||
    kept.some(({ root }) => KEPT_BY_DAEMON.some(f => isWithin(out.landing, follow(join(root, f)) ?? join(root, f))))

/** Why a write to `abs` is refused, or where it lands: null for a path that is not checked. */
type Verdict = { out: OutsideWrite } | { landing: string | null }

function verdict(abs: string, opts: CheckOptions, kept = keptPlaces()): Verdict {
    const { replaces = false, own = false } = opts
    const path = resolve(abs)
    const root = guard!.roots.find(r => isWithin(path, r))
    if (root === undefined && guard!.others.some(r => isWithin(path, r)))
        throw createError('NOT_A_VAULT', "refused: that folder is not a vault, and an agent's command writes only in one", 403)
    if (root === undefined && own) return { landing: null }
    // looked up once: a script may lead a link elsewhere between two looks, and what is judged is what is written
    const landing = landingOf(path, replaces)
    if (landing === null) throw circle(path)
    // a link at the name itself is no part of the way to a write that takes its place
    if (!(replaces ? isPinned(dirname(path), dirname(landing)) : isPinned(path, landing))) throw movedMeanwhile(path)
    // no yes is for that
    if (own && opts.notes && kept().some(k => k.places.some(p => isWithin(landing, p)))) throw offLimits()
    if (own ? landsInAnother(path, root!, landing, kept()) : landsOffLimits(path, root, landing, opts, kept())) throw offLimits()
    const passes: Verdict = { landing }
    guard!.fresh.delete(landing)
    if (guard!.filled.some(f => isWithin(landing, f))) return passes
    const out = leaves(path, root, replaces, opts.vault)
    if (out === null ? !guard!.roots.some(r => isWithin(landing, r)) : out.landing !== landing) throw movedMeanwhile(path)
    if (out === null || guard!.allowed.has(out.landing)) return passes
    // before the places that are always allowed: this run is the one a yes to one command was for, whatever lets it through
    takeYes(out.vault)
    if (guard!.allowed.has(out.landing) || mayWriteOutside(out.vault, out.landing) || isOwnMade(out.landing)) return passes
    if (!opts.moves && isFreePlace(out.landing) && !kept().some(k => isWithin(out.landing, k.root)) && !isDaemons(out, kept()) && !isBehindDaemon(out.landing, kept())) {
        guard!.fresh.add(landing)
        return passes
    }
    if (touchesOwnFolder(out.landing) && fullAutoOf(out.vault) === 'on')
        throw createError('OUTSIDE_VAULT', `refused: "${toPosix(path)}" is where Bismuth keeps its own files. ${FULL_AUTO_KEY} is on, so nobody is asked, and it does not open that folder: the person can run this command themselves`, 403)
    return { out }
}

/** Lets this run have what the person said yes to for its command in `vault`, looked up once. */
function takeYes(vault: string): void {
    if (!guard?.command || guard.asked.has(vault)) return
    guard.asked.add(vault)
    for (const landing of takeOnce(vault, commandPrint(guard.command()))) guard.allowed.add(landing)
}

/** How an agent's change of a background process was let through: the person was `asked` and saw its text, or they turned
 *  `fullAuto` on and saw nothing of it. */
export type LetThrough = 'asked' | 'fullAuto'

/** Before an agent's command changes a background process: throws until the person has said yes to `change`. Undefined in
 *  a process that works for the person. */
export function checkProcessChange(change: ProcessChange): LetThrough | undefined {
    if (!guard) return undefined
    takeYes(change.vault)
    if (guard.allowed.has(change.landing)) return 'asked'
    if (fullAutoOf(change.vault) === 'on') return 'fullAuto'
    block(change)
    throw createError('ASKS_FIRST', `refused: "${change.path}" is a background process, and only the person can allow an agent to change it`, 403)
}

/** Keeps `asked` for the question. A process that runs many commands asks none itself, and keeps only the first. */
function block(asked: OutsideWrite | ProcessChange): void {
    if (guard!.command ? !guard!.blocked.some(b => b.landing === asked.landing) : guard!.blocked.length === 0) guard!.blocked.push(asked)
}

/** The refusal of a write whose place is another by now than the one that was checked. */
export const movedMeanwhile = (path: string) => createError('EINVAL', `refused: a link on the way to "${toPosix(path)}" was led elsewhere meanwhile. Try again.`, 409)

export type CheckOptions = {
    /** For a rename, a delete and a write that puts a new file in the place of the path, which do not follow a link at
     *  that name itself. */
    replaces?: boolean
    /** For what is put there from somewhere else, with all that is in it: a place that is free for a new file is asked about too. */
    moves?: boolean
    /** Other work comes before the write, which has a check of its own. */
    ahead?: boolean
    /** For a writer that also keeps Bismuth's own files, whose place no command names: only a path in a vault is checked. */
    own?: boolean
    /** With `own`, for the notes of the memory: none is one of the files that decide what a vault hides, or runs. */
    notes?: boolean
    /** For a command that is there to write the definitions of processes: they are off-limits to every other. */
    keeps?: boolean
    /** The vault that a place outside is written for, whose person is asked: without it, the first vault. */
    vault?: string
}

/** Before a write to `abs`, or to each of them: throws where it would land outside the vault and the person has not
 *  said yes. Nothing in a process that works for the person. */
export function checkOutsideWrite(abs: string | string[], opts: CheckOptions = {}): void {
    if (guard) judge([abs].flat(), opts)
    else tellWrite(...[abs].flat())
}

let told: ((paths: string[]) => void) | undefined

/** From here on, has `tell` hear of the paths that this process is about to write, rename or delete, absolute ones. Only for
 *  one that works for the person: an agent's is checked instead. Undefined for nobody. */
export function tellOwnWrites(tell: ((paths: string[]) => void) | undefined): void {
    told = tell
}

/** The person's process is about to write `paths`. Every writer of the vault says so, here or by {@link checkOutsideWrite}. */
export function tellWrite(...paths: string[]): void {
    if (!guard && told) told(paths.map(p => resolve(p)))
}

/** {@link checkOutsideWrite} for the write that comes next, with where it lands, which the writer goes by
 *  (checkedWrite.ts). Null when nothing is checked: for the person, and for a place outside every vault that `own` lets
 *  a writer have. */
export function checkedLanding(abs: string, opts: CheckOptions = {}): string | null {
    return guard ? judge([abs], opts)[0]! : null
}

/** {@link checkOutsideWrite}, with where the folder of each path leads: by the check, or as it is now for one that is not
 *  checked. */
export function checkedPlaces(paths: string[], opts: CheckOptions = {}): string[] {
    const landings = guard ? judge(paths, opts) : []
    return paths.map((p, i) => (landings[i] ? dirname(landings[i]) : leadsTo(dirname(p))))
}

function judge(paths: string[], opts: CheckOptions): (string | null)[] {
    const { ahead = false, own = false } = opts
    // the system goes up from where a link leads, so `..` behind one names another place than the text does
    const astray = own ? undefined : paths.find(p => /(^|[\\/])\.\.([\\/]|$)/.test(p) && follow(isAbsolute(p) ? p : process.cwd() + sep + p) !== follow(resolve(p)))
    if (astray !== undefined) throw createError('EINVAL', `refused: "${toPosix(astray)}" goes up from a link. Give the path without "..".`, 400)
    const kept = keptPlaces()
    const landings: (string | null)[] = []
    const outs: OutsideWrite[] = []
    for (const p of paths) {
        const v = verdict(p, opts, kept)
        if ('out' in v) outs.push(v.out)
        else landings.push(v.landing)
    }
    const [out] = outs
    if (!out) {
        if (!ahead) for (const p of paths) if (!own || guard!.roots.some(r => isWithin(resolve(p), r))) guard!.passed.add(resolve(p))
        return landings
    }
    outs.forEach(block)
    const what = out.link === undefined ? `"${out.path}" is outside the vault` : `"${out.link}" is a link that leads outside the vault`
    throw createError('OUTSIDE_VAULT', `refused: ${what}, and only the person can allow a write there`, 403)
}

/** Before the person is asked about a folder that is filled with `paths`: throws when no yes would let one be written. */
export function checkOffLimits(paths: string[]): void {
    if (!guard) return
    const kept = keptPlaces()
    for (const p of paths.map(p => resolve(p))) {
        const landing = landingOf(p, false)
        if (landing !== null && landsOffLimits(p, guard.roots.find(r => isWithin(p, r)), landing, {}, kept())) throw offLimits()
    }
}

/** Whether {@link checkOutsideWrite} would pass, for a record of Bismuth's own the app can do without: nobody is asked about it. */
export function mayWriteAt(abs: string): boolean {
    try {
        return !guard || !('out' in verdict(abs, { own: true }))
    } catch {
        return false
    }
}

/** What this process was refused until the person says yes, as one question, and whether anything had been written before
 *  it. A change of a process, and the writes for another vault, are questions of their own: they come once this one is
 *  settled. */
export function blockedWrite(): { asked: Asked; partly: boolean } | undefined {
    const first = guard?.blocked[0]
    if (!guard || !first) return undefined
    const partly = guard.passed.size > 0
    if ('action' in first) return { asked: first, partly }
    const writes = guard.blocked.filter((b): b is OutsideWrite => !('action' in b) && b.vault === first.vault)
    return { asked: { vault: first.vault, writes }, partly }
}

/** Where a yes to `asked` is for. */
export const landingsOf = (asked: Asked): string[] => (isProcessChange(asked) ? [asked.landing] : asked.writes.map(w => w.landing))

/** Forget the refusals, and let writes to the landings of the question `shown` through from now on when the person said
 *  yes to it. */
export function settleBlockedWrite(allowed: boolean, shown = blockedWrite()?.asked): void {
    if (!guard) return
    if (allowed && shown) for (const landing of landingsOf(shown)) guard.allowed.add(landing)
    guard.blocked = []
    guard.passed.clear()
}

/** Whether the last check of a write to `landing` let it through only because nothing is there. */
export const mustBeNewAt = (landing: string): boolean => !!guard?.fresh.has(landing)

const fileKey = (file: BigIntStats): string => `${file.dev}:${file.ino}:${file.birthtimeNs}`

/** Counts `file`, which was just written at `landing`, as this command's own when it made it there: it may write it again
 *  without a yes. Without one, nothing is there by now. A process that runs many commands counts none. */
export function madeHere(landing: string, file: BigIntStats | undefined): void {
    if (!guard?.command || !(guard.fresh.has(landing) || guard.made.has(landing))) return
    if (file) guard.made.set(landing, fileKey(file))
    else guard.made.delete(landing)
}

/** Whether the file at `landing` is one that this command made, and not another by the same name. */
function isOwnMade(landing: string): boolean {
    const made = guard!.made.get(landing)
    const now = made === undefined ? undefined : lstatSync(landing, { bigint: true, throwIfNoEntry: false })
    return now !== undefined && fileKey(now) === made
}

/** Keeps what the person said yes to for the next run of this command: this one ends without having done its work. */
export function keepAllowed(vault: string, lasts: { inInbox?: boolean } = {}): void {
    if (guard?.command && guard.allowed.size > 0) allowOnce(vault, commandPrint(guard.command()), [...guard.allowed], lasts)
}

/** Whether a write to `abs` would leave the vaults an agent works in. False in a process that works for the person. */
export function wouldLeave(abs: string): boolean {
    if (!guard) return false
    const path = resolve(abs)
    return leaves(path, guard.roots.find(r => isWithin(path, r)), false) !== null
}

/** After a check of `folder` passed, or for a new folder of the command's own: writes that land in it pass too. A link in it that leads elsewhere is still checked. */
export function fillFolder(folder: string): void {
    if (!guard) return
    const landing = landingOf(resolve(folder), false)
    if (landing !== null) guard.filled.push(landing)
}

/** Before a command fills `folder` with `paths`: a yes to the folder is for all that lands in it, so the person is asked
 *  about that, and in the same question about each path that a link leads elsewhere. A new folder where that needs no yes
 *  is asked about when it gets a hidden name (freePlace.ts) other than those of `own`, which the command makes itself. */
export function checkFilling(folder: string, paths: string[], own: string[]): void {
    if (!guard) return
    const had = guard.filled.length
    let refused: { error: unknown } | undefined
    try {
        checkOutsideWrite(folder, { ahead: true, moves: paths.some(p => hasHiddenName(relative(folder, p))) })
    } catch (error) {
        if ((error as { code?: unknown }).code !== 'OUTSIDE_VAULT') throw error
        refused = { error }
    }
    let passed = false
    try {
        fillFolder(folder)
        checkOutsideWrite([...own, ...paths], { ahead: true })
        passed = !refused
    } finally {
        // the command runs again after a yes
        if (!passed) guard.filled.length = had
    }
    if (refused) throw refused.error
}

/** How many names the file `stat` tells of has in the vaults of this process, none that a link leads to. A name that
 *  decides what a vault hides, or runs, is not counted: nothing is written there by another name. None in a process that
 *  works for the person, or when a folder cannot be looked into. A name is known by the folder it is in and not by its
 *  path, as a script that renames the folder meanwhile has one name met at two paths. Throws when this process stands
 *  in another folder afterwards. */
export function namesInVaults(stat: BigIntStats): number {
    const found = new Set<string>()
    const idOf = (at: BigIntStats) => `${at.dev}:${at.ino}`
    const from = idOf(statSync('.', { bigint: true }))
    const look = (root: string, dir: string): void => {
        const folders = standIn(dir, real => {
            // a link put in the place of the folder leads out of the vault
            if (!isWithin(real, root)) return undefined
            const here = idOf(statSync('.', { bigint: true }))
            const inner: string[] = []
            for (const e of readdirSync('.', { withFileTypes: true })) {
                const path = join(real, e.name)
                if (e.isDirectory()) inner.push(path)
                else if (e.isFile() && !namesProtected(relative(root, path))) {
                    const at = lstatSync(e.name, { bigint: true, throwIfNoEntry: false })
                    if (at && idOf(at) === idOf(stat)) found.add(`${here}/${e.name}`)
                }
            }
            return inner
        })
        if (!folders) throw new Error(`${dir} is not there any more`)
        for (const folder of folders) look(root, folder)
    }
    let count = 0
    try {
        for (const root of new Set((guard?.roots ?? []).map(r => realpathSync.native(r)))) look(root, root)
        count = found.size
    } catch {
        // a folder that cannot be looked into: no name is counted
    }
    if (idOf(statSync('.', { bigint: true })) !== from) throw movedMeanwhile('.')
    return count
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
