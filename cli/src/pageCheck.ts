// `bismuth note check`: what is wrong in a page, a note built from parts (docs/editor/page-parts.md).
// An error is a part that does not draw, or draws without something it was told; a warning is a look
// that does not follow the theme (pageLook.ts). Every part is read by the code that draws it, so the
// answer is the app's own. Loaded on use: it reaches the plot and editor modules.
import { fenceReader } from '../../app/src/editor/fences'
import { LIVE_GRAPH_LANG, LIVE_GRAPH_SHOW, readLiveGraph } from '../../app/src/editor/liveGraphSpec'
import { noBase } from '../../app/src/editor/plotData'
import { readPlotSpec } from '../../app/src/editor/vegaSpec'
import { kindForTarget } from '../../app/src/editor/embedSpec'
import { isBaseText } from '../../core/src/bases/baseFile'
import { BASE_EXT, isBasePath } from '../../core/src/bases/basePath'
import { configLayoutGiven, parseBase } from '../../core/src/bases/parse'
import { PART_KEYS, unreadPartKeys, unquoted } from '../../core/src/bases/partOptions'
import { resolveProperty, runView } from '../../core/src/bases/query'
import { flatEntries, parseQueryBlock } from '../../core/src/bases/queryBlock'
import { configQueryProblems, flatQueryProblems, isConfigBlock, keyLine } from '../../core/src/bases/queryProblems'
import { mergeQueryConfig, mergeQueryView } from '../../core/src/bases/queryView'
import { normalizeStoredTaskRow } from '../../core/src/bases/taskRow'
import { viewMode, type BaseConfig, type Row } from '../../core/src/bases/types'
import { BUTTON_FENCE_LANG, parseButtonBlock } from '../../core/src/buttons/buttonBlock'
import { listFiles, readNote } from '../../core/src/files'
import { parseGraphBlock } from '../../core/src/graphBlock'
import { findColumns, isColumnsMarker } from '../../core/src/noteColumns'
import { findSectionLines } from '../../core/src/noteSection'
import { parseComments } from '../../core/src/noteComments'
import { pageWidthOf } from '../../core/src/pageWidth'
import { parseFrontmatter } from '../../core/src/frontmatter'
import { readDaemonEnabledSync } from '../../core/src/settings'
import { agentDenyEntries, filterByPath } from '../../core/src/visibilityFilter'
import { splitWikilinkInner } from '../../core/src/wikilinkParts'
import { baseOf, pickByBase } from '../../core/src/linkTarget'
import { validateBaseText } from './baseValidate'
import { readBaseRef, readSourceRows } from './baseRef'
import { baseReader, plotProblems } from './commands/plot'
import { htmlLook, plotLook } from './pageLook'

/** `line` is the note's own, from 1. */
export type PageProblem = { line: number; part: string; message: string }
export type PageReport = { parts: number; errors: PageProblem[]; warnings: PageProblem[] }

type Fence = { line: number; lang: string; opener: string; body: string; closed: boolean }

/** The blocks a page draws, by the language their fence names. */
const PARTS = ['query', LIVE_GRAPH_LANG, 'vega-lite', BUTTON_FENCE_LANG, 'graph', 'mermaid']

/** The parts a callout draws too. */
const DIAGRAMS = ['vega-lite', 'mermaid']

/** Languages that name no part, and the one that was meant. */
const MEANT = new Map(Object.entries({
    base: 'query',
    bases: 'query',
    view: 'query',
    tasks: 'query',
    dataview: 'query',
    'live graph': LIVE_GRAPH_LANG,
    livegraph: LIVE_GRAPH_LANG,
    live_graph: LIVE_GRAPH_LANG,
    vega: 'vega-lite',
    vegalite: 'vega-lite',
    chart: 'vega-lite',
    plot: 'vega-lite',
    buttons: BUTTON_FENCE_LANG,
}))

/** A comment meant as a columns line: the word with nothing but widths, a place or an ending. A
 *  comment that goes on in other words is only a comment. */
