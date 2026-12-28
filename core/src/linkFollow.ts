// core/src/linkFollow.ts
// Where a `[[link]]` leads, over a list of the vault's files, and the name that leads to a given file.
// Pure and small: the app asks it whether a link leads anywhere, and a move asks it what each link led
// to before and after (linkFix/followMove.ts).
import { baseOf, preferId } from './linkTarget'
import { BASE_EXT, isBasePath } from './bases/basePath'
import { splitWikilinkInner } from './wikilinkParts'

/** What a move did to the links in other files: the files it rewrote, and those with a link it could not. */
export type MovedLinks = { notes: string[]; left: string[] }

/** What a link's target leads to. `path` is a vault path, a folder's ends in `/`. */
export type LinkPlace = {
    path: string
    /** Found by its whole path, not by its name alone. */
    exact: boolean
    /** False when files of one name share it and which one opens depends on the disk's order. */
    sure: boolean
}

export type LinkPlaces = {
    /** `embed` for `![[target]]`, which shows the file of that name also where a note is called like it. */
    find(target: string, embed?: boolean): LinkPlace | null
    /** The path a click on `[[target]]` opens, or null when nothing is there. */
    leadsTo(target: string): string | null
}

const isNote = (path: string) => /\.md$/i.test(path)

function shorter(names: Map<string, string>, id: string): void {
    const base = baseOf(id)
    const prev = names.get(base)
    names.set(base, prev === undefined ? id : preferId(prev, id))
}

/** `paths` are the vault's files, vault-relative with their extensions; folders are read off them.
 *  The order is a click's (app/src/editor/wikilink.ts): a note by its path, else by its name, unless a
 *  `.base.jsonl` of that name lies no deeper; then any file by its path or name; then a folder. */
export function linkPlaces(paths: Iterable<string>, emptyFolders: Iterable<string> = []): LinkPlaces {
    const notes = new Map<string, string>()
    const noteNames = new Map<string, string>()
    const bases = new Set<string>()
    const baseNames = new Map<string, string>()
    const files = new Set<string>()
    const fileNames = new Map<string, string | null>()
    const folders = new Set<string>()
    const addFolder = (path: string) => {
        for (let at = path; at && !folders.has(at); at = at.slice(0, Math.max(0, at.lastIndexOf('/')))) folders.add(at)
    }
    for (const p of paths) {
        files.add(p)
        const name = baseOf(p)
        fileNames.set(name, fileNames.has(name) ? null : p)
        if (isBasePath(p)) {
            const stem = p.slice(0, -BASE_EXT.length)
            bases.add(stem)
            shorter(baseNames, stem)
        } else if (isNote(p)) {
            const id = p.slice(0, -3)
            notes.set(id, p)
            shorter(noteNames, id)
        }
        addFolder(p.slice(0, Math.max(0, p.lastIndexOf('/'))))
    }
    for (const f of emptyFolders) addFolder(f)

    const at = (path: string, exact: boolean): LinkPlace => ({ path, exact, sure: true })
    const findNote = (id: string): LinkPlace | null => {
        const whole = notes.get(id)
        if (whole !== undefined) return at(whole, true)
        const byName = noteNames.get(id)
        return byName === undefined ? null : at(notes.get(byName)!, false)
    }
    const findBase = (stem: string): LinkPlace | null => {
        if (bases.has(stem)) return at(stem + BASE_EXT, true)
        const byName = baseNames.get(stem)
        return byName === undefined ? null : at(byName + BASE_EXT, false)
    }
    const depth = (path: string) => path.split('/').length

    /** A file opens by its name when nothing is at its path (files.ts resolveAsset). */
    const findFile = (target: string): LinkPlace | null => {
        if (files.has(target)) return at(target, true)
        const file = fileNames.get(baseOf(target))
        if (file === undefined) return null
        return file === null ? { path: target, exact: false, sure: false } : at(file, false)
    }

    const find = (target: string, embed = false): LinkPlace | null => {
        if (target.length > 1 && target.endsWith('/')) {
            const dir = target.slice(0, -1)
            return folders.has(dir) ? at(`${dir}/`, true) : null
        }
        if (!target) return null
        // a tagged picture has a note beside it, `photo.png.md`, which a link opens and an embed does not show
        const shown = embed && !isNote(target) && !isBasePath(target) ? findFile(target) : null
        if (shown) return shown
        const note = findNote(target)
        const base = isNote(target) || isBasePath(target) ? null : findBase(target)
        if (base && (!note || depth(base.path) <= depth(note.path))) return base
        if (note) return note
        if (files.has(target)) return at(target, true)
        if (isNote(target)) return findNote(target.slice(0, -3))
        if (isBasePath(target)) return findBase(target.slice(0, -BASE_EXT.length))
        const file = findFile(target)
        if (file) return file
        return folders.has(target) ? at(`${target}/`, true) : null
    }
    return { find, leadsTo: target => find(target)?.path ?? null }
}

/** Whether `name` can stand between `[[` and `]]` and be read back as that target. */
function fits(name: string): boolean {
    return name.trim() !== '' && !/[[\]\n\r|]/.test(name) && splitWikilinkInner(name).target === name && !name.includes('{{')
}

/** The target that leads to `path` among `places`, written the way `was` is: a whole path stays one, a
 *  name stays a name while it leads there, and an extension stays. Undefined when no name does. */
export function nameLike(was: string, path: string, places: LinkPlaces, embed = false): string | undefined {
    let bare: string
    let ext = ''
    if (path.endsWith('/')) bare = was.endsWith('/') ? path : path.slice(0, -1)
    else if (isBasePath(path)) [bare, ext] = [path.slice(0, -BASE_EXT.length), BASE_EXT]
    else if (isNote(path)) [bare, ext] = [path.slice(0, -3), path.slice(-3)]
    else bare = path
    // a folder's name with its `/` leads to it also where a note has the same name
    const forms = path.endsWith('/') ? [bare, path] : was.includes('/') ? [bare] : [baseOf(bare), bare]
    const withExt = ext ? forms.map(f => f + ext) : []
    const hadExt = ext !== '' && was.toLowerCase().endsWith(ext.toLowerCase())
    return (hadExt ? [...withExt, ...forms] : [...forms, ...withExt]).find(name => {
        const place = fits(name) ? places.find(name, embed) : null
        return !!place?.sure && place.path === path
    })
}
