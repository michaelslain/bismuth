// app/src/export/listMarkers.ts
// Writes a rendered note's list markers as REAL TEXT in the app's own register, so an export's lists
// read like the editor's: `•` / `◦` bullets by depth, right-aligned numbers, and a task's
// `[ ]` / `[x]` / `[/]` / `[-]` bracket box in place of a native checkbox.
//
// Markers are text, never a native `::marker` or `<input>`, because every export engine paints text
// where the browser lays it out: html2canvas (the PNG, and the PDF outside the desktop app) draws a
// native marker as its own glyph in its own spot, and a native checkbox as a grey OS box.
//
// Pure string work over marked's output, with no DOM: the cli runs the same export headless.
// htmlTemplate.ts styles the classes written here (`exportListCss`).

/** The app's list geometry, in the line's em (editor/livePreview/listMetrics.ts): the marker
 *  column, the step each level indents by, and the gap between a marker and its text. */
export const LIST_GUTTER_EM = 2.2
export const LIST_STEP_EM = 1.6
export const LIST_GAP_EM = 0.62

export type TaskStatus = 'todo' | 'done' | 'doing' | 'cancelled'

const STATUS_OF: Record<string, TaskStatus> = {
    ' ': 'todo',
    x: 'done',
    X: 'done',
    '/': 'doing',
    '-': 'cancelled',
}

const BOX_OF: Record<TaskStatus, string> = {
    todo: '[ ]',
    done: '[x]',
    doing: '[/]',
    cancelled: '[-]',
}

/** The editor's bullet for a list `depth` levels deep (0 = top level): `•`, then `◦`, alternating. */
export function bulletGlyph(depth: number): string {
    return depth % 2 === 0 ? '•' : '◦'
}

type List = { ordered: boolean; next: number }

const TAG = /<(\/?)(ul|ol|li)\b([^>]*)>/gi
// What may open a list item's first line: an optional `<p>` (a loose item), then a GFM checkbox or
// the literal bracket of a status marked has no checkbox for.
const LEAD = /^(\s*<p>)?(\s*)/
const CHECKBOX = /^<input\b[^>]*\btype="checkbox"[^>]*>\s?/i
const BRACKET = /^\[([ xX/-])\]\s/
// Where an item's first line of inline content ends.
const LINE_END = /<(?:ul|ol)\b|<\/li>|<\/p>/i

function withClass(attrs: string, cls: string): string {
    const m = /\bclass="([^"]*)"/.exec(attrs)
    if (m) return attrs.replace(m[0], `class="${m[1]} ${cls}"`)
    return ` class="${cls}"${attrs}`
}

function attr(attrs: string, name: string): string | undefined {
    return new RegExp(`\\b${name}="([^"]*)"`).exec(attrs)?.[1]
}

/**
 * Rewrite every `<ul>`/`<ol>` in a rendered note body so each item carries its marker as a text
 * span (`bismuth-li-mk`), or a task's bracket box (`bismuth-task-box`, its text wrapped in
 * `bismuth-task-text` so a done or cancelled task strikes only its own line). Lists get
 * `bismuth-list` and items `bismuth-li`, which `exportListCss` draws in the app's geometry.
 */
export function typeListMarkers(html: string): string {
    const stack: List[] = []
    let out = ''
    let last = 0
    TAG.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = TAG.exec(html))) {
        const [whole, close, name, attrs] = m
        out += html.slice(last, m.index)
        last = m.index + whole.length
        const tag = name.toLowerCase()
        if (tag !== 'li') {
            if (close) {
                stack.pop()
                out += whole
            } else {
                const start = Number(attr(attrs, 'start') ?? 1)
                stack.push({
                    ordered: tag === 'ol',
                    next: Number.isFinite(start) ? start : 1,
                })
                out += `<${tag}${withClass(attrs, 'bismuth-list')}>`
            }
            continue
        }
        const list = stack[stack.length - 1]
        if (close || !list) {
            out += whole
            continue
        }
        const value = Number(attr(attrs, 'value'))
        if (Number.isFinite(value) && attr(attrs, 'value') !== undefined)
            list.next = value
        const n = list.next++
        // Look at what the item opens with, to place the marker inside a loose item's `<p>` and to
        // swap a task's checkbox (or bracket) for the box.
        const rest = html.slice(last)
        const lead = LEAD.exec(rest)!
        const after = rest.slice(lead[0].length)
        const box = CHECKBOX.exec(after)
        const bracket = box ? null : BRACKET.exec(after)
        let status: TaskStatus | null = null
        let consumed = 0
        if (box) {
            status = /\bchecked\b/i.test(box[0]) ? 'done' : 'todo'
            consumed = box[0].length
        } else if (bracket) {
            status = STATUS_OF[bracket[1]]
            consumed = bracket[0].length
        }
        if (status) {
            const body = after.slice(consumed)
            const end = LINE_END.exec(body)?.index ?? body.length
            out +=
                `<li${withClass(attrs, 'bismuth-li bismuth-task')} data-status="${status}">` +
                lead[0] +
                `<span class="bismuth-task-box" data-status="${status}" aria-hidden="true">${BOX_OF[status]}</span>` +
                `<span class="bismuth-task-text">${body.slice(0, end)}</span>`
            last += lead[0].length + consumed + end
            continue
        }
        const depth = stack.length - 1
        const marker = list.ordered
            ? `<span class="bismuth-li-mk bismuth-li-num" aria-hidden="true">${n}.</span>`
            : `<span class="bismuth-li-mk" aria-hidden="true">${bulletGlyph(depth)}</span>`
        out += `<li${withClass(attrs, 'bismuth-li')}>` + lead[0] + marker
        last += lead[0].length
    }
    return out + html.slice(last)
}

