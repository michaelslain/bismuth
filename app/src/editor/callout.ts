// app/src/editor/callout.ts
// Shared, DOM-free core for Obsidian-style `> [!type] Title` blockquote callouts. This is the
// SINGLE source of truth for the two surfaces that render them:
//   • HTML / PDF export + every renderMarkdown surface (bases/markdown.ts marked extension),
//   • the CodeMirror live-preview block widget (livePreview.ts).
// Pure string work only — NO CodeMirror / DOM / marked imports — so it runs under `bun test`
// like slashMenu.ts / thematicBreak.ts. The only dependency is the canonical HTML escaper.
import { escapeHtml } from '../htmlEscape'

/** A parsed callout header (`> [!type][+/-] Title`). `null` from parseCalloutHeader = not one. */
export interface CalloutHeader {
    /** Canonical type, folded from aliases; an unknown type folds to "note". */
    type: string
    /** Header title text (raw, may contain inline markdown); "" when it has none. */
    title: string
    /** Header carried a fold marker (`+`/`-`) → the callout is collapsible. */
    foldable: boolean
    /** Header carried `-` → starts collapsed (only meaningful when `foldable`). */
    collapsed: boolean
}

/** The theme colour behind a type's word: a `--<hue>` token of the active theme. */
export type CalloutHue =
    | 'blue'
    | 'teal'
    | 'violet'
    | 'success'
    | 'warning'
    | 'danger'
    | 'text-muted'

export interface CalloutMeta {
    /** Title of a foldable callout that has none of its own (capitalised canonical name). */
    label: string
    /** The hue `--callout-<type>` defaults to, through calloutInk (global.css, registered in
     *  core/src/theme/designTokens.ts; callout.test.ts pins them together). */
    hue: CalloutHue
}

/** How much of the hue the word keeps on a light theme; the rest is the text ink, so the word reads at
 *  4.5:1. A dark theme's hues clear that as they are. */
export const CALLOUT_HUE_SHARE = 0.7

/** The default of `--callout-<type>` for a type of this hue. */
export const calloutInk = (hue: CalloutHue): string =>
    `color-mix(in srgb, var(--${hue}) ${CALLOUT_HUE_SHARE * 100}%, light-dark(var(--fg), var(--${hue})))`

// Canonical types → metadata. Aliases below fold onto these keys.
export const CALLOUT_TYPES: Record<string, CalloutMeta> = {
    note: { label: 'Note', hue: 'blue' },
    tip: { label: 'Tip', hue: 'teal' },
    success: { label: 'Success', hue: 'success' },
    question: { label: 'Question', hue: 'violet' },
    warning: { label: 'Warning', hue: 'warning' },
    failure: { label: 'Failure', hue: 'danger' },
    danger: { label: 'Danger', hue: 'danger' },
    bug: { label: 'Bug', hue: 'danger' },
    example: { label: 'Example', hue: 'violet' },
    quote: { label: 'Quote', hue: 'text-muted' },
    abstract: { label: 'Abstract', hue: 'teal' },
    todo: { label: 'Todo', hue: 'blue' },
    important: { label: 'Important', hue: 'warning' },
}

// Aliases → canonical type. Anything not here (and not a canonical key) folds to "note".
const CALLOUT_ALIASES: Record<string, string> = {
    info: 'note',
    hint: 'tip',
    check: 'success',
    done: 'success',
    help: 'question',
    faq: 'question',
    caution: 'warning',
    fail: 'failure',
    error: 'danger',
    cite: 'quote',
    summary: 'abstract',
    tldr: 'abstract',
}

/** Fold a raw type string (case-insensitive) onto a canonical type; unknown → "note". */
function canonicalCalloutType(raw: string): string {
    const t = raw.trim().toLowerCase()
    // own keys only: `[!constructor]` is an unknown type, not Object.prototype's
    const own = (o: object) => Object.prototype.hasOwnProperty.call(o, t)
    if (own(CALLOUT_TYPES)) return t
    return own(CALLOUT_ALIASES) ? CALLOUT_ALIASES[t] : 'note'
}

// `> [!type][+|-] title` — the leading `>` is optional so callers may pass an already
// blockquote-stripped line or one that still carries the marker (livePreview).
const HEADER_RE =
    /^[ \t]{0,3}(?:>[ \t]?)?\[!([A-Za-z][\w-]*)\]([-+]?)[ \t]*(.*?)[ \t]*$/

