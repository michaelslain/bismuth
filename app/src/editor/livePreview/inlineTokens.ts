// app/src/editor/livePreview/inlineTokens.ts
import { Decoration } from '@codemirror/view'
import type { Range } from '@codemirror/state'
import { hide, syntaxMark } from '../inlineEmphasis'
import { findBismuthWords } from '../bismuthWord'
import { findBareUrls } from '../urls'
import { findSymbolEscapes } from '../inlineMath'
import { INLINE_CODE_RE, MD_LINK_RE, TAG_RE, WIKILINK_RE } from './patterns'

const code = Decoration.mark({ class: 'cm-inline-code' })
const tag = Decoration.mark({ class: 'cm-tag' })
// Every whole-word "bismuth" in prose gets the iridescent bismuth-crystal gradient
// (styled by `.cm-bismuth` in global.css's content section, shared with the reading-mode
// `.bismuth-word`).
const bismuthWord = Decoration.mark({ class: 'cm-bismuth' })

/** Tint body `#tag` spans (incl. the leading `#`) in the accent. A tag is `#` at
 *  start-of-line or after whitespace + a name by core's TAG_NAME_SRC (holds a letter, so `#42`
 *  stays plain). The
 *  mark only colors text and hides nothing, so the cursor-line reveal stays consistent
 *  with raw source either way. Heading `#`s never match (callers skip heading lines). */
export function pushTags(
    deco: Range<Decoration>[],
    text: string,
    lineFrom: number,
) {
    for (const m of text.matchAll(TAG_RE)) {
        const tagStart = lineFrom + (m.index ?? 0) + m[1].length
        deco.push(tag.range(tagStart, tagStart + m[2].length))
    }
}

/** Hide the backslash of each `\$` / `\#` escape (the way to write a literal dollar or hash that
 *  would otherwise open math or a tag) unless the caret touches it. Skips escapes inside math,
 *  raw HTML, inline code, links, bare URLs and wikilinks: those keep their source verbatim, and
 *  a hide inside another token's replace decoration would overlap it. */
export function pushSymbolEscapes(
    deco: Range<Decoration>[],
    text: string,
    lineFrom: number,
    revealsRange: (from: number, to: number) => boolean,
    math: { from: number; to: number }[],
    html: { from: number; to: number }[],
) {
    const escapes = findSymbolEscapes(text)
    if (escapes.length === 0) return
    const prot: { from: number; to: number }[] = [...math, ...html]
    const add = (a: number, len: number) =>
        prot.push({ from: lineFrom + a, to: lineFrom + a + len })
    for (const m of text.matchAll(INLINE_CODE_RE))
        add(m.index ?? 0, m[0].length)
    for (const m of text.matchAll(WIKILINK_RE)) add(m.index ?? 0, m[0].length)
    for (const m of text.matchAll(MD_LINK_RE)) add(m.index ?? 0, m[0].length)
    for (const { start, end } of findBareUrls(text)) add(start, end - start)
    for (const i of escapes) {
        const from = lineFrom + i
        if (prot.some(p => from < p.to && p.from < from + 2)) continue
        if (revealsRange(from, from + 2)) continue
        deco.push(hide.range(from, from + 1))
    }
}

/** Style every whole-word "bismuth" on a body line with the iridescent gradient — skipping any
 *  occurrence that overlaps a protected span (inline code, math, raw-HTML, markdown links, bare
 *  URLs, wikilinks, or a #tag) so the effect never lands inside code / URLs / wikilinks. `math`
 *  and `html` spans are already computed by the caller; the rest are re-scanned here with the same
 *  module regexes the per-line pass uses (cheap — viewport-gated, only when the line has a match). */
export function pushBismuth(
    deco: Range<Decoration>[],
    text: string,
    lineFrom: number,
    math: { from: number; to: number }[],
    html: { from: number; to: number }[],
) {
    const words = findBismuthWords(text)
    if (words.length === 0) return
    const prot: { from: number; to: number }[] = [...math, ...html]
    const add = (a: number, len: number) =>
        prot.push({ from: lineFrom + a, to: lineFrom + a + len })
    for (const m of text.matchAll(INLINE_CODE_RE))
        add(m.index ?? 0, m[0].length)
    for (const m of text.matchAll(WIKILINK_RE)) add(m.index ?? 0, m[0].length)
    for (const m of text.matchAll(MD_LINK_RE)) add(m.index ?? 0, m[0].length)
    for (const { start, end } of findBareUrls(text)) add(start, end - start)
    for (const m of text.matchAll(TAG_RE))
        add((m.index ?? 0) + m[1].length, m[2].length)
    for (const w of words) {
        const from = lineFrom + w.from,
            to = lineFrom + w.to
        if (prot.some(p => from < p.to && p.from < to)) continue
        deco.push(bismuthWord.range(from, to))
    }
}

/** Inline code (`` `x` ``): run-length-aware, so a backtick can live INSIDE a span. */
export function pushInlineCode(
    deco: Range<Decoration>[],
    text: string,
    lineFrom: number,
    revealsRange: (from: number, to: number) => boolean,
) {
    // inline code: run-length-aware so a backtick can live INSIDE a span. A run of N
    // backticks opens a span that closes only on the next run of EXACTLY N backticks
    // (mirrors core/src/wikilinks.ts stripCode + CommonMark). The single-backtick regex
    // (/`([^`]+)`/) couldn't do this — it closed on the first inner backtick. Kept in the
    // SAME inline-token position (before links/wikilinks) so `[[x]]` inside a code span
    // isn't styled as a wikilink. Mirrors pushInline's hide/syntaxMark fence logic.
    for (const m of text.matchAll(INLINE_CODE_RE)) {
        const s = lineFrom + (m.index ?? 0)
        const end = s + m[0].length
        const fenceLen = m[1].length
        const innerStart = s + fenceLen,
            innerEnd = end - fenceLen
        if (innerEnd <= innerStart) continue
        const onCursor = revealsRange(s, end)
        deco.push(code.range(innerStart, innerEnd))
        if (!onCursor) {
            deco.push(hide.range(s, innerStart))
            deco.push(hide.range(innerEnd, end))
        } else {
            // Revealed: the backtick fences render in dim Monaspace, not the prose serif.
            deco.push(syntaxMark.range(s, innerStart))
            deco.push(syntaxMark.range(innerEnd, end))
        }
    }
}
