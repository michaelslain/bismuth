// Structural checks for a base file's text: shared by `bismuth base validate` and any
// writer (the Obsidian importer) that must confirm a base it produced is sound.
import { readNote } from '../../core/src/files'
import { parseBaseFile, FRONTMATTER_RE } from '../../core/src/bases/parse'
import { resolveBaseRows, resolveRefPath } from '../../core/src/bases/source'
import {
    findCommentTruncations,
    type TruncatedScalar,
} from '../../core/src/bases/yamlComment'
import {
    baseFormatOf,
    baseNameOf,
    isBasePath,
    isBaseText,
    readBaseConfigRaw,
    unreadableLines,
    unreadMarkdownBody,
} from '../../core/src/bases/baseFile'
import { isRowList, looksLikeTable } from '../../core/src/bases/rows'
import {
    agentDenyEntries,
    hiddenBy,
} from '../../core/src/visibilityFilter'
import {
    VIEW_TYPES,
    isValidType,
    type SourceSpec,
    type FilterNode,
} from '../../core/src/bases/types'
import { parseExpr } from '../../core/src/bases/parser'
import { exprProblem, taskFilterProblem } from '../../core/src/bases/queryProblems'
import { looksLikeTaskDsl } from '../../core/src/bases/taskDsl'
import { notAFilter } from '../../core/src/bases/filters'
import { partOptionErrors } from '../../core/src/bases/partOptions'
import {
    validatePropertyValue,
    declaredFormulas,
} from '../../core/src/bases/properties'
import { todayISO } from '../../core/src/dates'
import { aiDenyEntries } from '../../core/src/linkFix/rows'

/** What is wrong with the expression `expr`, quoted, or nothing: it does not parse, or part of it is
 *  dropped (`problemOf`). */
function collectExprError(expr: string, label: string, errors: string[], problemOf = exprProblem): void {
    // The words of a tasks query are not an expression, so only `problemOf` reads them.
    const words = problemOf === taskFilterProblem && looksLikeTaskDsl(expr)
    try {
        if (!words) parseExpr(expr)
    } catch (e) {
        errors.push(`${label}: "${expr}" failed to parse — ${e instanceof Error ? e.message : String(e)}`)
        return
    }
    const problem = problemOf(expr)
    if (problem) errors.push(`${label}: "${expr}": ${problem}`)
}

/** Recursively collect the problems of the bases expressions out of a FilterNode (a bare
 *  string expr, or an and/or/not tree of them) — the same expressions `passesFilter`
 *  (filters.ts) evaluates at render time, but silently: a parse failure there just
 *  makes the filter act as `false`, with no diagnostic anywhere. `label` is the
 *  JSON-path-ish prefix used in the reported error string. */
function collectExprErrors(
    node: FilterNode | undefined,
    label: string,
    errors: string[],
): void {
    if (node === undefined) return
    if (typeof node === 'string') {
        collectExprError(node, label, errors)
        return
    }
    // An empty filter keeps every row, as `passesFilter` reads it.
    if (!node || (typeof node === 'object' && Object.keys(node).length === 0)) return
    const key = (['and', 'or', 'not'] as const).find(k => node && typeof node === 'object' && k in node)
    const list: unknown = key && (node as Record<string, unknown>)[key]
    if (Array.isArray(list))
        list.forEach((n, i) => collectExprErrors(n, `${label}.${key}[${i}]`, errors))
    else
        errors.push(`${label}: ${notAFilter(node)}`)
}

/** The raw frontmatter BODY between the `---` delimiters, unparsed. Needed for
 *  findCommentTruncations, which has to see exactly what was written before YAML parsing
 *  (or parseFrontmatter's own malformed-tolerance) has resolved a value — by the time a
 *  parser has answered, the text a comment ate is gone from its output. Reuses parse.ts's
 *  own frontmatter-boundary regex (its capture group [2] is documented there as this exact
 *  slice) rather than writing a third frontmatter splitter. '' when there's no frontmatter
 *  block. */
function frontmatterText(text: string): string {
    return text.match(FRONTMATTER_RE)?.[2] ?? ''
}

/** How many newlines sit BEFORE the frontmatter body within the whole file — the number
 *  to add to a `findCommentTruncations` line (which is 1-based within the body slice
 *  `frontmatterText` returns, per its own documented contract) to get the line a reader
 *  would actually find in their editor. Derived from the real match rather than a
 *  hardcoded `+1`: it counts the newlines in whatever precedes the body inside the
 *  matched frontmatter block, so it stays correct even if that prefix were ever more than
 *  the single opening `---` line it is today. 0 when there's no frontmatter block. */