/** Parse a callout header line. Returns null when the line isn't a `[!type]` callout header. */
export function parseCalloutHeader(firstLine: string): CalloutHeader | null {
    const m = HEADER_RE.exec(firstLine)
    if (!m) return null
    return {
        type: canonicalCalloutType(m[1]),
        title: m[3] ?? '',
        foldable: m[2] === '+' || m[2] === '-',
        collapsed: m[2] === '-',
    }
}

/**
 * Build a callout's HTML from its header + already-rendered body/title HTML. Shared by the marked
 * export extension and the CodeMirror widget so every surface emits the SAME markup. `bodyHtml`
 * and `titleHtml` are expected to ALREADY be safe HTML (rendered by the caller); the result is
 * still run through sanitizeHtml by the caller before injection. A foldable header → <details>.
 *
 * The type is a word (`.callout-type`) the stylesheet sets into the box's top edge, so a title is
 * drawn only when it says something else. Two callouts always draw one: a foldable callout needs a
 * row to click, and a callout with no body would be an empty box. The box itself is mounted
 * afterwards by ui/typeCallouts.ts.
 */
export function renderCalloutHtml(
    header: CalloutHeader,
    bodyHtml: string,
    titleHtml?: string,
): string {
    const type = canonicalCalloutType(header.type)
    const { label } = CALLOUT_TYPES[type]
    const hasBody = !!bodyHtml.trim()
    const ownTitle =
        !!titleHtml?.trim() &&
        header.title.trim().toLowerCase() !== label.toLowerCase()
    const title = ownTitle ? titleHtml : escapeHtml(label)
    const row =
        `<span class="callout-type">${type}</span>` +
        (ownTitle || header.foldable || !hasBody
            ? `<span class="callout-title-inner">${title}</span>`
            : '') +
        (header.foldable
            ? '<span class="callout-fold" aria-hidden="true"></span>'
            : '')
    const content = hasBody
        ? `<div class="callout-content">${bodyHtml}</div>`
        : ''
    // `--callout-color` points at the type's own token, so a theme can recolour one type;
    // `--callout-word` is the type's length in letters, which sizes the gap its word sits in.
    const attrs = `class="callout callout-${type}" data-callout="${type}" style="--callout-color:var(--callout-${type});--callout-word:${type.length}"`
    if (header.foldable) {
        const open = header.collapsed ? '' : ' open'
        return `<details ${attrs}${open}><summary class="callout-title">${row}</summary>${content}</details>`
    }
    return `<div ${attrs}><div class="callout-title">${row}</div>${content}</div>`
}

// ── Scanning (for the CodeMirror live-preview surface) ───────────────────────────────────────

export interface CalloutScan {
    /** 0-based first line index (the `> [!type]` header line). */
    fromLine: number
    /** 0-based last line index (inclusive — the final `>` body line). */
    toLine: number
    header: CalloutHeader
    /** Body markdown (blockquote-stripped, header line excluded). */
    body: string
}

const FENCE_RE = /^[ \t]*(?:```|~~~)/
const QUOTE_LINE_RE = /^[ \t]{0,3}>/

/**
 * Find callout blockquote runs in a document given its lines (0-based, no terminators). A run is a
 * maximal block of `>`-prefixed lines whose FIRST line is a callout header. Lines inside fenced
 * code are skipped (a `> [!x]` there is literal). Pure — the CodeMirror surface maps the returned
 * line indices back onto document offsets.
 */
export function scanCallouts(lines: string[]): CalloutScan[] {
    const out: CalloutScan[] = []
    let inFence = false
    let i = 0
    // Skip a leading YAML frontmatter block (`---` … `---` at the very top) so a stray `>`-prefixed
    // YAML line is never mistaken for a callout. Only when a matching close exists (else the opening
    // `---` is an ordinary thematic break and the body starts at line 0).
    if (lines.length > 0 && /^---[ \t]*$/.test(lines[0])) {
        let c = 1
        while (c < lines.length && !/^---[ \t]*$/.test(lines[c])) c++
        if (c < lines.length) i = c + 1
    }
    while (i < lines.length) {
        if (FENCE_RE.test(lines[i])) {
            inFence = !inFence
            i++
            continue
        }
        if (!inFence && QUOTE_LINE_RE.test(lines[i])) {
            const header = parseCalloutHeader(lines[i])
            if (header) {
                let j = i
                while (j + 1 < lines.length && QUOTE_LINE_RE.test(lines[j + 1]))
                    j++
                const body = lines
                    .slice(i + 1, j + 1)
                    .map(l => l.replace(/^[ \t]{0,3}>[ \t]?/, ''))
                    .join('\n')
                out.push({ fromLine: i, toLine: j, header, body })
                i = j + 1
                continue
            }
        }
        i++
    }
    return out
}
