// What a list of hidden notes rests on that the file watcher says nothing of: where each link leads, and what the folders
// outside the vault hold. The watcher tells of the vault alone, and there of no name that starts with a dot. A script can lead
// a link to a hidden note at any time, also while the list is made.
import { existsSync, readlinkSync, type Dirent, type Stats } from 'node:fs'
import { lstat, readdir, stat } from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { mapWithConcurrency } from './concurrency'
import { nameFoldFor } from './diskNames'
import { isWithin, preDotStem } from './visibility'
import { isHidden as hasDot } from './watchSkip'

/** What a name that is no text has in place of its odd bytes. Such a name finds nothing. */
const NO_TEXT = '\uFFFD'

/** A file that the app writes before it takes the place of the one saved (tmpFile.ts, or replaceFile.ts for memory), and how long one lasts at the most. */
const TMP = /^\.([0-9a-f]{16}\.)?\d+\.\d+\.tmp$/
const TMP_MS = 10_000

/** What macOS leaves in a folder that is looked at. */
const FINDER = '.DS_Store'

/** The steps in which a system counts the time of a change, at the most. */
const TICK_MS = 10

/** How long a file that is saved in place is empty, at the most. */
const SAVE_MS = 50

const AT_ONCE = 64

/** The name of a folder of git, by which it counts on any disk. */
const GIT = /^\.git$/i

/** As many new entries as are looked at to tell whether one is a hidden note. */
const MAX_NEW = 5_000

type Entry = Pick<Dirent, 'name' | 'isDirectory' | 'isSymbolicLink'>

type Folder = {
    /** Another one for each entry that comes, goes or is renamed, and when the folder is moved. No script can set it back. */
    version: string
    /** The names of its links, and every name that is no text. */
    links: string
    /** The other names in it. */
    names: Set<string>
    /** The paths that the walk reached it by, by which a rule of the vault may name what is in it. */
    rels: Set<string>
    /** A rule hides it, and with it each new name. */
    isHidden?: true
    /** It is closed whole, or another user keeps it shut: what is in it counts for nothing. */
    isPassed?: true
    /** Only the links in it and below count, as in the folder of git of the vault, where files come and go all the time. */
    isOfLinks?: true
}

/** The level that a file was read to have. `id` is its number on the disk, `names` how many names it had, and `version` is as
 *  that of a folder. */
type Level = { at: string; name: string; level: string | undefined; id: string; names: number; version: string }

export type OutsideLinks = {
    /** Takes in the link at the real place `at`, that was found to lead to `real`. `end` is all that was found, and `again`
     *  looks once more. The two ways of the walk to look at a link, `how`, tell of an end in words of their own, and `'vault'` is
     *  for another vault that is walked, link or not. */
    link: (at: string, real: string | undefined, end: string, again: () => Promise<string>, how?: 'passed' | 'vault') => void
    /** Takes in the folder at the real place `real`, before it is listed, by the path `rel` of the vault. The answer takes its
     *  entries, `'gone'` for one that was moved away meanwhile, and nothing for one that is not looked into. `isOfLinks` for one
     *  of the vault that the walk looks through for links alone. */
    folder: (real: string, by?: { rel?: string; isHidden?: boolean; isOfLinks?: boolean }) => Promise<(entries?: Entry[] | 'gone') => void>
    /** Takes in what was found when the file at the real place `at` was opened: `st`, or nothing for one that was gone. */
    file: (at: string, st?: Stats) => void
    /** Takes in the level that the text of the file at the real place `at` was just read to give it, when it goes by `name`. */
    level: (at: string, level: string | undefined, name?: string) => void
    /** What was listed in the folder at the real place `dir` was gone when it was looked at. */
    gone: (dir: string) => void
    /** Takes in what is at `at`, the bytes of a path that is no text, of which any change counts: of the folder, and of
     *  the file or link when the watcher says nothing of it. */
    odd: (at: Buffer, isFolder?: boolean) => Promise<void>
    /** Whether all is as it was when it was taken in. When it is not, {@link OutsideLinks.hasChanged} from then on. */
    isSteady: () => Promise<boolean>
    /** Whether a link came, went or leads elsewhere since, a hidden note or folder came, or a file has another level or another
     *  file is in its place that may be hidden by a second name. An ordinary note counts for nothing, and neither does an edit
     *  that leaves the level as it is, since an open chat starts again for each change that does. */
    hasChanged: () => Promise<boolean>
}

/** For the vault at the real place `canonicalRoot`. `isHidden` tells of a folder outside whether a rule hides it, by the path
 *  `rel` of the vault too when there is one. `hidesItself` tells of a file, and nothing of one that is gone. `levelOf` reads
 *  the level that the text of a file gives it, when it goes by `name`. */
