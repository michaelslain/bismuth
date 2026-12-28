// A link inside the vault that an agent's script left where the app keeps something of its own. The app writes there
// for the person, whom no visibility rule holds back, so following the link would write over a hidden note, over
// `.settings`, or into `.daemon/processes`, whose definitions the daemon runs.
import { existsSync, lstatSync, readdirSync, readlinkSync, statSync, type Dirent } from 'node:fs'
import { basename, dirname, join, parse, relative, resolve, sep } from 'node:path'
import { readFolderVisibilitySync } from './folderVisibility'
import { registeredVaultRoots } from './vaultRegistry'
import { AGENT_PROTECTED_PATHS, leadsTo, normalizeForCompare } from './visibility'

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
        return [...places.map(p => dirname(p)), leadsTo(join(root, '.daemon')), leadsTo(join(root, '.daemon/processes'))]
    })
    return [...new Set(folders)]
}

/** What the folder at `path` holds; nothing for a file, or one that is not there. */
function listed(path: string): Dirent[] {
    try {
        return readdirSync(path, { withFileTypes: true })
    } catch {
        return []
    }
}

function isFile(path: string): boolean {
    try {
        return statSync(path).isFile()
    } catch {
        return false // a loop of links, a name too long, or nothing there
    }
}

/** Where the app keeps files of its own. A link in place of one is the app's arrangement, not a note of the folder around
 *  it, also when that folder is hidden. */
const KEPT_FOLDERS = ['.daemon', '.daemon/pages', '.daemon/pages/.state', '.daemon/pages/.email', '.daemon/buttons', '.daemon/buttons/.state']

/** As many entries as a walk of the hidden folders looks at. */
const MAX_ENTRIES = 200_000

/** The places outside the vault at `root` that its hidden folders lead to: such a folder that is a link itself, each link
 *  in one, and each link in what those lead to. A folder is hidden with all that is in it, a file by itself. Undefined
 *  when that cannot be told: the rules cannot be read, or there is too much to look through. */
function hiddenOutside(root: string): { folders: string[]; files: string[] } | undefined {
    const rules = readFolderVisibilitySync(root)
    if (!rules.ok) return undefined
    const top = normalizeForCompare(leadsTo(root))
    const isInside = (real: string) => isWithin(normalizeForCompare(real), top)
    const kept = KEPT_FOLDERS.map(k => normalizeForCompare(join(root, k)))
    const folders = new Set<string>()
    const files = new Set<string>()
    const seen = new Set<string>()
    const queue = Object.keys(rules.map).map(folder => join(root, folder))
    let entries = 0
    for (let path = queue.pop(); path !== undefined; path = queue.pop()) {
        const real = leadsTo(path)
        const isKept = kept.includes(normalizeForCompare(path))
        // a folder reached as the app's own is still a hidden one when a hidden link leads there too
        const visit = `${isKept}:${real}`
        if (seen.has(visit)) continue
        seen.add(visit)
        if (!isInside(real) && !isKept) {
            if (isFile(real)) {
                files.add(normalizeForCompare(real))
                continue
            }
            folders.add(normalizeForCompare(real))
        }
        for (const e of listed(real)) {
            if (++entries > MAX_ENTRIES) return undefined
            // the vault itself may be in a folder that one of its own leads to
            const at = join(isKept || isInside(real) ? path : real, e.name)
            // a link back into the vault is closed at its own place
            if (e.isDirectory() ? isKept || isInside(real) || !isInside(at) : e.isSymbolicLink() && !isInside(leadsTo(at))) queue.push(at)
        }
    }
    return { folders: [...folders], files: [...files] }
}

/** Whether `real`, a real place, is in a protected file or folder of `vault` or of another vault. */
export function isProtectedPlace(vault: string, real: string): boolean {
    const root = resolve(vault)
    const kept = [root, ...knownVaults()].flatMap(of => AGENT_PROTECTED_PATHS.map(p => leadsTo(join(of, p))))
    return isProtectedByName(real, leadsTo(root)) || kept.some(p => isWithin(normalizeForCompare(real), normalizeForCompare(p)))
}

/** The vault and its `.daemon`, which the person may keep elsewhere. */
const topsOf = (root: string) => [root, join(root, '.daemon')]

/** Whether `real` is where `rel` is by its name, with no link on the way but one that is the vault or its `.daemon`. */
export const isOwnPlace = (root: string, rel: string, real: string): boolean =>
    topsOf(root).some(top => {
        const inner = relative(top, join(root, rel))
        return !inner.startsWith('..') && normalizeForCompare(join(leadsTo(top), inner)) === normalizeForCompare(real)
    })

/** What `real`, where the folder `rel` of the vault leads, is to the app. `stray`: another place of the same vault, a
 *  hidden one outside it, a folder outside that holds a hidden file, or a protected file of any vault. `own`: its place
 *  by its name, or any other place outside, which is the person's own arrangement, as is a `.daemon` kept elsewhere.
 *  `unknown`: a place outside, while what is hidden cannot be told. */
export function placeKind(vault: string, rel: string, real: string): 'own' | 'stray' | 'unknown' {
    const root = resolve(vault)
    if (isOwnPlace(root, rel, real)) return 'own'
    const at = normalizeForCompare(real)
    if (topsOf(root).some(top => isWithin(at, normalizeForCompare(leadsTo(top))))) return 'stray'
    if (isProtectedPlace(root, real)) return 'stray'
    const hidden = hiddenOutside(root)
    if (!hidden) return 'unknown'
    return hidden.folders.some(p => isWithin(at, p)) || hidden.files.some(p => p === at || p.slice(0, p.lastIndexOf('/')) === at) ? 'stray' : 'own'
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
