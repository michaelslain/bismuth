// What a list of hidden notes rests on outside the vault: where each link leads, and what the folders there hold. The file
// watcher tells of the vault alone, and a script can lead a link outside to a hidden note at any time, also while the list
// is made.
import { readlinkSync, type Dirent, type Stats } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { mapWithConcurrency } from './concurrency'
import { nameFoldFor } from './diskNames'
import { isWithin, preDotStem } from './visibility'

/** What a name that is no text has in place of its odd bytes. Such a name finds nothing. */
const NO_TEXT = '\uFFFD'

/** The steps in which a system counts the time of a change, at the most. */
const TICK_MS = 10

/** How long a file that is saved in place is empty, at the most. */
const SAVE_MS = 50

const AT_ONCE = 64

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
}

export type OutsideLinks = {
    /** Takes in the link at the real place `at`, that was found to lead to `real`. `end` is all that was found, and `again`
     *  looks once more. The two ways of the walk to look at a link, `how`, tell of an end in words of their own. */
    link: (at: string, real: string | undefined, end: string, again: () => Promise<string>, how?: 'passed') => void
    /** Takes in the folder at the real place `real`, before it is listed, by the path `rel` of the vault. The answer takes its
     *  entries, `'gone'` for one that was moved away meanwhile, and nothing for one that is not looked into. */
    folder: (real: string, by?: { rel?: string; isHidden?: boolean }) => Promise<(entries?: Entry[] | 'gone') => void>
    /** Takes in what was found when the file at the real place `at` was opened: `st`, or nothing for one that was gone. */
    file: (at: string, st?: Stats) => void
    /** What was listed in the folder at the real place `dir` was gone when it was looked at. */
    gone: (dir: string) => void
    /** The same for a folder with a name that is no text, of which any change counts. */
    oddFolder: (at: Buffer) => Promise<void>
    /** Whether all is as it was when it was taken in. When it is not, {@link OutsideLinks.hasChanged} from then on. */
    isSteady: () => Promise<boolean>
    /** Whether a link outside the vault came, went or leads elsewhere since, or a hidden note or folder came. An ordinary
     *  note counts for nothing, since an open chat starts again for each change that does. */
    hasChanged: () => Promise<boolean>
}

/** For the vault at the real place `canonicalRoot`. `isHidden` tells of a folder outside whether a rule hides it, by the path
 *  `rel` of the vault too when there is one. `hidesItself` tells of a file, and nothing of one that is gone. */
