// app/src/editor/slashMenu.ts
// Pure, DOM-free core of the `/` slash-insertion menu (Notion-style). NO CodeMirror
// imports here, so the matcher + item table + filter run under `bun test` without a
// browser — mirroring wikilink.ts / tag.ts. The CodeMirror wiring lives in slashComplete.ts.

import { writeColumns } from '../../../core/src/noteColumns'
import { columnOf, fenceReader, opensFence, type FenceLine } from './fences'

/** One insertable thing offered by the `/` menu. `snippet` is the literal text to insert,
 *  with a single `$0` marking where the caret lands (see parseSnippet); `keywords` widen
 *  what the user can type after `/` to find it; `reTrigger` re-opens autocomplete after the
 *  insert (so e.g. a fresh `[[` hands off to the wikilink source); `when: "docStart"` limits
 *  the item to the very top of the document (frontmatter must be the first thing in a file);
 *  `action` opts an item OUT of the plain snippet-insert apply path in slashComplete.ts:
 *  `"queryBuilder"` opens the no-code QueryBuilder modal and `"template"` the template picker,
 *  instead of inserting `snippet` verbatim (kept as `''` for items with an action, since it is
 *  unused). Both are offered only in a note. */
export interface SlashItem {
    id: string
    label: string
    icon: string // icon NAME (resolved lazily by the completion display)
    info: string // tooltip shown beside the row
    keywords: string[]
    snippet: string
    reTrigger?: boolean
    when?: 'docStart'
    action?: 'queryBuilder' | 'template'
    /** Offered only in a note's own text and its columns: not in a table cell or the chat box. */
    columns?: true
    /** A live part of a page: also under Add a part in the right-click menu. */
    part?: true
    /** Not a part, but a block or embed only a note editor draws: offered, like a part, only where
     *  `takesParts` is set. */
    noteDrawn?: true
    /** Where it goes when picked on a task line, whose checkbox makes words of what follows it: in those
     *  words, or under the task and in its item. By default under the task at the margin, where a note draws it. */
    onTask?: 'words' | 'item'
}

// The trigger: ignoring leading indentation, an optional list/number marker and a task's checkbox, the `/`
// must be the FIRST content character on the line (Notion-style). This is what keeps the
// menu from firing on mid-text slashes — `and/or`, file paths, `TODO: 6/9` — while still
// working after a `- ` bullet, a `1. ` number or a `- [ ] `. The query after the `/` is word chars only,
// so a space (or any non-word char) closes the menu.
const SLASH = /^(\s*(?:(?:[-*+]|\d+[.)])\s+(?:\[.\]\s+)?)?)\/(\w*)$/

/** Match the text before the caret against the slash trigger. `from` is the column of the
 *  `/` itself (so the replaced range covers `/query`); `query` is the word typed after it. */
export function matchSlashPrefix(
    textBefore: string,
): { from: number; query: string } | null {
    const m = textBefore.match(SLASH)
    if (!m) return null
    return { from: m[1].length, query: m[2] }
}

/** Split a snippet on its `$0` caret marker into the literal text + the caret offset into
 *  that text. No marker ⇒ caret at the end. Pure, so it's unit-tested directly. */
export function parseSnippet(raw: string): { text: string; caret: number } {
    const i = raw.indexOf('$0')
    if (i === -1) return { text: raw, caret: raw.length }
    return { text: raw.slice(0, i) + raw.slice(i + 2), caret: i }
}

/** Whether line `index` is in a fenced code block, where the slash menu (which inserts markdown)
 *  stays quiet. A ```query fence counts too. */
export function inCodeFence(lines: string[], index: number): boolean {
    const read = fenceReader()
    let kind: FenceLine = null
    for (const line of lines.slice(0, index + 1)) kind = read(line)
    return kind === 'body' || kind === 'close'
}

/** A fenced snippet put after `before` on its line, where that is only a list item's marker or
 *  indentation: the lines under it stand under it, as the item ends its code otherwise. */
export function underItem(snippet: { text: string; caret: number }, before: string): { text: string; caret: number } {
    const lead = /^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*/.exec(before)![0]
    if (!lead || lead !== before || !opensFence(snippet.text.split('\n')[0]!)) return snippet
    const pad = '\n' + lead.replace(/[^\t]/g, ' ')
    const upTo = snippet.text.slice(0, snippet.caret)
    return { text: snippet.text.replaceAll('\n', pad), caret: upTo.replaceAll('\n', pad).length }
}