/** The palette inks the list styles read (a subset of ThemePalette, so this stays a pure module). */
export type ListInks = {
    fg: string
    accent: string
    textMuted: string
    faint: string
    monoFont: string
}

/**
 * The stylesheet for `typeListMarkers`' classes, in the editor's geometry and inks
 * (editor/livePreview/listTheme.ts and taskTheme.ts): a LIST_GUTTER_EM marker column hanging left of
 * the text, each level LIST_STEP_EM further in, bullets at half the text ink and numbers at 70%,
 * a task's box in the mono face at the code size (`[ ]` muted, `[x]` and `[/]` accent, `[-]`
 * faint), and a done or cancelled task's own line struck through in the muted ink. `rule` is the
 * document's line pitch in px (a loose list keeps one rule between its items and a list one rule
 * after it, as the editor keeps the blank line), `codePx` the mono size and `bodyPx` the text size the column is cut to.
 */
export function exportListCss(
    p: ListInks,
    rule: number,
    codePx: number,
    bodyPx: number,
): string {
    const g = LIST_GUTTER_EM
    const boxPx = Math.round(g * bodyPx * 100) / 100
    return `
  .bismuth-list { list-style: none; margin: 0; padding: 0; }
  /* A blank line after a list is one row, as after a paragraph: a top-level list ends on a rule. */
  :not(.bismuth-li) > .bismuth-list { margin-bottom: ${rule}px; }
  .bismuth-li { padding-left: ${g}em; }
  .bismuth-li > .bismuth-list { margin-left: -${Math.round((g - LIST_STEP_EM) * 1000) / 1000}em; }
  .bismuth-li:not(:last-child) > p:last-of-type { margin-bottom: ${rule}px; }
  .bismuth-li-mk { display: inline-block; width: ${g}em; margin-left: -${g}em; box-sizing: border-box;
    padding-right: ${LIST_GAP_EM}em; text-align: right; white-space: nowrap; text-indent: 0;
    color: color-mix(in srgb, ${p.fg} 50%, transparent); }
  .bismuth-li-num { width: max-content; min-width: ${g}em; color: color-mix(in srgb, ${p.fg} 70%, transparent); }
  /* The box is mono at the code size, so its column is sized in the LINE's em, in px: an em on
     the box itself would be the smaller mono em, and the text would start left of a bullet's. */
  .bismuth-task-box { display: inline-block; width: ${boxPx}px; box-sizing: border-box;
    margin-left: -${boxPx}px; text-align: left; white-space: nowrap; text-indent: 0;
    font-family: ${p.monoFont}; font-size: ${codePx}px; line-height: 1; color: ${p.textMuted}; }
  .bismuth-task-box[data-status="done"], .bismuth-task-box[data-status="doing"] { color: ${p.accent}; }
  .bismuth-task-box[data-status="cancelled"] { color: ${p.faint}; }
  .bismuth-task[data-status="done"] > .bismuth-task-text,
  .bismuth-task[data-status="done"] > p > .bismuth-task-text,
  .bismuth-task[data-status="cancelled"] > .bismuth-task-text,
  .bismuth-task[data-status="cancelled"] > p > .bismuth-task-text { text-decoration: line-through; color: ${p.textMuted}; }`
}
