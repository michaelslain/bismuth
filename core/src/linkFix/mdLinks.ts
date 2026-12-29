// core/src/linkFix/mdLinks.ts
// Markdown's own links to files of the vault, for a move to follow: `[text](folder/Note.md)`, `![](cat.png)` and
// `[ref]: folder/Note.md`. A web address, a `#heading` of the same note and a link inside `<img>` are none of
// these. Where one leads, and how a file's new place is written in the way the old one was. Pure.
import { baseOf } from '../linkTarget'
import type { LinkPlace } from '../linkFollow'
import { blankKeepingNewlines } from '../noteFences'

/** A link's address in a text: `start` to `end` is the part that names the file, without `<>` or a `#heading`. */
export type MdLink = { start: number; end: number; raw: string; embed: boolean; angled: boolean }

/** `linkPlaces` of the same files answers for wikilinks; this for addresses. */
export type MdPlaces = {
    /** What `raw`, written in the file `note`, leads to. A picture is looked for from the vault's root first, as the
     *  app draws it, a link from its note's folder first, as every reader opens it; then by its name alone. */
    find(raw: string, note: string, embed?: boolean): MdPlace | null
    /** Whether files outside the folder `name` have a path that starts with `name`. */
    isPrefixOfOthers(name: string): boolean
}
export type MdPlace = LinkPlace & { how: 'folder' | 'root' | 'name' }