/** What stands before the `/` on a task line: its item's marker, then its checkbox. */
const TASK_LEAD = /^(\s*(?:[-*+]|\d+[.)])\s+)\[.\]\s+$/

export const onTaskLine = (before: string): boolean => TASK_LEAD.test(before)

/** The last line (1-based) of the task on line `n`: its subtasks and the words under it are indented more. */
export function taskEnd(line: (n: number) => string, lines: number, n: number): number {
    const indent = (text: string) => columnOf(/^[ \t]*/.exec(text)![0])
    const own = indent(line(n))
    let last = n
    for (let k = n + 1; k <= lines; k++) {
        if (!line(k).trim()) continue
        if (indent(line(k)) <= own) break
        last = k
    }
    return last
}

/** A snippet for the line under the task that `before` starts: at the margin, or `inItem` under its text. */
export function underTask(
    snippet: { text: string; caret: number },
    before: string,
    inItem: boolean,
): { text: string; caret: number } {
    const pad = '\n' + (inItem ? TASK_LEAD.exec(before)![1]!.replace(/[^\t]/g, ' ') : '')
    const at = (text: string) => pad + text.replaceAll('\n', pad)
    return { text: at(snippet.text), caret: at(snippet.text.slice(0, snippet.caret)).length }
}

// Is `needle` a subsequence of `hay` (chars in order, gaps allowed)? Both lowercased by the
// caller. This is the loosest match tier, so `tbl` finds "table" and `h1` finds "Heading 1".
function isSubsequence(needle: string, hay: string): boolean {
    let j = 0
    for (let i = 0; i < hay.length && j < needle.length; i++) {
        if (hay[i] === needle[j]) j++
    }
    return j === needle.length
}

/** Rank + filter the items for a typed query. We do our own matching (not CM's label-only
 *  filter) so keywords count too. Tiers: exact label/keyword (0) > prefix (1) > subsequence
 *  (2), and in each the label beats a keyword; ties keep declared order. Empty query returns everything in declared order. */
export function filterSlashItems(
    items: SlashItem[],
    query: string,
): SlashItem[] {
    const q = query.toLowerCase()
    if (!q) return items.slice()
    const scored: Array<{ item: SlashItem; score: number; idx: number }> = []
    items.forEach((item, idx) => {
        const cands = [
            item.label.toLowerCase(),
            ...item.keywords.map(k => k.toLowerCase()),
        ]
        let best = Infinity
        cands.forEach((c, i) => {
            const tier = c === q ? 0 : c.startsWith(q) ? 1 : isSubsequence(q, c) ? 2 : Infinity
            best = Math.min(best, tier + (i ? 0.5 : 0))
        })
        if (best !== Infinity) scored.push({ item, score: best, idx })
    })
    scored.sort((a, b) => a.score - b.score || a.idx - b.idx)
    return scored.map(s => s.item)
}

// Draws as it is, so what to change is plain.
const PLOT = `\`\`\`vega-lite
{
  "data": { "values": [{ "x": 1, "y": 2 }, { "x": 2, "y": 5 }, { "x": 3, "y": 9 }] },
  "mark": { "type": "line", "point": true },
  "encoding": {
    "x": { "field": "x", "type": "quantitative" },
    "y": { "field": "y", "type": "quantitative", "title": "$y = f(x)$" }
  }
}
\`\`\``