const COLUMNS_LIKE =
    /<!--\s{0,9}(?:\/|end[ -]?|start[ -]?)?\s{0,9}columns?\b(?:[\s\d.:;,|/%x-]|fr\b|px\b|left|right|middle|center|start|begin|end|break|next|first|second|third|last|one|two|three|four){0,40}-->/i

/** The openings a button block has besides the exact one: `scanButtonFences` reads all of these. */
const BUTTON_OPENER = new RegExp(`^ {0,3}(?:\`{3,}|~{3,})${BUTTON_FENCE_LANG}$`)

/** The text with every HTML comment blanked out, line for line. */
function withoutComments(text: string): string {
    let out = ''
    let from = 0
    for (;;) {
        const at = text.indexOf('<!--', from)
        const end = at < 0 ? -1 : text.indexOf('-->', at + 4)
        if (end < 0) return out + text.slice(from)
        out += text.slice(from, at) + text.slice(at, end + 3).replace(/[^\n]/g, ' ')
        from = end + 3
    }
}

/** What a fence's opening line calls its block. */
function langOf(opener: string): string {
    const info = opener.trim().replace(/^[`~]+/, '').trim().toLowerCase()
    return MEANT.has(info) ? info : info.split(/\s/)[0]!
}

/** The keys that name a property this view reads, by the rules of what draws it. */
function columnKeys(view: BaseConfig['view']): ('x' | 'y' | 'max' | 'parent' | 'dot')[] {
    const counts = view.aggregate === 'count'
    switch (view.type) {
        case 'bar':
            return view.max === undefined && counts ? ['x'] : ['x', 'y', 'max']
        case 'line':
            return counts ? ['x'] : ['x', 'y']
        case 'stat':
            return counts || view.stats?.length ? [] : ['y']
        // Pressing a day of a new heatmap writes its first `y`.
        case 'heatmap':
            return ['x']
        case 'tree':
            return ['parent', 'dot']
        default:
            return []
    }
}

export async function checkPage(vault: string, path: string, text: string): Promise<PageReport> {
    const report: PageReport = { parts: 0, errors: [], warnings: [] }
    const error = (line: number, part: string, message: string) => report.errors.push({ line, part, message })
    const warn = (line: number, part: string, message: string) => report.warnings.push({ line, part, message })

    // Throws when visibility cannot be determined: fail closed, never caught.
    const deny = await agentDenyEntries(vault)
    const lines = text.split(/\r?\n/)

    const width = parseFrontmatter(text).data['page-width']
    if (width !== undefined && width !== null && !pageWidthOf(text)) {
        const at = lines.findIndex(l => /^page-width\s*:/.test(l))
        error(Math.max(at, 0) + 1, 'page-width', `${String(width)} is not wide, full or a number of pixels, so the note keeps its ordinary width`)
    }
    if (lines[0]?.trimEnd() === '---') {
        const end = lines.findIndex((l, i) => i > 0 && l.trimEnd() === '---')
        if (end > 0) lines.fill('', 0, end + 1)
    }

    // What is left once every block and columns line is read: the page's own text, line for line.
    const prose = [...lines]
    const fences: Fence[] = []
    readParts(lines, 0)

    /** Reads the lines from `base` on, then each column on its own, as the editor draws them. */
    function readParts(own: string[], base: number): void {
        const blocks = findColumns(own)
        const around = [...own]
        for (const b of blocks) {
            report.parts++
            around.fill('', b.open, b.close + 1)
            const written = (/([\d.]+(?::[\d.]+)*)\s*-->/.exec(own[b.open]!)?.[1] ?? '').split(':').filter(Boolean)
            if (written.length > b.columns.length)
                error(base + b.open + 1, 'columns', `${written.length} widths for ${b.columns.length} columns, write one for each`)
            for (const n of [b.open, ...b.breaks, b.close]) prose[base + n] = ''
        }
        const read = fenceReader()
        let open: Fence | null = null
        let unclosedColumns = false
        around.forEach((line, i) => {
            const kind = read(line)
            const n = base + i
            if (kind) prose[n] = ''
            if (kind === 'open') {
                open = { line: n + 1, lang: langOf(line), opener: line.trimEnd(), body: '', closed: false }
                fences.push(open)
            } else if (kind === 'body') open!.body += (open!.body || n > open!.line ? '\n' : '') + line
            else if (kind === 'close') open!.closed = true
            else if (isColumnsMarker(line)) {
                if (/<!--\s*columns/i.test(line)) {
                    unclosedColumns = true
                    error(n + 1, 'columns', 'nothing closes these columns, add <!-- /columns --> under them')
                } else if (!unclosedColumns)
                    error(n + 1, 'columns', `${line.trim()} has no <!-- columns --> line above it`)
                prose[n] = ''
            }
        })
        for (const b of blocks)
            for (const c of b.columns) readParts(own.slice(c.from, c.to), base + c.from)
    }

    // A block in a quote is code, and none of it is the page's text. A callout draws its diagrams.
    const shown = withoutComments(prose.join('\n')).split('\n')
    let quote: { read: ReturnType<typeof fenceReader>; callout: boolean } | null = null
    prose.forEach((line, i) => {
        const inner = /^\s*>/.test(line) ? line.replace(/^(?:\s*>)+ ?/, '') : null
        if (inner === null) return void (quote = null)
        quote ??= { read: fenceReader(), callout: false }
        // A callout starts at its header, which may come partway down a quote.
        quote.callout ||= /^\s*\[!/.test(inner)
        const kind = quote.read(inner)
        if (!kind) return
        prose[i] = ''
        const lang = kind === 'open' && shown[i]!.trim() ? langOf(inner) : ''
        if (PARTS.includes(lang) && !(quote.callout && DIAGRAMS.includes(lang)))
            error(i + 1, lang, 'shows as code inside a quote, move it out')
    })
    // Every fence is blank by now, so what is left of code is inline.
    const inked = prose.join('\n').replace(/(`+)(?:(?!\1)[^\n])*?\1/g, code => ' '.repeat(code.length))
    // The margin's comments are not on the page either: from the first `%%` to the last.
    const own = parseComments(inked).reduce(
        (all, { body }) => all.slice(0, body.from) + all.slice(body.from, body.to).replace(/[^\n]/g, ' ') + all.slice(body.to),
        inked,
    )
    own.split('\n').forEach((line, i) => {
        if (COLUMNS_LIKE.test(line))
            error(i + 1, 'columns', `${line.trim()} is not a columns line: write <!-- columns 2:1 -->, <!-- column --> or <!-- /columns --> on a line of its own`)
    })
    const page = withoutComments(own)

    const files = filterByPath(await listFiles(vault), deny, p => p)
    const notes = files.filter(f => f.endsWith('.md')).map(f => f.slice(0, -3).toLowerCase())
    const named = (ids: string[], want: string) => ids.some(id => id === want || id.split('/').pop() === want)
    const readBase = baseReader(vault)

    for (const f of fences) {
        const meant = MEANT.get(f.lang)
        if (meant) {
            error(f.line, f.lang, `\`\`\`${f.lang} is not a part and shows as code, write \`\`\`${meant}`)
            continue
        }
        if (!PARTS.includes(f.lang)) {
            if (!f.closed) error(f.line, 'code', 'nothing closes this block, so everything under it is code')
            continue
        }
        report.parts++
        if (!f.closed) {
            error(f.line, f.lang, 'nothing closes this block, so it shows as code: end it with a line of ```')
            continue
        }
        if (f.opener !== `\`\`\`${f.lang}` && !BUTTON_OPENER.test(f.opener)) {
            error(f.line, f.lang, `shows as code: the opening line has to be exactly \`\`\`${f.lang}, not indented`)
            continue
        }
        // The first line of the body, where a problem of the whole block is reported.
        const at = f.line + 1
        if (f.lang === 'query') await checkQuery(f.body, at)
        else if (f.lang === LIVE_GRAPH_LANG) checkLiveGraph(f.body, at)
        else if (f.lang === BUTTON_FENCE_LANG) {
            const { error: problem } = parseButtonBlock(f.body)
            if (problem) error(at, f.lang, problem)
        } else if (f.lang === 'graph')
            for (const e of parseGraphBlock(f.body).errors) error(at + e.line - 1, f.lang, e.message)
        else if (f.lang === 'vega-lite') {
            const { problems } = await plotProblems(f.body, true, readBase)
            for (const p of problems) error(at, f.lang, p.error)
            if (!problems.length) for (const look of plotLook(readPlotSpec(f.body))) warn(at, f.lang, look)
        }
    }

    function checkLiveGraph(body: string, at: number): void {
        const { error: problem, around, mode } = readLiveGraph(body, path)
        if (problem) return void error(at, LIVE_GRAPH_LANG, problem)
        const raw = Object.fromEntries(flatEntries(body).map(e => [e.key ?? '', unquoted(e.value)]))
        for (const key of unreadPartKeys(raw))
            if (key === 'title' || key === 'frame') error(at, LIVE_GRAPH_LANG, `${key}: ${raw[key]} is not ${PART_KEYS[key]}`)
        if (around && !named(notes, around.toLowerCase()))
            error(at, LIVE_GRAPH_LANG, `around: there is no note called ${around}`)
        if (mode !== LIVE_GRAPH_SHOW.notes && !readDaemonEnabledSync(vault))
            error(at, LIVE_GRAPH_LANG, 'show: the memory graph needs the daemon, which is off in this vault')
    }

    async function checkQuery(body: string, at: number): Promise<void> {
        const say = (message: string, line = 0) => error(at + line, 'query', message)
        if (isConfigBlock(body)) {
            const problems = configQueryProblems(body)
            for (const p of problems) say(p.message, p.line)
            // Blank lines put the block's first line at its own line of the note, which is the line a
            // validation message names.
            const found = await validateBaseText(vault, path, `---\n${'\n'.repeat(at - 2)}${body}\n---\n`)
            const lines = body.split('\n')
            const lineOfKey = (key: string) => Math.max(keyLine(lines, key), 0)
            // A message about one expression quotes it first, and stands on the line that holds it.
            const lineOfMessage = (message: string) => {
                const expr = /^\S+: "(.+)"(?: failed to parse|: )/.exec(message)?.[1]
                const own = expr === undefined ? -1 : lines.findIndex(l => l.includes(expr))
                return own >= 0 ? own : lineOfKey(/^\w*/.exec(message)![0])
            }
            for (const message of found) {
                const named = /\(line (\d+)\)/.exec(message)?.[1]
                say(message, named ? Number(named) - at : lineOfMessage(message))
            }
            if (problems.length || found.length) return
            const config = parseBase(body)
            const spec = config.source ?? { kind: 'notes' as const }
            const base = spec.kind === 'base' && spec.ref ? await readBaseRef(vault, spec.ref) : null
            await checkColumns(
                base ? mergeQueryConfig(base.config, config, configLayoutGiven(body)) : config,
                base ? base.rows : () => readSourceRows(vault, spec),
                (message, key) => say(message, lineOfKey(key)),
            )
            return
        }
        for (const p of flatQueryProblems(body)) say(p.message, p.line)
        const block = parseQueryBlock(body)
        const lineOf = (key: string) => flatEntries(body).findLast(e => e.key === key)?.line ?? 0
        if (block.source?.kind === 'tasks' && block.source.from && !(await readBaseRef(vault, block.source.from)))
            say(`from: ${noBase(block.source.from)}`, lineOf('from'))
        if (block.source?.kind === 'tasks')
            return checkColumns(
                { view: mergeQueryView({ type: block.as }, block) },
                () => readSourceRows(vault, block.source!),
                (message, key) => say(message, lineOf(key)),
            )
        if (block.source?.kind !== 'base' || !block.source.ref) return
        const refs = [block.source.ref, ...(block.with ?? [])]
        for (const [i, ref] of refs.entries()) {
            const base = await readBaseRef(vault, ref)
            if (!base) {
                say(`of: ${noBase(ref)}`, lineOf('of'))
                continue
            }
            const own = await validateBaseText(vault, base.path, base.text)
            for (const message of own)
                say(`of: ${base.path} has a problem of its own: ${message}`, lineOf('of'))
            // The block's own layout counts for the first base; the rest are drawn into its days.
            const view = i === 0 ? mergeQueryView(base.config.view, block) : base.config.view
            if (block.days) {
                if (view.type !== 'calendar') say(`days: ${ref} is not a calendar`, lineOf('days'))
            } else if (i === 0 && !own.length) {
                await checkColumns({ ...base.config, view }, base.rows, (message, key) =>
                    say(message, lineOf(key)),
                )
            }
        }
    }

    /** A property a chart, gauge or tree reads that no row has: it draws empty, without a word. */
    async function checkColumns(
        config: BaseConfig,
        readRows: () => Promise<Row[]>,
        say: (message: string, key: string) => void,
    ): Promise<void> {
        const { view } = config
        const written = columnKeys(view).flatMap(key => {
            const name = view[key]
            if (typeof name !== 'string' || !name || name.startsWith('this.')) return []
            // One the base declares is a column still to be filled in.
            const bare = name.replace(/^note\./, '')
            return config.properties?.[bare] || config.schema?.[bare] ? [] : [{ key, name }]
        })
        if (!written.length) return
        const read = await readRows()
        const stored = viewMode(view) === 'tasks' ? read.map(normalizeStoredTaskRow) : read
        const rows = runView({ ...config, view: { ...view, limit: undefined } }, stored).groups.flatMap(g => g.rows)
        if (!rows.length) return
        for (const { key, name } of written)
            if (rows.every(r => resolveProperty(name, r) === undefined)) say(`${key}: no row has "${name}"`, key)
    }

    // Embeds. A plain link to a note not written yet is no mistake, but an embed of one shows nothing.
    const noteIds = files.filter(f => f.endsWith('.md')).map(f => f.slice(0, -3))
    const baseIds = files.filter(isBasePath).map(f => f.slice(0, -BASE_EXT.length))
    const pick = (ids: string[], id: string) => (ids.includes(id) ? id : pickByBase(id, ids))
    const embedProblem = async (target: string, section: string | undefined, line: number): Promise<string | undefined> => {
        const kind = kindForTarget(target)
        if (kind === null || /\.sheet$/i.test(target)) return `${target} cannot be shown inside a note`
        // Media are found by file name wherever they are, as the app finds them.
        if (kind !== 'note')
            return files.some(f => f.toLowerCase() === target.toLowerCase() || baseOf(f) === baseOf(target)) ? undefined : `there is no file called ${target}`
        const id = pick(noteIds, target.replace(/\.md$/i, ''))
        if (id === undefined)
            return pick(baseIds, target.replace(/\.base\.jsonl$/, '')) === undefined ? `there is no note called ${target}` : undefined
        const self = `${id}.md` === path
        if (!section) return self ? 'this is the page itself, which cannot be shown inside itself' : undefined
        const text = self ? page : await readNote(vault, `${id}.md`)
        if (isBaseText(text)) return undefined
        const at = findSectionLines(text.split('\n'), section)
        if (!at) return section.startsWith('^') ? `there is no block marked ${section} in ${target}` : `there is no section called ${section} in ${target}`
        return self && line >= at.from && line < at.to ? 'this is the section itself, which cannot be shown inside itself' : undefined
    }
    for (const [i, line] of page.split('\n').entries())
        for (const m of line.matchAll(/!\[\[([^\][]{1,400})\]\]/g)) {
            report.parts++
            const { target, anchor } = splitWikilinkInner(m[1]!)
            // `![[#Heading]]` names no file, and `{{…}}` is a template's to fill in.
            const problem = target && !target.includes('{{') ? await embedProblem(target, anchor, i) : undefined
            if (problem) error(i + 1, 'embed', problem)
        }

    for (const f of htmlLook(page))
        (f.broken ? error : warn)(f.line + 1, 'html', f.message)

    const byLine = (a: PageProblem, b: PageProblem) => a.line - b.line
    report.errors.sort(byLine)
    report.warnings.sort(byLine)
    return report
}
