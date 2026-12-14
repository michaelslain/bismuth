// core/src/linkFix/rewrite.ts
// Edits to a saved note's text for an accepted link fix: retarget a broken link, turn it into plain
// text, or relate a lonely note. Pure (no I/O, no node:* or Bun import: this runs on iOS too).
// Every edit touches only the links it was asked about: the note is scanned on a code-masked copy
// (`stripCode` keeps length and newlines, so an offset there is the same offset in the original) and
// the rest is copied through byte for byte, frontmatter, line endings and trailing newline included.
import { FRONTMATTER_REGEX, mutateFrontmatter } from '../frontmatter'
import { stripCode } from '../wikilinks'
import { splitWikilinkInner } from '../wikilinkParts'

/** `[[inner]]` or `![[inner]]`; the inner text has no `]` and no newline. */
const LINK = /(!?)\[\[([^\]\n]+?)\]\]/g

type Hit = { start: number; end: number; embed: boolean; inner: string }

/** Every link to `target` outside code, in order. `target` is matched whole and exactly (the link's
 *  target part, trimmed, with no alias or `#heading`), never as a prefix or a pattern. */
function findLinks(text: string, target: string): { masked: string; hits: Hit[] } {
    const masked = stripCode(text)
    const hits: Hit[] = []
    if (!target || masked.indexOf('[[') === -1) return { masked, hits }
    for (const m of masked.matchAll(LINK)) {
        const inner = m[2]!
        if (splitWikilinkInner(inner).target !== target) continue
        hits.push({ start: m.index!, end: m.index! + m[0].length, embed: m[1] === '!', inner })
    }
    return { masked, hits }
}

/** Where a link's target text ends inside its inner text, where the left part (target and heading)
 *  ends, and where its alias bar is (-1 when none). A bar written `\|` belongs to neither side. */
function innerParts(inner: string): { targetEnd: number; leftEnd: number; pipe: number } {
    const pipe = inner.indexOf('|')
    let leftEnd = pipe === -1 ? inner.length : pipe
    if (pipe !== -1 && inner[pipe - 1] === '\\') leftEnd--
    const hash = inner.slice(0, leftEnd).indexOf('#')
    return { targetEnd: hash === -1 ? leftEnd : hash, leftEnd, pipe }
}

type Edit = { start: number; end: number; text: string }

function applyEdits(text: string, edits: Edit[]): string {
    let out = ''
    let at = 0
    for (const e of edits) {
        const start = Math.max(e.start, at)
        out += text.slice(at, start) + e.text
        at = Math.max(at, e.end)
    }
    return out + text.slice(at)
}

const lineBounds = (text: string, pos: number): { start: number; end: number } => {
    const start = text.lastIndexOf('\n', pos - 1) + 1
    const nl = text.indexOf('\n', pos)
    return { start, end: nl === -1 ? text.length : nl }
}

/** A name fit to go between `[[` and `]]` and to be found again as exactly that target. */
function checkName(to: string): void {
    const p = splitWikilinkInner(to)
    if (!to.trim() || /[\]\n|]/.test(to) || p.target !== to || p.anchor !== undefined) {
        throw new Error(`not a link name: ${JSON.stringify(to)}`)
    }
}

/** What the editor shows for a link with no alias: the last path segment of its target. */
const shown = (t: string) => t.slice(t.lastIndexOf('/') + 1)

/** Point every `[[target]]`, `[[target#h]]`, `[[target|alias]]` and `![[target]]` outside code at
 *  `to` (the text that goes inside the brackets). A link with no alias gains one, the old shown name,
 *  only when the new target would show something else; an embed gains none (its bar is a size); in a
 *  table row the added bar is `\|`. Returns the input unchanged when no link names `target`. */
export function retargetLinks(text: string, target: string, to: string): string {
    checkName(to)
    if (to === target) return text
    const { masked, hits } = findLinks(text, target)
    const edits: Edit[] = []
    for (const h of hits) {
        const { targetEnd, pipe } = innerParts(h.inner)
        const rest = h.inner.slice(targetEnd)
        let inner = to + rest
        if (!h.embed && pipe === -1 && shown(to) !== shown(target)) {
            const { start, end } = lineBounds(masked, h.start)
            const bare = masked.slice(start, end).replace(LINK, '')
            const sep = /^\s*\|/.test(masked.slice(start, end)) || bare.includes('|') ? '\\|' : '|'
            inner += sep + shown(target)
        }
        edits.push({ start: h.start, end: h.end, text: `${h.embed ? '!' : ''}[[${inner}]]` })
    }
    return edits.length ? applyEdits(text, edits) : text
}