// The catalog. `$0` marks the caret. Order here is the order shown for an empty `/`.
export const SLASH_ITEMS: SlashItem[] = [
    {
        id: 'h1',
        label: 'Heading 1',
        icon: 'Heading1',
        info: 'Big section heading.',
        keywords: ['heading', 'h1', 'title'],
        snippet: '# $0',
    },
    {
        id: 'h2',
        label: 'Heading 2',
        icon: 'Heading2',
        info: 'Medium section heading.',
        keywords: ['heading', 'h2', 'subtitle'],
        snippet: '## $0',
    },
    {
        id: 'h3',
        label: 'Heading 3',
        icon: 'Heading3',
        info: 'Small section heading.',
        keywords: ['heading', 'h3'],
        snippet: '### $0',
    },
    {
        id: 'ul',
        label: 'Bullet list',
        icon: 'List',
        info: 'Unordered list item.',
        keywords: ['bullet', 'list', 'unordered', 'ul'],
        snippet: '- $0',
        onTask: 'item',
    },
    {
        id: 'ol',
        label: 'Numbered list',
        icon: 'ListOrdered',
        info: 'Ordered list item.',
        keywords: ['numbered', 'list', 'ordered', 'ol'],
        snippet: '1. $0',
        onTask: 'item',
    },
    {
        id: 'task',
        label: 'To-do',
        icon: 'ListChecks',
        info: 'Checkbox task.',
        keywords: ['task', 'todo', 'checkbox', 'check'],
        snippet: '- [ ] $0',
        onTask: 'item',
    },
    {
        id: 'quote',
        label: 'Quote',
        icon: 'TextQuote',
        info: 'Block quote.',
        keywords: ['quote', 'blockquote', 'citation'],
        snippet: '> $0',
    },
    {
        id: 'callout',
        label: 'Callout',
        icon: 'Megaphone',
        info: 'Obsidian-style admonition callout.',
        keywords: [
            'callout',
            'admonition',
            'note',
            'warning',
            'info',
            'tip',
            'aside',
        ],
        snippet: '> [!note] $0',
    },
    {
        id: 'table',
        label: 'Table',
        icon: 'Table',
        info: 'Markdown table.',
        keywords: ['table', 'grid', 'tbl'],
        snippet: '| $0 |  |\n| --- | --- |\n|  |  |',
        onTask: 'item',
    },
    ...[2, 3, 4].map(
        (n): SlashItem => ({
            id: `columns-${n}`,
            label: `${n} columns`,
            icon: n === 2 ? 'Columns2' : 'Columns3',
            info: `${n} parts side by side.`,
            keywords: ['columns', 'side by side', 'layout', 'split', `columns${n}`],
            snippet: writeColumns(['$0', ...Array<string>(n - 1).fill('')]),
            columns: true,
        }),
    ),
    {
        id: 'code',
        label: 'Code block',
        icon: 'Code',
        info: 'Fenced code block.',
        keywords: ['code', 'fence', 'codeblock', 'snippet'],
        snippet: '```\n$0\n```',
        onTask: 'item',
    },
    {
        id: 'query',
        label: 'Query block',
        icon: 'Database',
        info: 'Embedded base / query block.',
        keywords: ['query', 'base', 'view', 'dataview', 'db'],
        snippet: '```query\n$0\n```',
        reTrigger: true,
        noteDrawn: true,
    },
    {
        id: 'query-builder',
        label: 'Query builder',
        icon: 'Database',
        info: 'Build a query block visually.',
        keywords: ['query', 'builder', 'visual', 'base', 'filter'],
        snippet: '',
        action: 'queryBuilder',
        noteDrawn: true,
    },
    {
        id: 'calendar-days',
        label: 'Calendar days',
        icon: 'Calendar',
        info: 'The next few days of a calendar or your tasks.',
        keywords: ['calendar', 'days', 'agenda', 'schedule', 'week', 'tasks', 'events'],
        snippet: '```query\ndays: 3$0\n```',
        columns: true,
        part: true,
    },
    {
        id: 'template',
        label: 'Template',
        icon: 'ClipboardList',
        info: 'Start from one of your templates or a ready-made one.',
        keywords: ['template', 'meeting', 'starter', 'boilerplate'],
        snippet: '',
        action: 'template',
    },
    {
        id: 'graph',
        label: 'Graph block',
        icon: 'Share2',
        info: 'Embedded editable graph (nodes + edges).',
        keywords: ['graph', 'diagram', 'nodes', 'edges', 'network', 'mindmap'],
        snippet: '```graph\n$0\n```',
        noteDrawn: true,
    },
    {
        id: 'math',
        label: 'Math block',
        icon: 'Sigma',
        info: 'Block LaTeX equation.',
        keywords: ['math', 'latex', 'equation', 'tex', 'formula'],
        snippet: '$$\n$0\n$$',
        onTask: 'item',
    },
    // Leading "\n" so the rule is preceded by a blank line — a "---" directly under a non-blank
    // paragraph is a SETEXT H2 underline in CommonMark/GFM (it would turn that paragraph into a
    // heading on export), not a thematic break. The blank line forces a real <hr>.
    {
        id: 'divider',
        label: 'Divider',
        icon: 'Minus',
        info: 'Horizontal rule.',
        keywords: ['divider', 'rule', 'separator', 'hr', 'horizontal'],
        snippet: '\n---\n$0',
    },
    // A lone `<!-- pagebreak -->` comment line: invisible on screen + in Obsidian, but the PDF
    // exporter (htmlToPdf) slices a new page at it. Becomes a real <div> before sanitize (which
    // strips comments) via bases/markdown.ts so the page-break survives into the rendered HTML.
    {
        id: 'pagebreak',
        label: 'Page break',
        icon: 'SeparatorHorizontal',
        info: 'Forces a new page in PDF export.',
        keywords: ['page', 'break', 'pagebreak', 'pdf', 'print'],
        snippet: '<!-- pagebreak -->\n$0',
    },
    {
        id: 'wikilink',
        label: 'Link to note',
        icon: 'Link',
        info: 'Insert a [[wikilink]].',
        keywords: ['link', 'wikilink', 'internal', 'ref', 'note'],
        snippet: '[[$0]]',
        reTrigger: true,
        onTask: 'words',
    },
    {
        id: 'note',
        label: 'Note',
        icon: 'FileText',
        info: 'Put another note here, whole and live.',
        keywords: ['page', 'note', 'embed', 'dashboard', 'combine'],
        snippet: '![[$0]]',
        reTrigger: true,
        noteDrawn: true,
        onTask: 'words',
    },
    {
        id: 'embed',
        label: 'Embed',
        icon: 'Image',
        info: 'Embed a note, image, or file.',
        keywords: ['embed', 'image', 'attachment', 'file', 'transclude'],
        snippet: '![[$0]]',
        reTrigger: true,
        noteDrawn: true,
        onTask: 'words',
    },
    {
        id: 'properties',
        label: 'Properties',
        icon: 'FileText',
        info: 'Add a frontmatter / properties block (top of the note).',
        keywords: [
            'properties',
            'frontmatter',
            'yaml',
            'metadata',
            'props',
            'tags',
        ],
        snippet: '---\ntags: $0\n---\n',
        when: 'docStart',
    },
    {
        id: 'live-graph',
        label: 'Live graph',
        icon: 'Share2',
        info: "This vault's own graph.",
        keywords: ['live', 'vault', 'brain', 'part'],
        snippet: '```live-graph\nshow: notes$0\n```',
        columns: true,
        part: true,
    },
    {
        id: 'base',
        label: 'Base',
        icon: 'Database',
        info: 'A base as it is kept: its table, cards or list, filled in on the page.',
        keywords: ['base', 'table', 'rows', 'habits', 'part'],
        snippet: '```query\nof: [[$0]]\n```',
        reTrigger: true,
        columns: true,
        part: true,
    },
    {
        id: 'gauges',
        label: 'Gauges',
        icon: 'Gauge',
        info: 'A meter for each row of a base, against a maximum.',
        keywords: ['gauge', 'meter', 'progress', 'usage', 'part'],
        snippet: '```query\nof: [[$0]]\nview: bar\nmax: 100\n```',
        reTrigger: true,
        columns: true,
        part: true,
    },
    {
        id: 'number',
        label: 'Large number',
        icon: 'Hash',
        info: 'One figure from a base.',
        keywords: ['number', 'stat', 'score', 'total', 'part'],
        snippet: '```query\nof: [[$0]]\nview: stat\n```',
        reTrigger: true,
        columns: true,
        part: true,
    },
    {
        id: 'line-chart',
        label: 'Line chart',
        icon: 'ChartLine',
        info: 'A value over time, from a base.',
        keywords: ['line', 'chart', 'history', 'trend', 'part'],
        snippet: '```query\nof: [[$0]]\nview: line\n```',
        reTrigger: true,
        columns: true,
        part: true,
    },
    {
        id: 'tree',
        label: 'Tree',
        icon: 'Network',
        info: 'Rows of a base, each under the row its parent property names.',
        keywords: ['tree', 'hierarchy', 'outline', 'parent', 'part'],
        snippet: '```query\nof: [[$0]]\nview: tree\nparent: parent\n```',
        reTrigger: true,
        columns: true,
        part: true,
    },
    {
        id: 'plot',
        label: 'Plot',
        icon: 'ChartColumn',
        info: 'A Vega-Lite plot. Its data can name a base, and $…$ in a label is math.',
        keywords: ['plot', 'vega', 'chart', 'latex', 'part'],
        snippet: PLOT,
        columns: true,
        part: true,
    },
    {
        id: 'button',
        label: 'Button',
        icon: 'Zap',
        info: 'Runs an app command, sends a message or starts a job.',
        keywords: ['button', 'action', 'command', 'part'],
        snippet: '```button\nlabel: $0open inbox\ncommand: open-inbox\n```',
        columns: true,
        part: true,
    },
]