export function outsideLinks(
    canonicalRoot: string,
    isHidden: (real: string, rel?: string) => boolean,
    hidesItself: (path: string) => Promise<boolean | undefined>,
    levelOf: (path: string, name: string) => Promise<string | undefined> = async () => undefined,
): OutsideLinks {
    const links = new Map<string, { at: string; end: string; again: () => Promise<string>; version?: string }>()
    const folders = new Map<string, Folder>()
    const files = new Map<string, string>()
    /** What each file was when it was opened last. */
    const opened = new Map<string, Stats>()
    const levels = new Map<string, Level>()
    const odds: { at: Buffer; version: string }[] = []
    let changed = false

    const isOutside = (place: string) => !isWithin(place, canonicalRoot)
    /** Whether the watcher says nothing of a change at the real place `place`. */
    const isUntold = (place: string) => isOutside(place) || hasDot(place.slice(canonicalRoot.length).split(sep).join('/').replace(/^\//, ''))
    /** Those of `entries`, of the folder at `real`, that count. */
    const counted = <E extends Entry>(real: string, entries: E[], isOfLinks = false): E[] => {
        const untold = isUntold(real) ? entries : entries.filter(e => e.name.startsWith('.'))
        return isOfLinks ? untold.filter(e => e.isSymbolicLink() || e.isDirectory() || e.name.includes(NO_TEXT)) : untold
    }
    const timed = (st: Stats) => (st.ctimeMs > Date.now() - TICK_MS ? '' : `${st.dev}:${st.ino}:${st.ctimeMs}`)
    /** `none` for a folder that is not there, and empty while a second change could come at the same time as the last one. */
    const versionOf = async (at: string | Buffer): Promise<string> => {
        const st = await stat(at).catch(e => {
            if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return undefined
            throw e
        })
        if (!st) return 'none'
        return timed(st)
    }
    const linksIn = (entries: Entry[]): string => JSON.stringify(entries.filter(e => e.isSymbolicLink() || e.name.includes(NO_TEXT)).map(e => (e.isSymbolicLink() && e.name.includes(NO_TEXT) ? `${e.name}/` : e.name)).sort())
    const namesIn = (entries: Entry[]) => new Set(entries.filter(e => !e.isSymbolicLink()).map(e => e.name))
    const NOTHING: Folder = { version: 'none', links: linksIn([]), names: new Set(), rels: new Set() }
    /** Has the file at `at` count as new, so that it is read again: what was read may have been another one's. */
    const forget = (at: string): void => {
        // a name that is no text finds nothing, and is taken in by its bytes
        if (at.includes(NO_TEXT)) return
        const folder = folders.get(dirname(at))
        if (!folder) changed = true
        else if (!folder.isPassed && !folder.isHidden) {
            folder.names.delete(basename(at))
            folder.version = ''
        }
    }
    // one that is saved in place is empty for a moment
    const fileVersion = (st: Stats) => `${st.dev}:${st.ino}:${st.ctimeMs}:${st.size}`

    /** Whether the folder at `real` holds other links than it did, or a hidden note that it did not. `by` is of one
     *  that is new. One of the same version is listed anyway to notice another folder that was in its place for a moment. */
    const isOther = async (real: string, left: { entries: number }, by: Partial<Folder> = {}, isListedAnyway = false): Promise<boolean> => {
        const known = folders.get(real)
        if (known?.isPassed) return false
        const was = known ?? { ...NOTHING, ...by }
        const version = await versionOf(real)
        if (known && !isListedAnyway && version !== '' && known.version === version) return false
        const entries = version === 'none' ? [] : counted(real, await readdir(real, { withFileTypes: true }), was.isOfLinks)
        /** The files that were gone when they were read. They count as new the next time. */
        const gone = new Set<string>()
        const linked = linksIn(entries)
        if (linked !== was.links) {
            if (isOutside(real)) return true
            // in the vault one that leads to nothing, such as the lock of an editor, counts once something is there
            const [had, has] = [was.links, linked].map(l => JSON.parse(l) as string[]) as [string[], string[]]
            const oddIn = (names: string[]) => names.filter(n => n.includes(NO_TEXT)).join('/')
            // two of those may read the same
            if (oddIn(had) !== oddIn(has)) return true
            if (await some(has.filter(n => !n.includes(NO_TEXT) && !had.includes(n)), async name => !(await isToNothing(join(real, name))))) return true
        }
        const unknown = entries.filter(e => !e.isSymbolicLink() && !was.names.has(e.name))
        const passing = new Set<string>()
        await mapWithConcurrency(unknown.filter(e => !e.isDirectory() && (e.name === FINDER || TMP.test(e.name))), AT_ONCE, async ({ name }) => {
            const st = await lstat(join(real, name)).catch(() => undefined)
            const isYoung = name === FINDER || (st && st.ctimeMs > Date.now() - TMP_MS)
            if (!st) gone.add(name)
            if (!st || (isYoung && st.isFile() && st.nlink === 1)) passing.add(name)
            if (st && name === FINDER && passing.has(name)) await watchLevel(join(real, name), st)
        })
        const came = unknown.filter(e => !passing.has(e.name))
        if (came.length > 0 && was.isHidden) return true
        left.entries -= came.length
        if (left.entries < 0) return true
        const files = came.filter(e => !e.isDirectory())
        if (files.length > 0) {
            // one that hides itself hides those beside it of the same name
            const fold = nameFoldFor(real)
            const stems = new Set(files.map(e => fold(preDotStem(e.name))))
            const beside = entries.filter(e => !e.isDirectory() && !passing.has(e.name) && !e.name.includes(NO_TEXT) && stems.has(fold(preDotStem(e.name))))
            const isHiding = async ({ name }: Entry) => {
                const at = join(real, name)
                if (!isUntold(at)) return false
                const st = await stat(at).catch(() => undefined)
                // an edit may hide it later. Before the question, so that one in between is seen by one of the two
                if (st) await watchLevel(at, st)
                const hides = await hidesItself(at)
                if (!st || hides === undefined) gone.add(name)
                return hides === true
            }
            if (await some(beside, isHiding)) return true
        }
        for (const e of came.filter(e => e.isDirectory())) {
            const at = join(real, e.name)
            if (!isUntold(at)) continue
            const inIt = new Set(Array.from(was.rels, rel => (rel === '' ? e.name : `${rel}/${e.name}`)))
            const isOfLinks = was.isOfLinks || (!isOutside(at) && GIT.test(e.name))
            const isRuled = () => isHidden(at) || Array.from(inIt).some(rel => isHidden(at, rel))
            if ((!isOfLinks && isRuled()) || (await isOther(at, left, { rels: inIt, ...(isOfLinks && { isOfLinks }) }))) return true
        }
        for (const name of passing) if (name !== FINDER) gone.add(name)
        const names = new Set(Array.from(namesIn(entries)).filter(n => !gone.has(n)))
        folders.set(real, { ...was, version: gone.size > 0 ? '' : version, links: linked, names })
        return false
    }
    const some = async <T>(items: Iterable<T>, isSo: (item: T) => Promise<boolean>): Promise<boolean> => {
        let found = false
        await mapWithConcurrency(Array.from(items), AT_ONCE, async item => {
            // what cannot be looked at may be anything
            if (!found && (await isSo(item).catch(() => true))) found = true
        })
        return found
    }
    const endAt = (at: string) => stat(at).then(() => 'there', e => (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(e.code) ? 'nothing' : 'shut'))
    /** Whether the link at `at` leads to nothing. It counts once something is there. */
    const isToNothing = async (at: string): Promise<boolean> => {
        const again = () => endAt(at)
        if ((await again()) !== 'nothing') return false
        links.set(`later:${at}`, { at, end: 'nothing', again })
        return true
    }
    /** Has an edit count that gives the file at `at`, not taken in yet, another level than it has now. */
    const watchLevel = async (at: string, st: Stats): Promise<void> => {
        const key = JSON.stringify([at, at])
        if (!levels.has(key)) levels.set(key, { at, name: at, level: await levelOf(at, at), id: `${st.dev}:${st.ino}`, names: st.nlink, version: '' })
    }
    /** The version of a link itself and of what it leads to. */
    const oddVersion = async (at: Buffer): Promise<string> => {
        const own = await lstat(at).then(timed, () => 'none')
        const end = await versionOf(at).catch(() => 'none')
        return own && end ? `${own} ${end}` : ''
    }
    const isMoved = async ({ at, version }: { at: Buffer; version: string }) => version === '' || (await oddVersion(at)) !== version
    const linkVersion = (at: string): Promise<string> => lstat(at).then(timed, () => '')
    const someLink = () =>
        some(links.values(), async link => {
            // one that leads straight to a place in the vault leads elsewhere only when it is another link
            const now = link.version === undefined ? '' : await linkVersion(link.at)
            if (now !== '' && now === link.version) return false
            if ((await link.again()) !== link.end) return true
            if (link.version !== undefined) link.version = now
            return false
        })
    /** Whether the file has another level than it was read to have, or may have one by a name that it had not. */
    const isRelevelled = async (was: Level): Promise<boolean> => {
        const st = await stat(was.at).catch(e => {
            // what comes in its place is looked at then
            if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return undefined
            throw e
        })
        const version = st && timed(st)
        if (!st || (version !== '' && version === was.version)) return false
        const id = `${st.dev}:${st.ino}`
        if (st.nlink > 1 && (id !== was.id || st.nlink > was.names)) return true
        // one that is saved in place is empty for a moment, its level gone with the rest
        if (st.size === 0 && st.ctimeMs > Date.now() - SAVE_MS) return false
        if ((await levelOf(was.at, was.name)) !== was.level) return true
        Object.assign(was, { id, names: st.nlink, version })
        return false
    }

    return {
        link(at, real, end, again, how) {
            const key = `${how}:${at}`
            const known = links.get(key)
            if (known && known.end !== end) changed = true
            // the watcher tells of a link in the vault that leads straight to a place in it
            const isStraight = () => {
                try {
                    return resolve(dirname(at), readlinkSync(at)) === real
                } catch {
                    return false
                }
            }
            if (known) return
            const isInside = real !== undefined && !isOutside(at) && !isOutside(real) && isStraight()
            if (isInside && !isUntold(at) && !isUntold(real)) return
            // in the vault one that leads to nothing, such as the lock of an editor, may go or lead to nothing elsewhere
            const isLoose = !isOutside(at) && !existsSync(at)
            const asked = isLoose ? async () => ((await endAt(at)) === 'nothing' ? end : again()) : again
            links.set(key, { at, end, again: asked, ...(isInside && { version: '' }) })
        },
        async folder(real, by = {}) {
            const version = await versionOf(real).catch(() => undefined)
            let isListed = false
            return listing => {
                const known = folders.get(real)
                if (!listing) {
                    // what was seen in it before still counts, unless it is closed after all
                    if (!known || isListed) folders.set(real, { ...NOTHING, isPassed: true })
                    return
                }
                isListed = true
                // a name that is no text finds nothing, and is taken in by its bytes
                if (listing === 'gone') changed ||= isUntold(real) && !real.includes(NO_TEXT)
                else if (version === undefined || (version === 'none' && listing.length > 0)) changed = true
                else {
                    const isOfLinks = by.isOfLinks && !isOutside(real) && (known === undefined || known.isOfLinks)
                    const entries = counted(real, listing, isOfLinks)
                    const isSecond = known !== undefined && !known.isPassed
                    if (isSecond && known.links !== linksIn(entries)) changed = true
                    // a name of only one of the two times is read again
                    const names = isSecond ? new Set(Array.from(namesIn(entries)).filter(n => known.names.has(n))) : namesIn(entries)
                    const rels = new Set(known?.rels)
                    if (by.rel !== undefined) rels.add(by.rel)
                    folders.set(real, { version: isSecond && known.version !== version ? '' : version, links: linksIn(entries), names, rels, ...((by.isHidden || known?.isHidden) && { isHidden: true }), ...(isOfLinks && { isOfLinks }) })
                }
            }
        },
        file(at, st) {
            if (!isUntold(at)) return
            if (st) opened.set(at, st)
            else opened.delete(at)
            const version = st && fileVersion(st)
            const isEmptied = st !== undefined && st.size === 0 && st.ctimeMs > Date.now() - SAVE_MS
            if (!version || isEmptied || (files.get(at) ?? version) !== version) forget(at)
            else files.set(at, version)
        },
        level(at, level, name = at) {
            const st = opened.get(at)
            if (st) levels.set(JSON.stringify([at, name]), { at, name, level, id: `${st.dev}:${st.ino}`, names: st.nlink, version: timed(st) })
        },
        gone(dir) {
            if (isUntold(dir)) changed = true
        },
        async odd(at, isFolder = false) {
            if (isFolder || isUntold(at.toString())) odds.push({ at, version: await oddVersion(at) })
        },
        async isSteady() {
            const left = { entries: MAX_NEW }
            await mapWithConcurrency(Array.from(files), AT_ONCE, async ([at, version]) => {
                if ((await stat(at).then(fileVersion, () => undefined)) !== version) forget(at)
            })
            changed ||= (await someLink()) || (await some(odds, isMoved)) || (await some(Array.from(folders.keys()), real => isOther(real, left, undefined, isOutside(real))))
            // the levels tell of an edit from now on
            files.clear()
            opened.clear()
            return !changed
        },
        async hasChanged() {
            const left = { entries: MAX_NEW }
            changed ||= (await someLink()) || (await some(odds, isMoved)) || (await some(Array.from(folders.keys()), real => isOther(real, left))) || (await some(levels.values(), isRelevelled))
            return changed
        },
    }
}
