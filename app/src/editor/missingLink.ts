// app/src/editor/missingLink.ts
// Whether a `[[link]]` leads anywhere: true when a click on it would open a page that does not exist.
// One rule for every surface that draws a link (live preview, table cells, rendered markdown), and
// for the line on the page of an absent note. No CodeMirror and no framework imports.
import type { TreeEntry } from '../../../core/src/graph'
import { linkPlaces, type LinkPlaces } from '../../../core/src/linkFollow'
import { binaryForCompanion, isTreeListedName } from '../../../core/src/fileKinds'
import { previewKind } from '../preview/previewKind'
import { isFolderTarget, parseWikilink } from './wikilink'
import { chipTarget } from './tableWidget/readOnlyCell'

type Tree = { key: string; files: Set<string>; places: LinkPlaces }

// Supplied by whoever owns the file tree (FileView registers the tree cache), like registerBasePaths.
let entriesGetter: () => readonly TreeEntry[] = () => []
let seen: readonly TreeEntry[] | null = null
let tree: Tree | null = null
let announced: string | null = null
const listeners = new Set<() => void>()

export function registerTreeEntries(get: () => readonly TreeEntry[]): void {
    entriesGetter = get
    seen = null
    tree = null
}

/** The tree's lookup tables, rebuilt only when its files or folders change. Null until it is loaded. */
function current(): Tree | null {
    const entries = entriesGetter()
    if (entries === seen) return tree
    seen = entries
    if (entries.length === 0) return (tree = null)
    const key = entries.map(e => (e.kind === 'dir' ? `${e.path}/` : e.path)).join('\n')
    if (tree?.key === key) return tree
    const files = new Set(entries.filter(e => e.kind === 'file').map(e => e.path))
    const folders = entries.filter(e => e.kind === 'dir').map(e => e.path)
    return (tree = { key, files, places: linkPlaces(files, folders) })
}

const hasDotSegment = (path: string) => path.split('/').some(s => s.startsWith('.'))

/** Whether a click on `[[target]]` (no alias, no `#anchor`) opens a page that does not exist. It
 *  follows the click: wikilinkOpenPath over resolveNotePath (wikilink.ts). */
export function isMissingLink(target: string): boolean {
    const t = current()
    if (!t || !target || target.includes('{{') || hasDotSegment(target)) return false
    const found = t.places.leadsTo(target)
    if (isFolderTarget(target)) return found === null
    if (found !== null && !found.endsWith('/')) return false
    // A kind the tree does not list says nothing by being absent from it, and neither does a tag note.
    const binary = binaryForCompanion(target)
    if (binary && t.files.has(binary)) return false
    return previewKind(target) === null || isTreeListedName(target)
}

/** The file of the tree that `[[target]]` names, for a click (registerTreeFile in wikilink.ts). */
export function treeFile(target: string): string | null {
    const found = current()?.places.leadsTo(target) ?? null
    return found === null || found.endsWith('/') ? null : found
}

/** The attributes a link to nothing carries, or null for a link that leads somewhere. */
export function missingLinkAttrs(target: string): Record<string, string> | null {
    if (!isMissingLink(target)) return null
    return {
        'data-missing-link': '',
        'data-tooltip': isFolderTarget(target) ? 'this folder does not exist' : 'this note does not exist yet',
    }
}

/** Whether the page at `path` shows a note that is not on disk. `text` is the page's text, `file` the
 *  id of the file it was read from (fileOrigin.ts), which only a file on disk has. False while the
 *  tree is not loaded. */
export function isAbsentNote(path: string, text: string, file: string | undefined): boolean {
    const t = current()
    return !!t && text === '' && file === undefined && /\.md$/i.test(path) && !hasDotSegment(path) && !t.files.has(path)
}

/** Mark the rendered links under `root` (table cells, chat, cards, previews) as the tree now stands. */
export function markMissingLinks(root: ParentNode): void {
    const chips = root.querySelectorAll<HTMLElement>(
        'a.bismuth-wikilink[data-href]:not(.bismuth-memory-ref), span.cm-wikilink[data-wikilink]',
    )
    for (const chip of chips) {
        const attrs = missingLinkAttrs(parseWikilink(chipTarget(chip)).target)
        if (attrs) for (const [name, value] of Object.entries(attrs)) chip.setAttribute(name, value)
        else if (chip.hasAttribute('data-missing-link')) {
            chip.removeAttribute('data-missing-link')
            chip.removeAttribute('data-tooltip')
        }
    }
}

export function onLinkTreeChange(listener: () => void): () => void {
    listeners.add(listener)
    return () => void listeners.delete(listener)
}

/** Call when the tree may have changed. Links are redrawn only when its set of files did. */
export function linkTreeChanged(): void {
    const key = current()?.key ?? null
    if (key === announced) return
    announced = key
    if (typeof document !== 'undefined') markMissingLinks(document)
    for (const listener of listeners) listener()
}