/** Replace every link to `target` outside code with its words: the alias, else the target. An embed
 *  is removed; when that leaves its line empty the line goes with it. Returns the input unchanged
 *  when no link names `target`. */
export function unlinkLinks(text: string, target: string): string {
    const { hits } = findLinks(text, target)
    if (!hits.length) return text
    const edits: Edit[] = []
    const byLine = new Map<number, Hit[]>()
    for (const h of hits) {
        const key = lineBounds(text, h.start).start
        byLine.set(key, [...(byLine.get(key) ?? []), h])
    }
    for (const [lineStart, group] of byLine) {
        const { end: lineEnd } = lineBounds(text, lineStart)
        const embeds = group.filter(h => h.embed)
        let rest = ''
        let at = lineStart
        for (const h of embeds) {
            rest += text.slice(at, h.start)
            at = h.end
        }
        rest += text.slice(at, lineEnd)
        const wasBlank = text.slice(lineStart, lineEnd).trim() === ''
        if (embeds.length && group.length === embeds.length && rest.trim() === '' && !wasBlank) {
            // the whole line was embeds: drop it with its newline (or, on the last line, the one before it)
            if (lineEnd < text.length) edits.push({ start: lineStart, end: lineEnd + 1, text: '' })
            else {
                let start = lineStart
                if (start > 0) start -= text[start - 2] === '\r' ? 2 : 1
                edits.push({ start, end: lineEnd, text: '' })
            }
            continue
        }
        for (const h of group) {
            if (h.embed) {
                edits.push({ start: h.start, end: h.end, text: '' })
                continue
            }
            const { pipe } = innerParts(h.inner)
            const alias = pipe === -1 ? '' : h.inner.slice(pipe + 1).trim()
            edits.push({ start: h.start, end: h.end, text: alias || splitWikilinkInner(h.inner).target })
        }
    }
    edits.sort((a, b) => a.start - b.start)
    return applyEdits(text, edits)
}

const linkName = (v: unknown): string | undefined => {
    if (typeof v !== 'string') return undefined
    const m = v.trim().match(/^\[\[([^\]]+)\]\]$/)
    return splitWikilinkInner(m ? m[1]! : v).target || undefined
}

/** Add `[[to]]` to the note's `related` property. A scalar already there becomes a list holding
 *  both, a list gains an item, and a note with no frontmatter gains a block. Returns the input
 *  unchanged when `related` already names `to`, or holds something that is neither text nor a list. */
export function relateNote(text: string, to: string): string {
    checkName(to)
    const item = `[[${to}]]`
    const bom = text.startsWith('\uFEFF') ? '\uFEFF' : ''
    const body = text.slice(bom.length)
    const m = body.match(FRONTMATTER_REGEX)
    const empty = m ? null : body.match(/^---\r?\n---(\r?\n|$)/)
    const block = m ? m[0] : ''
    const spent = empty ? empty[0] : block
    const rest = body.slice(spent.length)
    let changed = false
    let ok = true
    const apply = (doc: any, data: Record<string, unknown>) => {
        const cur = data.related
        const have = cur === undefined || cur === null ? [] : Array.isArray(cur) ? cur : [cur]
        if (have.some(v => typeof v !== 'string' && v !== null)) {
            ok = false
            return { keep: true, result: block }
        }
        if (have.some(v => linkName(v) === to)) return { keep: true, result: block }
        changed = true
        if (typeof doc?.get !== 'function') {
            data.related = [...have, item]
            return { keep: true, result: '' }
        }
        const node = doc.get('related', true)
        if (node && typeof node === 'object' && Array.isArray(node.items)) node.add(doc.createNode(item))
        else if (have.length) doc.set('related', doc.createNode([...have, item]))
        else doc.set('related', doc.createNode([item]))
        return { keep: true, result: '' }
    }
    const lf = block.replace(/\r\n/g, '\n')
    const out = mutateFrontmatter(lf, apply)
    if (!changed || !ok) return text
    const crlf = spent ? spent.includes('\r\n') : text.includes('\r\n')
    let fm = crlf ? out.replace(/\n/g, '\r\n') : out
    if (block && !/\n$/.test(block)) fm = fm.replace(/\r?\n$/, '')
    return bom + fm + rest
}