const SKIP = /^(?:[a-z][a-z0-9+.-]*:|#|\?|\/\/)/i
const TITLE = String.raw`(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\)))?[ \t]*`
const ANGLED = new RegExp(String.raw`[ \t]*<([^<>\n]*)>${TITLE}\)`, 'y')
const AFTER = new RegExp(String.raw`${TITLE}\)`, 'y')
const REF = new RegExp(String.raw`^(?:[ \t]*>)*[ \t]*\[(?!\^)[^\][\n]+\]:[ \t]*(?:<([^<>\n]*)>|([^\s<]\S*))${TITLE}\r?$`, 'gm')
/** How far back the `[` of a link is looked for, and how long an address may be. */
const LABEL_MAX = 1000
const ADDRESS_MAX = 1000
/** How many brackets may stand in each other. */
const DEPTH_MAX = 32

export const mayHoldMdLink = (text: string): boolean => text.includes('](') || text.includes(']:')

/** `open` is where its label starts, `close` the `]` of that. */
type Found = MdLink & { open: number; close?: number }

/** The label that the `]` at `at` closes: where it opens, and whether it is a picture's. */
function labelAt(text: string, at: number): { embed: boolean; open: number } | null {
    let depth = 0
    for (let i = at; i >= Math.max(0, at - LABEL_MAX); i--) {
        const c = text[i]!
        if (c !== '[' && c !== ']') {
            if (c === '\n' && /\n[ \t\r]*$/.test(text.slice(Math.max(0, i - 40), i))) return null
            continue
        }
        if (text[i - 1] === '\\') continue
        depth += c === ']' ? 1 : -1
        if (depth > DEPTH_MAX) return null
        if (depth === 0) return { embed: text[i - 1] === '!' && text[i - 2] !== '\\', open: i }
    }
    return null
}

/** Where an address without `<>` that starts at `at` ends: at a space, or at a `)` it did not open. */
function bareEnd(text: string, at: number): number {
    let depth = 0
    const last = Math.min(text.length, at + ADDRESS_MAX)
    let i = at
    for (; i < last; i++) {
        const c = text[i]!
        if (c === '\\' && /[!-/:-@[-`{-~]/.test(text[i + 1] ?? '')) i++
        else if (/\s/.test(c)) break
        else if (c === '(' && depth++ === DEPTH_MAX) break
        else if (c === ')' && depth-- === 0) break
    }
    return Math.min(i, text.length)
}

/** `$$` blocks and `$…$` within a line: `$M[X](t)$` holds no link. */
const MATH = /(?<!\\)\$\$[^]*?\$\$|(?<![\\$])\$(?![\s$])(?:\\.|[^\\$\n])*?(?<!\s)\$(?![\d$])/g

type Span = { start: number; end: number }

/** The math of `text`. A `$` in one of `addresses`, in a wikilink or in a web address opens and closes none. */
function mathOf(text: string, addresses: Span[]): Span[] {
    let bare = ''
    let at = 0
    for (const a of addresses) {
        if (a.start < at) continue
        bare += text.slice(at, a.start) + '_'.repeat(a.end - a.start)
        at = a.end
    }
    bare = (bare + text.slice(at)).replace(/\[\[[^\][\n]+\]\]|\bhttps?:\/\/[^\s)<>]+/g, whole => {
        // a `$` at the end of a web address closes the math around it
        const tail = /[{}]*\$+[^\w$/{}]*$/.exec(whole.slice(-20))?.[0] ?? ''
        return '_'.repeat(whole.length - tail.length) + tail
    })
    return [...bare.matchAll(MATH)].map(m => ({ start: m.index!, end: m.index! + m[0].length }))
}

/** `links` that no math holds, each with the label it has when a `[` in math is none. */
function outsideMath(masked: string, links: Found[], addresses: Span[]): Found[] {
    const spans = mathOf(masked, addresses)
    if (!spans.length) return links
    let bare = ''
    let at = 0
    for (const s of spans) {
        const math = masked.slice(s.start, s.end)
        bare += masked.slice(at, s.start) + (math.includes('](') ? math : blankKeepingNewlines(math))
        at = s.end
    }
    bare += masked.slice(at)
    let i = 0
    return links.flatMap(l => {
        const label = l.close === undefined ? null : labelAt(bare, l.close)
        const link = label ? { ...l, ...label } : l
        while (i < spans.length && spans[i]!.end <= l.end) i++
        return i < spans.length && spans[i]!.start < link.open ? [] : [link]
    })
}

function withoutComments(text: string): string {
    let out = ''
    let at = 0
    for (let from = text.indexOf('<!--'); from !== -1; from = text.indexOf('<!--', at)) {
        const end = text.indexOf('-->', from + 4)
        if (end === -1) break
        out += text.slice(at, from) + blankKeepingNewlines(text.slice(from, end + 3))
        at = end + 3
    }
    return out + text.slice(at)
}

/** The links of `text`, whose code is blanked, in order. */
export function mdLinksOf(text: string): MdLink[] {
    if (!mayHoldMdLink(text)) return []
    const out: Found[] = []
    const addresses: Span[] = []
    const masked = withoutComments(text)
    const add = (label: { open: number; close?: number; embed: boolean }, start: number, whole: string, angled: boolean) => {
        addresses.push({ start, end: start + whole.length })
        if (!whole || SKIP.test(whole) || whole.includes('[[')) return
        const hash = whole.indexOf('#')
        const raw = hash === -1 ? whole : whole.slice(0, hash)
        if (raw.trim()) out.push({ start, end: start + raw.length, raw, angled, ...label })
    }
    for (let i = masked.indexOf(']('); i !== -1; i = masked.indexOf('](', i + 2)) {
        if (masked[i - 1] === '\\') continue
        ANGLED.lastIndex = i + 2
        const angled = ANGLED.exec(masked)
        if (angled) {
            const label = labelAt(masked, i)
            if (label) add({ ...label, close: i }, masked.indexOf('<', i + 2) + 1, angled[1]!, true)
            continue
        }
        let start = i + 2
        while (masked[start] === ' ' || masked[start] === '\t') start++
        const end = bareEnd(masked, start)
        AFTER.lastIndex = end
        if (!AFTER.test(masked)) continue
        const label = labelAt(masked, i)
        if (label) add({ ...label, close: i }, start, masked.slice(start, end), false)
    }
    if (masked.includes(']:'))
        for (const m of masked.matchAll(REF)) {
            const whole = m[1] ?? m[2]!
            const at = m.index! + m[0].indexOf(whole, m[0].indexOf(']:') + 2)
            add({ open: m.index!, embed: false }, at, whole, m[1] !== undefined)
        }
    const inOrder = (a: Span, b: Span) => a.start - b.start
    out.sort(inOrder)
    const found = masked.includes('$') ? outsideMath(masked, out, addresses.sort(inOrder)) : out
    return found.map(({ open: _, close: __, ...link }) => link)
}

const unescape = (raw: string) => raw.replace(/\\([!-/:-@[-`{-~])/g, '$1')

function decoded(raw: string): string {
    try {
        return decodeURIComponent(raw)
    } catch {
        return raw
    }
}

/** What `raw` may say, most literal first: as it stands, and with its `%20`s read. */
const readings = (raw: string): string[] => {
    const plain = unescape(raw)
    return [...new Set([raw, plain, decoded(plain)])]
}

const dirOf = (path: string) => path.slice(0, path.lastIndexOf('/') + 1)

/** `rel` from the folder `dir` (`''` or ending in `/`), or null when it leaves the vault. */
function from(dir: string, rel: string): string | null {
    const out: string[] = []
    for (const part of (dir + rel).split('/')) {
        if (part === '' || part === '.') continue
        if (part !== '..') out.push(part)
        else if (out.pop() === undefined) return null
    }
    return out.join('/')
}

/** `paths` are the vault's files, vault-relative with their extensions. */
export function mdPlaces(paths: Iterable<string>, emptyFolders: Iterable<string> = []): MdPlaces {
    const files = new Set<string>()
    const names = new Map<string, string | null>()
    const folders = new Set<string>()
    const addFolder = (path: string) => {
        for (let at = path; at && !folders.has(at); at = at.slice(0, Math.max(0, at.lastIndexOf('/')))) folders.add(at)
    }
    for (const p of paths) {
        files.add(p)
        const name = baseOf(p)
        names.set(name, names.has(name) ? null : p)
        addFolder(p.slice(0, Math.max(0, p.lastIndexOf('/'))))
    }
    for (const f of emptyFolders) addFolder(f)

    const at = (path: string | null, how: MdPlace['how'], isFolder: boolean): MdPlace | null => {
        if (!path) return null
        const place = (found: string): MdPlace => ({ path: found, exact: true, sure: true, how })
        if (isFolder) return folders.has(path) ? place(`${path}/`) : null
        if (files.has(path)) return place(path)
        // some editors leave a note's extension out
        if (files.has(`${path}.md`)) return place(`${path}.md`)
        return folders.has(path) ? place(`${path}/`) : null
    }
    const byName = (name: string): MdPlace | null => {
        const found = names.has(name) ? name : `${name}.md`
        const file = names.get(found)
        if (file === undefined) return null
        return { path: file ?? found, exact: false, sure: file !== null, how: 'name' }
    }
    const findOne = (target: string, note: string, embed: boolean): MdPlace | null => {
        const isFolder = target.endsWith('/')
        if (target.startsWith('/')) return at(from('', target), 'root', isFolder)
        const near = () => at(from(dirOf(note), target), 'folder', isFolder)
        if (/^\.\.?(\/|$)/.test(target)) return near()
        const root = () => at(from('', target), 'root', isFolder)
        const found = embed ? (root() ?? near()) : (near() ?? root())
        // a bare word is not looked for: `arr[0](time)` names no note
        const isName = !isFolder && (embed || /[./]/.test(target))
        return found ?? (isName ? byName(baseOf(target)) : null)
    }
    return {
        isPrefixOfOthers: name => [files, folders].some(all => [...all].some(p => p.startsWith(name) && p !== name && !p.startsWith(`${name}/`))),
        find(raw, note, embed = false) {
            for (const target of readings(raw)) {
                const place = target && findOne(target, note, embed)
                if (place) return place
            }
            return null
        },
    }
}

/** The way from the folder of `note` to `path`. */
function relative(note: string, path: string): string {
    const here = dirOf(note).split('/').slice(0, -1)
    const there = path.split('/')
    let same = 0
    while (same < here.length && same < there.length - 1 && here[same] === there[same]) same++
    return '../'.repeat(here.length - same) + there.slice(same).join('/')
}

const pct = (s: string) => [...new TextEncoder().encode(s)].map(b => `%${b.toString(16).toUpperCase().padStart(2, '0')}`).join('')

/** `name` as an address that is read back as it. `strict` also spells out the quotes, for a place where one would
 *  end a value around the link. */
function written(name: string, was: MdLink, strict: boolean): string | null {
    if (/[\r\n]/.test(name)) return null
    if (was.angled && !strict) return /[<>\\#]|%[0-9a-f]{2}/i.test(name) ? null : name
    const signs = strict ? /[\s()<>#?\\%"'[\]|{}]/g : /[\s()<>#?\\%[\]|]/g
    // an address that spelled its letters out keeps doing so
    const isSpelled = /%[c-f][0-9a-f]/i.test(was.raw)
    const spell = (keep: string) => {
        const out = name.replace(signs, c => (c === keep ? c : pct(c)))
        return isSpelled ? out.replace(/[^\x00-\x7f]+/g, pct) : out
    }
    // a `%` stays while the whole is still read as the name
    const plain = spell('%')
    return decoded(plain) === name ? plain : spell('')
}

/** The address that leads from `note` to `path` among `places`, in the form of `was`, which was found as `how`:
 *  from the folder, from the root or by the name alone. Undefined when no address does. */
export function mdLike(was: MdLink, how: MdPlace['how'], path: string, note: string, places: MdPlaces, strict = false): string | undefined {
    const raw = unescape(was.raw)
    const slash = path.endsWith('/') && !raw.endsWith('/')
    const isShort = /\.md$/i.test(path) && !/\.md$/i.test(decoded(raw))
    const full = slash ? path.slice(0, -1) : path
    const paths = isShort ? [full.slice(0, -3), full] : [full]
    const near = paths.map(p => {
        const rel = relative(note, p)
        return raw.startsWith('./') && !rel.startsWith('../') ? `./${rel}` : rel
    })
    const root = paths.map(p => (raw.startsWith('/') ? `/${p}` : p))
    const name = path.endsWith('/') ? [] : paths.map(baseOf)
    const forms = how === 'folder' ? [...near, ...root] : how === 'root' ? [...root, ...near] : [...name, ...root, ...near]
    for (const form of [...forms, ...near.map(p => (p.startsWith('.') ? p : `./${p}`)), ...paths.map(p => `/${p}`)]) {
        const text = written(form, was, strict)
        if (!text || SKIP.test(text)) continue
        const place = places.find(text, note, was.embed)
        if (place?.sure && place.path === path) return text
    }
    return undefined
}