function frontmatterLineOffset(text: string): number {
    const m = text.match(FRONTMATTER_RE)
    if (!m) return 0
    const bodyStart = m[1].indexOf(m[2])
    if (bodyStart < 0) return 0
    return (m[1].slice(0, bodyStart).match(/\n/g) ?? []).length
}

/** Rebuild the value exactly as the user wrote it, for a scalar `findCommentTruncations`
 *  found truncated. `t.kept` has its trailing whitespace stripped by the YAML parser and
 *  `t.dropped` has its leading whitespace stripped by findCommentTruncations itself — so
 *  neither carries the run of whitespace that actually triggered the truncation, and a
 *  naive `t.kept + t.dropped` silently deletes it. That whitespace is real content when it
 *  sits inside the user's own expression (`contains("a  #b")`), so losing it produces a
 *  fix that parses but matches something else.
 *
 *  TruncatedScalar itself isn't touched — its shape is pinned by
 *  core/test/bases/yamlComment.test.ts — so this reconstructs from the pieces it already
 *  exposes: `t.line` plus the same frontmatter body text locates the raw source line, and
 *  a plain YAML scalar has no escaping, so `kept` and `dropped` both appear in it
 *  byte-for-byte. Falls back to the lossy join only if that ever isn't true. */
function reconstructTruncatedValue(
    frontmatterBody: string,
    t: TruncatedScalar,
): string {
    const rawLine = frontmatterBody.split(/\r?\n/)[t.line - 1] ?? ''
    const keptAt = rawLine.indexOf(t.kept)
    const droppedAt = rawLine.lastIndexOf(t.dropped)
    if (keptAt < 0 || droppedAt < keptAt + t.kept.length)
        return `${t.kept}${t.dropped}`
    return rawLine.slice(keptAt, droppedAt + t.dropped.length)
}

/** Wrap a value as a YAML single-quoted scalar, doubling any embedded `'` — YAML's own
 *  escape for one inside single quotes. Without it a truncated value containing an
 *  apostrophe pastes back as invalid YAML. */
function singleQuoteYaml(value: string): string {
    return `'${value.replace(/'/g, "''")}'`
}

/** The vault-relative wikilink `ref`/`from` a resolved SourceSpec names, or undefined
 *  when the spec carries neither (nothing for `base validate` to resolve-check). */
function sourceRefTarget(spec: SourceSpec): string | undefined {
    return spec.kind === 'base' ? spec.ref : spec.from
}

/** What an agent sees in place of a path it may not know exists. */
const NOT_VISIBLE = '<not visible>'

/** The config and the rows a reader leaves out because they do not parse, by line number: a base with
 *  one draws fewer rows, or none, without a word. */
