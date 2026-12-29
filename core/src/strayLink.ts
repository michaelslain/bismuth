// A link inside the vault that an agent's script left where the app keeps something of its own. The app writes there
// for the person, whom no visibility rule holds back, so following the link would write over a hidden note, over
// `.settings`, or into `.daemon/processes`, whose definitions the daemon runs.
import { existsSync, lstatSync, readdirSync, readlinkSync, statSync, type Dirent } from 'node:fs'
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { readFolderVisibilitySync } from './folderVisibility'
import { readRegisteredVaultRoots, registeredVaultRoots } from './vaultRegistry'
import { AGENT_PROTECTED_PATHS, inAgentSandbox, isVisibleToChannel, leadsTo, normalizeForCompare, type Visibility, type VisibilityChannel } from './visibility'

/** Both in the form of {@link normalizeForCompare}, which has `/` between names on every system. */
const isWithin = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`)

/** As many links as a system follows at the most. */
const MAX_LINKS = 64

/** What the link `path` holds, or undefined for anything else, such as a name too long to be one. */
function linkAt(path: string): string | undefined {
    try {
        return readlinkSync(path)
    } catch {
        return undefined
    }
}

/** The links on `path`, each by its own real place, and every place they lead to, one link at a time: a protected file
 *  is known by its path, which the end of a chain does not show when that file is a link itself. */
export function followed(path: string): { links: string[]; targets: string[] } {
    const links: string[] = []
    const targets: string[] = []
    const from = resolve(path)
    let at = parse(from).root
    let names = from.slice(at.length).split(sep).filter(n => n !== '')
    while (names.length > 0 && targets.length < MAX_LINKS) {
        const [name, ...rest] = names as [string, ...string[]]
        names = rest
        // each part of `at` is real, so `..` is the folder above it
        const next = join(at, name)
        const to = linkAt(next)
        if (to === undefined) {
            at = next
            continue
        }
        const { root } = parse(to)
        if (root) at = root
        names = [...to.slice(root.length).split(sep).filter(n => n !== '' && n !== '.'), ...rest]
        links.push(next)
        targets.push(join(at, ...names))
    }
    return { links, targets }
}

/** Whether `path` as it is written names one of the {@link AGENT_PROTECTED_PATHS}, or a place in one. */
export function namesProtected(path: string): boolean {
    const at = `/${normalizeForCompare(path)}/`
    return AGENT_PROTECTED_PATHS.some(kept => at.includes(`/${kept}/`))
}

/** The places that the protected files of the vault at `root` need: where each is, and each link on the way there. */
export const protectedPlaces = (root: string): string[] =>
    AGENT_PROTECTED_PATHS.map(p => join(root, p)).flatMap(p => [...followed(p).links, leadsTo(p)])

/** The vaults this machine knows that are on the disk. */
const knownVaults = (): string[] => registeredVaultRoots().filter(root => existsSync(root))

/** Whether `path`, a full one, is a protected file of some vault, or in one, going by its names alone. The vault at
 *  `top`, its real place, may be in a folder with such a name itself. That goes by where the names really lead, letter
 *  for letter: a session names the vault, and must not have the files of another taken for the folder around it. */
function isProtectedByName(path: string, top: string): boolean {
    const at = `${normalizeForCompare(path)}/`
    if (!AGENT_PROTECTED_PATHS.some(kept => at.includes(`/${kept}/`))) return false
    const isInside = (inner: string, folder: string) => inner.startsWith(folder + sep)
    const names = path.split(sep)
    return names.some((_, i) => {
        const place = names.slice(0, i + 1).join(sep)
        const kept = AGENT_PROTECTED_PATHS.find(p => normalizeForCompare(place).endsWith(`/${p}`))
        if (kept === undefined) return false
        // a file of rules is no folder with a vault in it, but the definitions of another vault may be
        const inVault = () => isInside(`${leadsTo(path)}${sep}`, top)
        return !isInside(top, leadsTo(place)) || (kept === '.daemon/processes' && !inVault())
    })
}

/** Whether a link on `path` leads to what decides what is hidden or what the daemon runs, in `vault` or another:
 *  one of the {@link AGENT_PROTECTED_PATHS}, also when that is a link itself. A vault that this machine knows may keep
 *  them under any name. When `path` is itself one of `vault`'s own, in one, or a link on the way to one, a place
 *  where `vault` keeps them counts for nothing: that is the person's arrangement. Any other link that only passes
 *  there still counts, also one below a link on the way. */
export function leadsToProtected(path: string, vault: string): boolean {
    const { targets } = followed(path)
    if (targets.length === 0) return false
    const root = resolve(vault)
    const top = leadsTo(root)
    if (targets.some(p => isProtectedByName(p, top))) return true
    // only the vault itself is reached by a link
    if (leadsTo(path) === join(top, relative(root, resolve(path)))) return false
    const placesIn = (of: string) => AGENT_PROTECTED_PATHS.map(p => normalizeForCompare(leadsTo(join(of, p))))
    const asked = normalizeForCompare(resolve(path))
    const isOwn =
        protectedPlaces(root).some(p => asked === normalizeForCompare(p)) ||
        AGENT_PROTECTED_PATHS.map(p => join(root, p)).some(p => [p, leadsTo(p)].some(at => isWithin(asked, normalizeForCompare(at))))
    const own = isOwn ? placesIn(root) : []
    const known = knownVaults().flatMap(placesIn).filter(p => !own.includes(p))
    return targets.some(p => known.some(k => isWithin(normalizeForCompare(p), k)))
}

/** {@link leadsToProtected} for `rel` in the vault, whose own protected files may be kept under other names. */
export function isLinkToProtected(vault: string, rel: string): boolean {
    const root = resolve(vault)
    const at = (path: string) => normalizeForCompare(leadsTo(path))
    const real = at(join(root, rel))
    return leadsToProtected(join(root, rel), root) || AGENT_PROTECTED_PATHS.some(p => isWithin(real, at(join(root, p))))
}

/** The real folders that hold a protected file, or a link that one needs, of `vault` and of the other vaults this
 *  machine knows, and those that hold such a vault or its `.daemon`. An entry of theirs is no script's to have moved. */
export function keptFolders(vault: string): string[] {
    const folders = [resolve(vault), ...knownVaults()].flatMap(root => {
        const top = leadsTo(root)
        const places = [top, join(top, '.daemon'), ...protectedPlaces(root)]
        const daemon = leadsTo(join(root, '.daemon'))
        return [...places.map(p => dirname(p)), dirname(daemon), daemon, leadsTo(join(root, '.daemon/processes'))]
    })
    return [...new Set(folders)]
}

/** Whether an error says that nothing is there: no such name, one behind a file, one too long, or a loop of links. Any
 *  other, such as a folder that a script has shut, says nothing of what is there. */
const saysGone = (e: unknown) => ['ENOENT', 'ENOTDIR', 'ENAMETOOLONG', 'ELOOP'].includes((e as NodeJS.ErrnoException).code ?? '')

/** What `look` finds, or `none` where nothing is there. Throws when that cannot be told. */
function unlessGone<T>(look: () => T, none: T): T {
    try {
        return look()
    } catch (e) {
        if (saysGone(e)) return none
        throw e
    }
}

/** What the folder at `path` holds; nothing for a file, or one that is not there. */
const listed = (path: string): Dirent[] => unlessGone(() => readdirSync(path, { withFileTypes: true }), [])

const isFile = (path: string): boolean => unlessGone(() => statSync(path).isFile(), false)

/** Where the app keeps files of its own. A link in place of one is the app's arrangement, not a note of the folder around
 *  it, also when that folder is hidden. */
const KEPT_FOLDERS = ['.daemon', '.daemon/pages', '.daemon/pages/.state', '.daemon/pages/.email', '.daemon/buttons', '.daemon/buttons/.state']

/** As many entries as a walk of the hidden folders looks at. */
const MAX_ENTRIES = 200_000

/** `folders` and `files` in the form of {@link normalizeForCompare}, `places` both as the disk spells them. */
type HiddenPlaces = { folders: Set<string>; files: Set<string>; places: Set<string> }

/** What a walk of the hidden folders does besides. */
type HiddenWalk = {
    /** The vault the walk is for, when that is another one than the vault walked. */
    askedBy?: string
    /** Which levels of a rule count. */
    counts?: (level: Visibility) => boolean
    /** Called for each file in a hidden folder. */
    onFile?: (path: string) => void
    /** A real folder that is passed by. */
    except?: string
    /** Leaves out the rules on the `.daemon` of the vault and on folders in it. */
    isDaemonLeftOut?: boolean
}

/** Whether `folder`, as a rule has it, is the `.daemon` of the vault or in it. */
const isDaemonName = (folder: string) => isWithin(normalizeForCompare(folder), '.daemon')

/** The hidden folders of the vault at `root`, and the places outside it that they lead to: such a folder that is a link
 *  itself, each link in one, and each link in what those lead to. A folder is hidden with all that is in it, a file by
 *  itself. For another vault, and for files, the trash counts too: what is there may have been in a hidden folder. A link
 *  in it was thrown away, and leads nowhere any more.
 *  Undefined when that cannot be told: the rules or a folder cannot be read, or there is too much to look through. */
function hiddenPlaces(root: string, walk: HiddenWalk = {}): HiddenPlaces | undefined {
    try {
        return walkHidden(root, walk)
    } catch {
        return undefined
    }
}

function walkHidden(root: string, { askedBy, counts = () => true, onFile, except, isDaemonLeftOut }: HiddenWalk): HiddenPlaces | undefined {
    const rules = readFolderVisibilitySync(root)
    if (!rules.ok) return undefined
    const top = normalizeForCompare(leadsTo(root))
    const isInside = (real: string) => isWithin(normalizeForCompare(real), top)
    // the person may keep the whole `.daemon` elsewhere, and what is in it is the vault's still
    const daemon = normalizeForCompare(leadsTo(join(root, '.daemon')))
    const isOfVault = (real: string) => isInside(real) || isWithin(normalizeForCompare(real), daemon)
    const keptIn = (vault: string) => KEPT_FOLDERS.map(k => normalizeForCompare(join(vault, k)))
    const ownKept = keptIn(root)
    // by the names that the walk has for them
    const nested = askedBy === undefined ? [] : (otherVaults(root) ?? []).map(leadsTo).filter(isInside)
    // a whole `.daemon` that such a vault keeps elsewhere holds more than an inbox to share
    const nestedKept = nested.flatMap(v => keptIn(join(root, relative(leadsTo(root), v))).filter(k => !k.endsWith('/.daemon')))
    const kept = [...ownKept, ...nestedKept]
    // where the app keeps files of its own, which are hidden from the vault around it and from any other all the same
    const ownCrons = normalizeForCompare(join(root, '.daemon/crons'))
    const isExempt = (path: string, real: string) => {
        const at = normalizeForCompare(path)
        // no notes to share with another vault, but the person's own arrangement in this one
        if (at === ownCrons && askedBy === undefined && onFile === undefined) return true
        return kept.includes(at) && !(isOfVault(real) && askedBy !== undefined)
    }
    // a vault in a hidden folder of the one around it goes by its own rules
    const passed = [askedBy, except].flatMap(p => (p === undefined ? [] : [normalizeForCompare(leadsTo(p))]))
    // the sandbox of an agent's own shell shuts what the core that started it found hidden, and what that leads to with it.
    // Only a sandbox answers EPERM. A caller that has to see each file is told that it cannot
    const unlessShut = <T>(look: () => T, shut: T): T => {
        try {
            return look()
        } catch (e) {
            if (onFile === undefined && (e as NodeJS.ErrnoException).code === 'EPERM' && inAgentSandbox()) return shut
            throw e
        }
    }
    const folders = new Set<string>()
    const files = new Set<string>()
    const places = new Set<string>()
    const seen = new Set<string>()
    const hidden = Object.entries(rules.map).flatMap(([folder, level]) => (counts(level) && !(isDaemonLeftOut && isDaemonName(folder)) ? [folder] : []))
    const withTrash = hidden.length > 0 && (askedBy !== undefined || onFile !== undefined)
    const queue = hidden.map(folder => ({ path: join(root, folder), isTrash: false }))
    if (withTrash) queue.push({ path: join(root, '.trash'), isTrash: true })
    let entries = 0
    for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
        const { path, isTrash } = next
        const real = leadsTo(path)
        const isKept = kept.includes(normalizeForCompare(path))
        const isCounted = !isExempt(path, real)
        // a folder reached as the app's own is still a hidden one when a hidden link leads there too
        const visit = `${isKept}:${isCounted}:${isTrash}:${real}`
        if (seen.has(visit) || passed.includes(normalizeForCompare(real))) continue
        seen.add(visit)
        if (isCounted) {
            places.add(real)
            if (unlessShut(() => isFile(real), false)) {
                files.add(normalizeForCompare(real))
                onFile?.(real)
                continue
            }
            folders.add(normalizeForCompare(real))
        }
        for (const e of unlessShut(() => listed(real), [])) {
            if (++entries > MAX_ENTRIES) return undefined
            // the vault itself may be in a folder that one of its own leads to
            const at = join(isKept || isInside(real) ? path : real, e.name)
            if (e.isFile() && isCounted) onFile?.(at)
            // a link back into the vault is closed at its own place
            const isNext = e.isDirectory() ? isKept || isInside(real) || !isInside(at) : e.isSymbolicLink() && !isTrash && !isInside(leadsTo(at))
            if (isNext) queue.push({ path: at, isTrash })
        }
    }
    return { folders, files, places }
}

/** The vaults this machine knows besides the one at `root`. Undefined when the list of them, or one of them, cannot be
 *  read. */
export function otherVaults(root: string): string[] | undefined {
    const own = normalizeForCompare(leadsTo(root))
    try {
        return readRegisteredVaultRoots()
            .filter(v => unlessGone(() => statSync(v) !== undefined, false))
            .map(v => resolve(v))
            .filter(v => normalizeForCompare(leadsTo(v)) !== own)
    } catch {
        return undefined
    }
}

/** How long what another vault hides is remembered: it takes a walk of its hidden folders, and the inbox is read every few
 *  seconds. A changed rule counts at once, and so does a hidden folder that leads elsewhere; a new link deep in one may
 *  take this long. That it cannot be told is remembered for a moment only, since the person may be repairing it. */
const REMEMBER_MS = 10_000
const REMEMBER_UNKNOWN_MS = 1_000
type RememberedWalk = Pick<HiddenWalk, 'askedBy' | 'counts' | 'isDaemonLeftOut'>
const remembered = new Map<string, { basis: string; until: number; hidden: HiddenPlaces | undefined }>()

/** {@link hiddenPlaces} of the vault at `of`, remembered. Without the rules on its `.daemon` when `isDaemonLeftOut`. */
function rememberedHidden(of: string, { askedBy, counts = () => true, isDaemonLeftOut = false }: RememberedWalk = {}): HiddenPlaces | undefined {
    const rules = readFolderVisibilitySync(of)
    if (!rules.ok) return undefined
    const meant = Object.entries(rules.map).filter(([folder, level]) => counts(level) && !(isDaemonLeftOut && isDaemonName(folder)))
    if (meant.length === 0) return { folders: new Set(), files: new Set(), places: new Set() }
    const key = JSON.stringify([askedBy, of, isDaemonLeftOut, meant.map(([folder]) => folder)])
    const basis = JSON.stringify(meant.map(([folder]) => leadsTo(join(of, folder))))
    const last = remembered.get(key)
    if (last && last.basis === basis && Date.now() < last.until) return last.hidden
    const hidden = hiddenPlaces(of, { askedBy, counts, isDaemonLeftOut })
    for (const [k, { until }] of remembered) if (until <= Date.now()) remembered.delete(k)
    remembered.set(key, { basis, until: Date.now() + (hidden ? REMEMBER_MS : REMEMBER_UNKNOWN_MS), hidden })
    return hidden
}

/** Whether the file or folder at `at`, in the form of {@link normalizeForCompare}, is a hidden one or in one. */
function isHiddenAt(at: string, { folders, files }: HiddenPlaces): boolean {
    if (files.has(at)) return true
    for (let p = at; p !== ''; p = p.slice(0, Math.max(0, p.lastIndexOf('/')))) if (folders.has(p)) return true
    return false
}

/** Whether the folder at `at` is hidden so, or holds a hidden file. */
const isAmong = (at: string, hidden: HiddenPlaces): boolean =>
    isHiddenAt(at, hidden) || [...hidden.files].some(p => p.slice(0, p.lastIndexOf('/')) === at)

/** Whether a rule of another vault that this machine knows hides the folder at `real`: the notes there are the person's,
 *  whichever vault they were hidden in. Undefined when that cannot be told of one of them. `counts` for the levels meant. */
export const hiddenByOtherVault = (vault: string, real: string, counts?: (level: Visibility) => boolean): boolean | undefined =>
    otherVaultsCheck(vault, counts).isHidden(real)

export type OtherVaults = {
    isHidden: (real: string, holds?: boolean) => boolean | undefined
    /** Whether the file with the number `dev:ino` on the disk has a name in one of the hidden folders. */
    isHiddenFile: (id: string) => boolean | undefined
    /** The real places of the hidden folders and files, none of them in another. Undefined when that cannot be told. */
    places: () => string[] | undefined
}

/** {@link hiddenByOtherVault} for many places at once, by the vaults that `isMeant`: the rules are read one time. A file is asked about, or a folder
 *  that may hold a hidden file and be none, with `holds` off. */
export function otherVaultsCheck(vault: string, counts?: (level: Visibility) => boolean, isMeant: (of: string) => boolean = () => true): OtherVaults {
    const root = resolve(vault)
    const hidden = otherVaults(root)?.filter(isMeant).map(other => rememberedHidden(other, { askedBy: root, counts }))
    const isHidden = (real: string, holds = true) => {
        const at = normalizeForCompare(real)
        if (hidden?.some(h => h !== undefined && (holds ? isAmong : isHiddenAt)(at, h))) return true
        return hidden?.every(h => h !== undefined) ? false : undefined
    }
    const places = () => {
        const found: string[] = []
        for (const h of hidden ?? [undefined]) {
            if (h === undefined) return undefined
            found.push(...h.places)
        }
        // what is in a folder comes right after it
        let last: string | undefined
        const outer = found.map(p => p + sep).sort().filter(p => {
            if (last !== undefined && p.startsWith(last)) return false
            last = p
            return true
        })
        return outer.map(p => p.slice(0, -1))
    }
    let ids: { found: Set<string> | undefined } | undefined
    const isHiddenFile = (id: string) => (ids ??= { found: rememberedIds(root, counts) }).found?.has(id)
    return { isHidden, isHiddenFile, places }
}

const rememberedFiles = new Map<string, { basis: string; until: number; found: Set<string> | undefined }>()

/** The number on the disk of each file in the hidden folders of the vaults besides the one at `root`, remembered as
 *  {@link rememberedHidden} is. */
function rememberedIds(root: string, counts: (level: Visibility) => boolean = () => true): Set<string> | undefined {
    const rules = otherVaults(root)?.map(of => ({ of, read: readFolderVisibilitySync(of) }))
    if (!rules?.every(({ read }) => read.ok)) return undefined
    const meant = rules.flatMap(({ of, read }) => (read.ok ? Object.entries(read.map) : []).filter(([, level]) => counts(level)).map(([folder]) => [of, folder, leadsTo(join(of, folder))]))
    if (meant.length === 0) return new Set()
    const basis = JSON.stringify(meant)
    const key = JSON.stringify([root, counts('chat-only')])
    const last = rememberedFiles.get(key)
    if (last && last.basis === basis && Date.now() < last.until) return last.found
    const found = fileIds([...new Set(meant.map(([of]) => of!))].map(of => ({ of, walk: { askedBy: root, counts } })))
    rememberedFiles.set(key, { basis, until: Date.now() + (found ? REMEMBER_MS : REMEMBER_UNKNOWN_MS), found })
    return found
}

/** The number on the disk, as `dev:ino`, of each file in the hidden folders of `vaults`. Undefined when one cannot be told. */
function fileIds(vaults: { of: string; walk: HiddenWalk }[]): Set<string> | undefined {
    const ids = new Set<string>()
    const onFile = (path: string) => {
        const at = unlessGone(() => lstatSync(path, { bigint: true }), undefined)
        if (at) ids.add(`${at.dev}:${at.ino}`)
    }
    return vaults.every(({ of, walk }) => hiddenPlaces(of, { ...walk, onFile }) !== undefined) ? ids : undefined
}

/** Tells of a folder outside `vault` whether another vault hides it from `channel`. `unsure`: the answer where that cannot be told. */
export function hiddenOutsideCheck(vault: string, channel: VisibilityChannel): (real: string, unsure?: boolean) => boolean {
    const top = normalizeForCompare(leadsTo(resolve(vault)))
    let others: OtherVaults | undefined
    return (real, unsure = true) => {
        if (isWithin(normalizeForCompare(real), top)) return false
        return (others ??= otherVaultsCheck(vault, level => !isVisibleToChannel(level, channel))).isHidden(real, false) ?? unsure
    }
}

/** Tells of a file, by its number on the disk, whether it has a name in a folder that `vault` or another vault this machine
 *  knows hides: a second name of a hidden note opens the same note. Undefined when that cannot be told. The folder at
 *  `inbox`, where the file was found, does not count. The hidden folders are walked once, at the first question. */
export function hiddenNameCheck(vault: string, inbox: string): (file: { dev: bigint; ino: bigint }) => boolean | undefined {
    const root = resolve(vault)
    const collect = (): Set<string> | undefined => {
        const others = otherVaults(root)
        return others && fileIds([root, ...others].map(of => ({ of, walk: { except: inbox, ...(of !== root && { askedBy: root }) } })))
    }
    let ids: { found: Set<string> | undefined } | undefined
    return file => (ids ??= { found: collect() }).found?.has(`${file.dev}:${file.ino}`)
}

/** Whether `real`, a real place, is in a protected file or folder of `vault` or of another vault. */
export function isProtectedPlace(vault: string, real: string): boolean {
    const root = resolve(vault)
    const kept = [root, ...knownVaults()].flatMap(of => AGENT_PROTECTED_PATHS.map(p => leadsTo(join(of, p))))
    return isProtectedByName(real, leadsTo(root)) || kept.some(p => isWithin(normalizeForCompare(real), normalizeForCompare(p)))
}

/** The vault and its `.daemon`, which the person may keep elsewhere. */
const topsOf = (root: string) => [root, join(root, '.daemon')]

/** Whether `real` is where `rel` is by its name below `top`, with no link on the way but `top` itself. */
function isByName(root: string, top: string, rel: string, real: string): boolean {
    const inner = relative(top, join(root, rel))
    return !inner.startsWith('..') && normalizeForCompare(join(leadsTo(top), inner)) === normalizeForCompare(real)
}

type PlaceKind = 'own' | 'stray' | 'unknown'

/** What `real`, a place that a name in the `.daemon` of the vault was found to lead to, is. `own` in the vault's own
 *  `.daemon`, and in one that the person keeps elsewhere; `stray` in a hidden folder, where a script can have led a link.
 *  It goes by `real` alone: where the `.daemon` leads may be another place by now. */
export function daemonPlaceKind(vault: string, real: string): PlaceKind {
    const root = resolve(vault)
    if (isWithin(normalizeForCompare(real), normalizeForCompare(join(leadsTo(root), '.daemon')))) return 'own'
    // a rule of the vault for its own `.daemon` hides what is in it by its name, which is no link to a hidden folder
    const hidden = rememberedHidden(root, { isDaemonLeftOut: true })
    if (hidden && isAmong(normalizeForCompare(real), hidden)) return 'stray'
    const byOther = hiddenByOtherVault(root, real)
    if (byOther) return 'stray'
    return hidden && byOther === false ? 'own' : 'unknown'
}

/** Whether `real` is known to be a hidden folder or in one, by the rules of the vault or of another. A folder that only
 *  holds a hidden file is none. */
export function isInHiddenFolder(vault: string, real: string): boolean {
    const root = resolve(vault)
    const hidden = rememberedHidden(root, { isDaemonLeftOut: true })
    return (hidden !== undefined && isHiddenAt(normalizeForCompare(real), hidden)) || otherVaultsCheck(root).isHidden(real, false) === true
}

/** Whether `real` is where `rel` is by its name, with no link on the way but one that is the vault, or a `.daemon` that
 *  the person keeps elsewhere. */
export const isOwnPlace = (root: string, rel: string, real: string): boolean =>
    isByName(root, root, rel, real) || (isByName(root, join(root, '.daemon'), rel, real) && daemonPlaceKind(root, real) === 'own')

/** What `real`, where the folder `rel` of the vault leads, is to the app. `stray`: another place of the same vault, a
 *  hidden one outside it, whichever vault this machine knows hides it, a folder outside that holds a hidden file, or a
 *  protected file of any vault. `own`: its place
 *  by its name, or any other place outside, which is the person's own arrangement, as is a `.daemon` kept elsewhere in no
 *  hidden folder. `unknown`: a place outside, while what is hidden cannot be told. */
export function placeKind(vault: string, rel: string, real: string): PlaceKind {
    const root = resolve(vault)
    if (isByName(root, root, rel, real)) return 'own'
    if (isByName(root, join(root, '.daemon'), rel, real)) return daemonPlaceKind(root, real)
    const at = normalizeForCompare(real)
    if (topsOf(root).some(top => isWithin(at, normalizeForCompare(leadsTo(top))))) return 'stray'
    if (isProtectedPlace(root, real)) return 'stray'
    const hidden = hiddenPlaces(root)
    if (!hidden) return 'unknown'
    if (isAmong(at, hidden)) return 'stray'
    const byOther = hiddenByOtherVault(root, real)
    return byOther === undefined ? 'unknown' : byOther ? 'stray' : 'own'
}

/** Whether `real`, where `rel` leads, is not known to be the app's own. See {@link placeKind}. */
export const isStrayPlace = (vault: string, rel: string, real: string): boolean => placeKind(vault, rel, real) !== 'own'

/** Whether `rel` in the vault goes through a link to a {@link isStrayPlace}, or by way of a protected file of any vault. */
export function isStrayLink(vault: string, rel: string): boolean {
    const root = resolve(vault)
    const real = leadsTo(join(root, rel))
    return !isOwnPlace(root, rel, real) && (isLinkToProtected(root, rel) || isStrayPlace(root, rel, real))
}

/** Whether the folder at `path` is a vault: it holds the rules or the process definitions of one. A folder named
 *  `.settings` is another program's. */
function isVault(path: string): boolean {
    const at = (rel: string) => lstatSync(join(path, rel), { throwIfNoEntry: false })
    try {
        if (at('')?.isDirectory() !== true) return false
        return at('.settings')?.isDirectory() === false || at('.daemon/processes') !== undefined
    } catch {
        return true // closed to this process, so nothing tells that it is none
    }
}

/** Whether a link on the way to `rel` in the vault has it land in or on a protected file of any vault, on a link that
 *  one of them needs, or on a folder that holds one: any vault that this machine knows, or one right there. `rel`
 *  itself may be a link: it is what is moved. The protected files by their own path are not meant, since those are the
 *  person's to change, and neither is a folder of the vault that one of them is a link to. */
export function isThroughLinkToProtected(vault: string, rel: string): boolean {
    if (isProtectedPath(rel)) return false
    const root = resolve(vault)
    const landing = join(leadsTo(join(root, dirname(rel))), basename(rel))
    // letter for letter: where the disk tells case apart, `.Daemon` may be a link to `.daemon`
    if (landing === join(leadsTo(root), rel)) return false
    return isLinkToProtected(vault, dirname(rel)) || landsOnProtected(vault, landing)
}

/** Whether `rel` is a protected path by its own name, or in one. */
export const isProtectedPath = (rel: string): boolean => AGENT_PROTECTED_PATHS.some(p => rel === p || rel.startsWith(`${p}/`))

/** The protected files of every vault this machine knows, `vault` included, by their real places, and the folders that
 *  hold the process definitions among them. */
export function protectedFiles(vault: string): { files: string[]; folders: string[] } {
    const roots = [resolve(vault), ...knownVaults()]
    const folders = [...new Set(roots.map(r => leadsTo(join(r, '.daemon/processes'))))]
    const definitions = folders.flatMap(f => {
        try {
            return readdirSync(f).map(n => join(f, n))
        } catch {
            return []
        }
    })
    const settings = roots.flatMap(r => ['.settings', 'settings.yaml'].map(p => join(leadsTo(r), p)))
    return { files: [...new Set([...settings, ...definitions])], folders }
}

/** The places that the protected files of `vault` and of every vault this machine knows need. */
export const allProtectedPlaces = (vault: string): string[] =>
    [resolve(vault), ...knownVaults()].flatMap(protectedPlaces).map(p => normalizeForCompare(p))

/** Whether an entry at `landing`, a real place, is a protected file of any vault, in one, a link that one needs, or a
 *  folder that holds one. Who asks about many places at once reads {@link allProtectedPlaces} once and gives them. */
export function landsOnProtected(vault: string, landing: string, places: () => string[] = () => allProtectedPlaces(vault)): boolean {
    if (isVault(landing)) return true
    const lands = normalizeForCompare(landing)
    if (places().some(p => isWithin(lands, p) || isWithin(p, lands))) return true
    // of another vault; a `settings.yaml` outside is any program's
    return /\/(\.settings|\.daemon(\/processes)?)$/.test(lands)
}

/** Whether `path` is in a `.daemon` that the person keeps elsewhere as a whole, with no other link on the way. One that leads
 *  to a hidden folder is not theirs. */
export function isInLinkedDaemon(root: string, path: string): boolean {
    return linkedDaemonKind(root, path) === 'own'
}

/** {@link isInLinkedDaemon} for a lock file. While what another vault hides cannot be told, the folder of locks of such a
 *  `.daemon` still takes one, when it holds nothing but locks: a lock says only which process holds it. */
export function isLockInLinkedDaemon(root: string, path: string): boolean {
    const kind = linkedDaemonKind(root, path)
    if (kind !== 'unknown') return kind === 'own'
    const folder = leadsTo(dirname(path))
    try {
        return basename(folder) === 'locks' && readdirSync(folder).every(name => LOCK_NAME.test(name) || name === '.DS_Store')
    } catch {
        return false
    }
}

/** A lock, or one that is being taken away. */
const LOCK_NAME = /^\..+\.lock(\.|$)/

function linkedDaemonKind(root: string, path: string): PlaceKind | undefined {
    const daemon = join(root, '.daemon')
    const rel = relative(daemon, path)
    if (rel.startsWith('..') || isAbsolute(rel) || !lstatSync(daemon, { throwIfNoEntry: false })?.isSymbolicLink()) return undefined
    const real = leadsTo(dirname(path))
    return real === join(leadsTo(daemon), dirname(rel)) ? daemonPlaceKind(root, real) : undefined
}
