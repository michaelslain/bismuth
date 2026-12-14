// Finds the link problems in a set of notes: links that resolve to nothing, and notes that no link
// reaches and that reach nothing. Pure: it reads the texts it is handed and never touches a disk, so
// it runs on iOS too. A link resolves by the rule a click uses (core/src/vault.ts resolveLinkTarget:
// an exact note path, else the basename, ties settled by preferId) and otherwise by a file's path or
// file name, a base's name or a folder's path.
import type { LinkProblem } from './types'
import { stripCode } from '../wikilinks'
import { splitWikilinkInner } from '../wikilinkParts'
import { baseOf, preferId } from '../linkTarget'
import { resolveLinkTarget } from '../vault'
import { binaryForCompanion } from '../fileKinds'
import { isBasePath } from '../bases/basePath'
import { isBaseText } from '../bases/baseFile'

export type LinkNote = { path: string; text: string; mtime: number }

const WIKILINK_OR_EMBED = /(!?)\[\[([^\]]+?)\]\]/g
const BASE_EXT = '.base.jsonl'

/** cyrb53: a 53-bit string hash, pure JS so it runs wherever core does. */
function cyrb53(str: string, seed: number): number {
    let h1 = 0xdeadbeef ^ seed
    let h2 = 0x41c6ce57 ^ seed
    for (let i = 0; i < str.length; i++) {
        const ch = str.charCodeAt(i)
        h1 = Math.imul(h1 ^ ch, 2654435761)
        h2 = Math.imul(h2 ^ ch, 1597334677)
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
    return 4294967296 * (2097151 & h2) + (h1 >>> 0)
}

/** The id of a problem: a hash of the note's path and the link's target ('' for a lonely note).
 *  The target cannot be read back from it. (The store may still hold words: a `create` fix holds
 *  `<target>.md`, and a reason is ai text.) */
export function linkProblemId(path: string, target: string): string {
    const s = `${path}\0${target}`
    return cyrb53(s, 0).toString(16).padStart(14, '0') + cyrb53(s, 1).toString(16).padStart(14, '0')
}

type Found = { offset: number; embedOnly: boolean }

/** Every distinct target in `text`, first occurrence kept; `embedOnly` when each occurrence is `![[…]]`. */
function scan(text: string): Map<string, Found> {
    const out = new Map<string, Found>()
    if (text.indexOf('[[') === -1) return out
    for (const m of stripCode(text).matchAll(WIKILINK_OR_EMBED)) {
        const { target } = splitWikilinkInner(m[2])
        if (!target || target.includes('{{')) continue
        const embed = m[1] === '!'
        const prev = out.get(target)
        if (prev) prev.embedOnly &&= embed
        else out.set(target, { offset: m.index!, embedOnly: embed })
    }
    return out
}

function lineAt(text: string, offset: number): number {
    let line = 1
    for (let i = text.indexOf('\n'); i !== -1 && i < offset; i = text.indexOf('\n', i + 1)) line++
    return line
}

type Index = {
    byPath: Map<string, string>
    byBase: Map<string, string>
    files: Set<string>
    names: Set<string>
    bases: Set<string>
    folders: Set<string>
}

function indexPaths(allPaths: string[]): Index {
    const byPath = new Map<string, string>()
    const byBase = new Map<string, string>()
    const files = new Set<string>()
    const names = new Set<string>()
    const bases = new Set<string>()
    const folders = new Set<string>()
    for (const p of allPaths) {
        files.add(p)
        names.add(baseOf(p))
        if (p.endsWith('.md')) {
            const id = p.slice(0, -3)
            byPath.set(id, id)
            const base = baseOf(id)
            const prev = byBase.get(base)
            byBase.set(base, prev === undefined ? id : preferId(prev, id))
        } else if (isBasePath(p)) {
            const stem = p.slice(0, -BASE_EXT.length)
            bases.add(stem)
            bases.add(baseOf(stem))
        }
        for (let i = p.indexOf('/'); i !== -1; i = p.indexOf('/', i + 1)) {
            const dir = p.slice(0, i)
            if (folders.has(dir)) continue
            folders.add(dir)
        }
    }
    return { byPath, byBase, files, names, bases, folders }
}

function noteIdOf(ix: Index, target: string): string | undefined {
    const hit = resolveLinkTarget(target, ix.byBase, ix.byPath)
    if (hit !== undefined || !/\.md$/i.test(target)) return hit
    return resolveLinkTarget(target.slice(0, -3), ix.byBase, ix.byPath)
}

function resolvesAnywhere(ix: Index, target: string): boolean {
    return (
        noteIdOf(ix, target) !== undefined ||
        ix.files.has(target) ||
        ix.names.has(target) ||
        ix.bases.has(target) ||
        ix.folders.has(target.replace(/\/+$/, ''))
    )
}

/**
 * The problems in `input.notes`. `allPaths` is every file in the vault (the resolution index is
 * built from it, so `notes` may be a subset). Broken links come first, then lonely notes, each
 * newest-edited first.
 */
export function findLinkProblems(input: { notes: LinkNote[]; allPaths: string[] }): LinkProblem[] {
    const ix = indexPaths(input.allPaths)
    const broken: { p: LinkProblem; mtime: number }[] = []
    const linked = new Set<string>() // note ids some other note links to
    const reaches = new Set<string>() // paths of notes with a link that resolves
    for (const note of input.notes) {
        const ownId = note.path.endsWith('.md') ? note.path.slice(0, -3) : note.path
        for (const [target, found] of scan(note.text)) {
            const id = noteIdOf(ix, target)
            if (id !== undefined && id !== ownId) linked.add(id)
            if (resolvesAnywhere(ix, target)) {
                if (id !== ownId) reaches.add(note.path)
                continue
            }
            broken.push({
                mtime: note.mtime,
                p: {
                    id: linkProblemId(note.path, target),
                    kind: 'broken link',
                    path: note.path,
                    target,
                    line: lineAt(note.text, found.offset),
                    ...(found.embedOnly ? { embed: true } : {}),
                },
            })
        }
    }
    const lonely: { p: LinkProblem; mtime: number }[] = []
    for (const note of input.notes) {
        if (!note.path.endsWith('.md')) continue
        if (reaches.has(note.path) || linked.has(note.path.slice(0, -3))) continue
        const binary = binaryForCompanion(note.path)
        if (binary !== null && ix.files.has(binary)) continue
        if (isBaseText(note.text)) continue
        lonely.push({
            mtime: note.mtime,
            p: { id: linkProblemId(note.path, ''), kind: 'lonely note', path: note.path, target: '' },
        })
    }
    const order = (a: { p: LinkProblem; mtime: number }, b: { p: LinkProblem; mtime: number }) =>
        b.mtime - a.mtime ||
        (a.p.path < b.p.path ? -1 : a.p.path > b.p.path ? 1 : 0) ||
        (a.p.line ?? 0) - (b.p.line ?? 0)
    return [...broken.sort(order), ...lonely.sort(order)].map(x => x.p)
}