function unreadParts(path: string, text: string): string[] {
    if (baseFormatOf(text) === 'jsonl') {
        const [config, ...rest] = unreadableLines(text)
        const first = text.slice(0, text.search(/\S/)).split('\n').length
        const rows = config === first ? rest : config === undefined ? [] : [config, ...rest]
        const errors = config === first ? [`config: line ${first} is not a JSON object, so the config is not read`] : []
        if (rows.length) {
            const shown = rows.slice(0, 5).join(', ') + (rows.length > 5 ? ` and ${rows.length - 5} more` : '')
            errors.push(
                rows.length === 1
                    ? `rows: line ${shown} is not a JSON object, so that row is not read`
                    : `rows: lines ${shown} are not JSON objects, so those rows are not read`,
            )
        }
        return errors
    }
    if (isBasePath(path) && !isBaseText(text))
        return [text.trim() === '' ? 'config: the file is empty, line 1 must be the JSON config object' : 'config: line 1 is not a JSON object, so the config is not read']
    const errors: string[] = []
    if (frontmatterText(text).trim() !== '' && !readBaseConfigRaw(text))
        errors.push('config: the frontmatter is not valid YAML, so it is not read')
    // Prose under a base that draws notes is only a note's text.
    const body = (text.match(FRONTMATTER_RE)?.[3] ?? text).trim()
    const meantAsRows =
        isRowList(body) ||
        looksLikeTable(body) ||
        /^(?:\[\s*[{\]\n]|\{[^}\n]*:)/.test(body) || // `[{id: 1}`
        /^\s*-\s*[\w-]+:(?:\s|$)/m.test(body) || // `-id: 1`, or a list whose first dash is missing
        body.split('\n').every(l => /^\s*(?:$|#|[\w-]+:(?:\s|$))/.test(l))
    const unread = parseBaseFile(text, { name: '', path }).config.source ? null : unreadMarkdownBody(text)
    if (unread && meantAsRows) errors.push(`rows: ${unread.what}`)
    return errors
}

/** Every structural problem in a base file's text, as the error strings `bismuth base
 *  validate` prints (empty = valid). `path` is the vault-relative path the text lives at
 *  (or will live at); its name feeds `parseBaseFile` and the extra-views advice. Hidden
 *  paths answer as a missing file, never by name (agent visibility). */
export async function validateBaseText(
    vault: string,
    path: string,
    text: string,
): Promise<string[]> {
    // Throws when visibility cannot be determined: fail closed, never caught.
    const hidden = hiddenBy(await agentDenyEntries(vault))
    const name = baseNameOf(path)
    const errors = unreadParts(path, text)

    // 1. The view. `parseBaseFile`'s normalizer is malformed-YAML-tolerant — an
    // invalid `view:` kind (or a legacy `views[0].type`) silently downgrades to
    // "table" instead of throwing (parse.ts's normalizeView), which is exactly the
    // mistake this command exists to surface. Read the raw YAML directly to see what
    // was actually written, before that normalizing happens. A base has ONE view; a
    // legacy `views:` list is read (first entry) but more than one entry is an error.
    const raw = readBaseConfigRaw(text) ?? {}
    if (Array.isArray(raw.views)) {
        if (raw.views.length > 1)
            errors.push(
                `views: this base lists ${raw.views.length} views, but a base has one view — move each extra view into its own base file with \`source: base\` and \`ref: "[[${name}]]"\``,
            )
        const first = raw.views[0]
        const t =
            first && typeof first === 'object'
                ? (first as Record<string, unknown>).type
                : undefined
        if (t !== undefined && !isValidType(t)) {
            errors.push(
                `view: ${JSON.stringify(t)} is not a valid view type — must be one of: ${VIEW_TYPES.join(', ')}`,
            )
        }
    } else if (typeof raw.view === 'string' && !isValidType(raw.view)) {
        errors.push(
            `view: ${JSON.stringify(raw.view)} is not a valid view type — must be one of: ${VIEW_TYPES.join(', ')}`,
        )
    }

    // 1b. An expression a YAML COMMENT ate. `filters: tags.contains(" #book")` parses
    // to `tags.contains("` — the space before the `#` starts a comment, and the inner
    // quotes are not YAML quoting because the scalar did not START with one. Correct
    // YAML, silent, and it takes the whole filter with it. Detected against the RAW
    // frontmatter text, because by the time the parser has answered, the dropped half
    // is gone.
    const fm = frontmatterText(text)
    const lineOffset = frontmatterLineOffset(text)
    for (const t of findCommentTruncations(fm)) {
        // The suggested fix must NOT be printed as `key: value` — `key` is the
        // NEAREST ENCLOSING key, not necessarily this scalar's own (yamlComment.ts).
        // For a top-level `filters: expr` that happens to coincide with the scalar's
        // real key, but for a bare item inside an `and`/`or`/`not` tree `key` names
        // the LIST (e.g. "and"), and `and: '<value>'` reads as "replace the whole
        // list with this one string" — silently dropping every sibling condition,
        // exactly the shape this detector was rewritten across four review rounds to
        // attribute correctly. Printing only the quoted VALUE is correct to paste
        // over the truncated scalar in either shape, whether it sits after a `:` or
        // as a bare `-` item.
        //
        // `t.line` is 1-based WITHIN the frontmatter body `findCommentTruncations`
        // was handed, not the file — add `lineOffset` to name the line a reader
        // would actually find in their editor. The suggestion itself is rebuilt via
        // reconstructTruncatedValue (real internal whitespace survives) and quoted
        // via singleQuoteYaml (an embedded `'` survives too), rather than the naive
        // `t.kept + t.dropped` join, which drops the whitespace that caused the
        // truncation in the first place.
        const fixed = singleQuoteYaml(reconstructTruncatedValue(fm, t))
        errors.push(
            `${t.key} (line ${t.line + lineOffset}): a YAML comment truncated this value at "${t.dropped}" — it parsed as ${JSON.stringify(t.kept)}. A "#" preceded by a space starts a comment even inside what looks like a quoted string. Quote the value so YAML keeps it whole: ${fixed}`,
        )
    }

    const { config } = parseBaseFile(text, { name, path })

    // 1c. A gauge or tree option that is written but cannot be read is dropped at render time.
    errors.push(...partOptionErrors(raw, config.view.type))

    // 2. Declared properties: each `default` value — a value written directly inside the
    // `properties:` block — must satisfy validatePropertyValue for its declared `type`.
    // This is the "not yet wired into write paths" validator (properties.ts) getting its
    // first caller.
    if (config.properties) {
        for (const [propName, def] of Object.entries(
            config.properties,
        )) {
            if (!def.type || def.default === undefined) continue
            const diag = validatePropertyValue(def.type, def.default)
            if (diag)
                errors.push(
                    `properties.${propName}.default: ${diag.message}`,
                )
        }
    }

    // 3. The source, if it names a base/note
    // which doesn't exist, or a `where` expression that fails to parse. resolveSource/
    // resolveBaseRows are deliberately tolerant here (an unresolvable ref just resolves
    // to zero rows, no throw — see source.ts) — validate exists to surface exactly the
    // failure that silent path hides.
    const spec = config.source
    const canRead = async (path: string): Promise<boolean> =>
        !hidden?.(path) &&
        (await readNote(vault, path).then(
            () => true,
            () => false,
        ))
    let sourceFound = true
    if (spec) {
        const ref = sourceRefTarget(spec)
        if (ref) {
            const refPath = await resolveRefPath(vault, ref, hidden)
            // For an agent a hidden target and a missing one read IDENTICALLY, and
            // neither names the ref or the path: any difference is an existence oracle.
            // Only the target itself is judged; what it reads in turn is its own to report.
            if (!(await canRead(refPath))) {
                sourceFound = false
                errors.push(
                    hidden
                        ? `source: "${NOT_VISIBLE}" does not resolve to a file in the vault (looked for ${NOT_VISIBLE})`
                        : `source: "${ref}" does not resolve to a file in the vault (looked for ${refPath})`,
                )
            }
        }
        if (spec.kind !== 'base' && spec.where)
            collectExprError(spec.where, 'source.where', errors, spec.kind === 'tasks' ? taskFilterProblem : exprProblem)
    }

    // 4. A `taskFile` the query's own scope cannot see. `taskFile` names the one note
    // a "+ task" lands in — the right call, since a query over many notes has no
    // natural answer to "where does a new one go". But nothing checked that the
    // destination is INSIDE the query's scope, so with `from: [[Keep]]` and a
    // `taskFile` outside it the write succeeds and the task never appears.
    //
    // Only the `from:` half is answerable here, and it is exact: `resolveBaseRows`
    // scopes tasks by resolving that base's own rows and keeping their paths, so the
    // same resolution answers "would a task in this file be collected".
    //
    // A `where:` filter can strand a new task the same way and is NOT checked here —
    // a filter cannot be inverted in general. That case is caught at creation time,
    // where the concrete new row exists and can just be evaluated.
    if (
        spec &&
        spec.kind === 'tasks' &&
        spec.from &&
        config.view.taskFile &&
        // A `from` that names nothing was already reported in step 3, and has no scope.
        sourceFound
    ) {
        const dest = await resolveRefPath(vault, config.view.taskFile, hidden)
        const scoped = await resolveBaseRows(await resolveRefPath(vault, spec.from, hidden), {
            root: vault,
            today: todayISO(),
            aiDeny: () => aiDenyEntries(vault),
            hidden,
        })
        if (!scoped.some(r => r.file.path === dest)) {
            // An agent reads the same for a hidden note as for a missing one, and neither by name.
            const destHidden = !!hidden && !(await canRead(dest))
            errors.push(
                `taskFile: "${destHidden ? NOT_VISIBLE : config.view.taskFile}" is outside this base's source scope (from: "${spec.from}") — a task created here is written to ${destHidden ? NOT_VISIBLE : dest}, which "from" does not select, so it never appears in the view. Point taskFile at a note inside that scope, or drop "from" if new tasks should reach every file the base can see.`,
            )
        }
    }

    // Bonus: the filters, and every formula (including a declared
    // `{type: formula}` property's `expr`) that fails to parse — passesFilter/
    // computeFormulas (query.ts) both swallow a parse error silently instead of
    // surfacing it.
    collectExprErrors(config.filters, 'filters', errors)
    // Stat view metrics (`stats[].value`) are metric expressions, not filter
    // expressions, but the same "does it even parse" check applies before anything
    // tries to evaluate them (metricResults nulls a bad metric at render time rather
    // than throwing, so validate is the only place this surfaces as an error).
    ;(config.view.stats ?? []).forEach((stat, j) => {
        collectExprError(stat.value, `stats[${j}].value`, errors)
    })
    const formulas = { ...declaredFormulas(config), ...config.formulas }
    for (const [formulaName, src] of Object.entries(formulas))
        collectExprError(src, `formulas.${formulaName}`, errors)

    return errors
}