export function outsideLinks(canonicalRoot: string, isHidden: (real: string, rel?: string) => boolean, hidesItself: (path: string) => Promise<boolean | undefined>): OutsideLinks {
    const links = new Map<string, { end: string; again: () => Promise<string> }>()
    const folders = new Map<string, Folder>()
    const files = new Map<string, string>()
    /** The number on the disk of each file that was opened, by its place. */
    const ids = new Map<string, string>()
    const oddFolders: { at: Buffer; version: string }[] = []
    let changed = false

    const isOutside = (place: string) => !isWithin(place, canonicalRoot)
    /** `none` for a folder that is not there, and empty while a second change could come at the same time as the last one. */
    const versionOf = async (at: string | Buffer): Promise<string> => {
        const st = await stat(at).catch(e => {
            if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return undefined
            throw e
        })
        if (!st) return 'none'
        return st.ctimeMs > Date.now() - TICK_MS ? '' : `${st.dev}:${st.ino}:${st.ctimeMs}`
    }
    const linksIn = (entries: Entry[]): string => JSON.stringify(entries.filter(e => e.isSymbolicLink() || e.name.includes(NO_TEXT)).map(e => e.name).sort())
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

    /** Whether the folder at `real` holds other links than it did, or a hidden note that it did not. `rels` are the paths of one
     *  that is new. One of the same version is listed anyway to notice another folder that was in its place for a moment. */
    const isOther = async (real: string, left: { entries: number }, rels = new Set<string>(), isListedAnyway = false): Promise<boolean> => {
        const known = folders.get(real)
        if (known?.isPassed) return false
        const was = known ?? { ...NOTHING, rels }
        const version = await versionOf(real)
        if (known && !isListedAnyway && version !== '' && known.version === version) return false
        const entries = version === 'none' ? [] : await readdir(real, { withFileTypes: true })
        /** The files that were gone when they were read. They count as new the next time. */
        const gone = new Set<string>()
        if (linksIn(entries) !== was.links) return true
        const came = entries.filter(e => !e.isSymbolicLink() && !was.names.has(e.name))
        if (came.length > 0 && was.isHidden) return true
        // a second name of a hidden note may take the place of an ordinary file
        const isSecondName = async ({ name }: Entry): Promise<boolean> => {
            const at = join(real, name)
            const id = ids.get(at)
            const st = id === undefined ? undefined : await stat(at).catch(() => undefined)
            return st !== undefined && st.nlink > 1 && id !== `${st.dev}:${st.ino}`
        }
        if (known && !was.isHidden && (await some(entries.filter(e => !e.isSymbolicLink() && !e.isDirectory()), isSecondName))) return true
        left.entries -= came.length
        if (left.entries < 0) return true
        const files = came.filter(e => !e.isDirectory())
        if (files.length > 0) {
            // one that hides itself hides those beside it of the same name
            const fold = nameFoldFor(real)
            const stems = new Set(files.map(e => fold(preDotStem(e.name))))
            const beside = entries.filter(e => !e.isDirectory() && !e.name.includes(NO_TEXT) && stems.has(fold(preDotStem(e.name))))
            const isHiding = async ({ name }: Entry) => {
                const hides = isOutside(join(real, name)) && (await hidesItself(join(real, name)))
                if (hides === undefined) gone.add(name)
                return hides === true
            }
            if (await some(beside, isHiding)) return true
        }
        for (const e of came.filter(e => e.isDirectory())) {
            const at = join(real, e.name)
            if (!isOutside(at)) continue
            const inIt = new Set(Array.from(was.rels, rel => `${rel}/${e.name}`))
            if (isHidden(at) || Array.from(inIt).some(rel => isHidden(at, rel)) || (await isOther(at, left, inIt))) return true
        }
        const names = new Set(Array.from(namesIn(entries)).filter(n => !gone.has(n)))
        folders.set(real, { ...was, version: gone.size > 0 ? '' : version, names })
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
    const isMoved = async ({ at, version }: { at: string | Buffer; version: string }) => version === '' || (await versionOf(at)) !== version
    const someLink = () => some(links.values(), async ({ end, again }) => (await again()) !== end)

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
            if (known || (real !== undefined && !isOutside(at) && !isOutside(real) && isStraight())) return
            links.set(key, { end, again })
        },
        async folder(real, { rel, isHidden } = {}) {
            if (!isOutside(real)) return () => {}
            const version = await versionOf(real).catch(() => undefined)
            let isListed = false
            return entries => {
                const known = folders.get(real)
                if (!entries) {
                    // what was seen in it before still counts, unless it is closed after all
                    if (!known || isListed) folders.set(real, { ...NOTHING, isPassed: true })
                    return
                }
                isListed = true
                // a name that is no text finds nothing, and is taken in by its bytes
                if (entries === 'gone') changed ||= !real.includes(NO_TEXT)
                else if (version === undefined || (version === 'none' && entries.length > 0)) changed = true
                else {
                    const isSecond = known !== undefined && !known.isPassed
                    if (isSecond && known.links !== linksIn(entries)) changed = true
                    // a name of only one of the two times is read again
                    const names = isSecond ? new Set(Array.from(namesIn(entries)).filter(n => known.names.has(n))) : namesIn(entries)
                    const rels = new Set(known?.rels)
                    if (rel !== undefined) rels.add(rel)
                    folders.set(real, { version: isSecond && known.version !== version ? '' : version, links: linksIn(entries), names, rels, ...((isHidden || known?.isHidden) && { isHidden: true }) })
                }
            }
        },
        file(at, st) {
            if (!isOutside(at)) return
            if (st) ids.set(at, `${st.dev}:${st.ino}`)
            const version = st && fileVersion(st)
            const isEmptied = st !== undefined && st.size === 0 && st.ctimeMs > Date.now() - SAVE_MS
            if (!version || isEmptied || (files.get(at) ?? version) !== version) forget(at)
            else files.set(at, version)
        },
        gone(dir) {
            if (isOutside(dir)) changed = true
        },
        async oddFolder(at) {
            oddFolders.push({ at, version: await versionOf(at).catch(() => '') })
        },
        async isSteady() {
            const left = { entries: MAX_NEW }
            await mapWithConcurrency(Array.from(files), AT_ONCE, async ([at, version]) => {
                if ((await stat(at).then(fileVersion, () => undefined)) !== version) forget(at)
            })
            changed ||= (await someLink()) || (await some(oddFolders, isMoved)) || (await some(Array.from(folders.keys()), real => isOther(real, left, undefined, true)))
            // an edit from now on is none of the list's concern
            files.clear()
            return !changed
        },
        async hasChanged() {
            const left = { entries: MAX_NEW }
            changed ||= (await someLink()) || (await some(oddFolders, isMoved)) || (await some(Array.from(folders.keys()), real => isOther(real, left)))
            return changed
        },
    }
}
