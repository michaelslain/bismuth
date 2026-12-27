// app/src/editor/configHelp.ts
// The help `.settings` gives, for a config file whose settings are described by a JSON Schema: names and
// values as you type, each with what it takes, its description and its default, and a mark under what
// does not fit, with the nearest right word as a fix. The popup and the marks are the settings file's own
// (completionDisplay.ts, yamlFixHover.ts). The schema can arrive after the editor opens: nothing is offered
// or marked until it does, and requestRelint() marks the open file then.
import {
    autocompletion,
    insertCompletionText,
    type Completion,
    type CompletionContext,
    type CompletionResult,
    type CompletionSource,
} from '@codemirror/autocomplete'
import { linter, type Diagnostic } from '@codemirror/lint'
import { StreamLanguage } from '@codemirror/language'
import { jsonld } from '@codemirror/legacy-modes/mode/javascript'
import { toml } from '@codemirror/legacy-modes/mode/toml'
import { yaml } from '@codemirror/lang-yaml'
import type { Extension } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { applyCompletion } from './applyCompletion'
import { completionDisplayConfig, completionNavKeymap } from './completionDisplay'
import { readConfig, type ConfigFormat, type ConfigNode, type ConfigPath, type ConfigSpot } from './configText'
import { infoOf, schemaAt, schemaProblems, settingsAt, valuesOf, type JsonSchema, type SchemaSetting } from './jsonSchema'
import { relintNeedsRefresh } from './relint'
import { YAML_DIAGNOSTIC_SOURCE, yamlFixHover } from './yamlFixHover'

/** The language of a config file. JSON is read as `jsonld`, the mode that tells a name from a value and
 *  takes the comments these files may hold. */
export function configLanguage(format: ConfigFormat): Extension {
    if (format === 'json') return StreamLanguage.define(jsonld)
    if (format === 'toml') return StreamLanguage.define(toml)
    return yaml()
}

/** One step of the file's own indent, so a new line lines up with the ones around it. */
export const indentIn = (text: string): string => /^(\t| {2,8})(?=\S)/m.exec(text)?.[1] ?? '  '

/** The names already set in the object at `path`. */
function namesIn(root: ConfigNode, path: ConfigPath): string[] {
    let at: ConfigNode | null | undefined = root
    for (const key of path) at = typeof key === 'number' ? at?.items[key] : at?.fields.find(f => f.name === key)?.node
    return at?.fields.map(f => f.name) ?? []
}

/** `words` that hold what is typed: those starting with it first. */
function ranked<T>(rows: T[], typed: string, name: (row: T) => string): T[] {
    const q = typed.toLowerCase()
    const starts = rows.filter(r => name(r).toLowerCase().startsWith(q))
    return q ? [...starts, ...rows.filter(r => name(r).toLowerCase().indexOf(q) > 0)] : starts
}

const TOML_BARE = /^[\w-]+$/
const tomlName = (name: string): string => (TOML_BARE.test(name) ? name : JSON.stringify(name))

/** What a picked name writes, and where the caret lands in it. `opens` asks for the value list next. */
export function nameInsert(
    doc: string,
    format: ConfigFormat,
    spot: ConfigSpot,
    s: SchemaSetting,
): { insert: string; caret: number; opens: boolean } {
    const after = doc.slice(spot.to)
    const group = s.kinds.includes('object') && !s.values.length
    const opens = s.values.length > 0
    const [open, close] = opens ? ['', ''] : group ? ['{', '}'] : s.kinds.includes('array') ? ['[', ']'] : s.kinds.includes('string') ? ['"', '"'] : ['', '']
    if (format === 'json') {
        const name = JSON.stringify(s.name)
        if (/^\s*:/.test(after)) return { insert: name, caret: name.length, opens: false }
        const next = /^(?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*(.?)/.exec(after)![1]!
        const lead = spot.unparted ? ', ' : ''
        const head = `${lead}${name}: ${open}`
        return { insert: `${head}${close}${/["'\w$]/.test(next) ? ',' : ''}`, caret: head.length, opens }
    }
    const name = tomlName(s.name)
    if (spot.header || /^[ \t]*[=.]/.test(after)) return { insert: name, caret: name.length, opens: false }
    const line = doc.slice(doc.lastIndexOf('\n', spot.from - 1) + 1, spot.from)
    if (group && !line.trim()) {
        // A group on a line of its own is a table, unless that would take the settings below it along.
        const below = /^(?:\s|#[^\n]*)*(.?)/.exec(after)![1]
        if (below && below !== '[') return { insert: `${name} = {  }`, caret: name.length + 5, opens: false }
        const full = [...spot.path.filter(p => typeof p === 'string').map(tomlName), name].join('.')
        const insert = `[${full}]\n`
        return { insert, caret: insert.length, opens: false }
    }
    const head = `${name} = ${open}`
    return { insert: head + close, caret: head.length, opens }
}

export function configCompletionSource(format: ConfigFormat, schema: () => JsonSchema | null): CompletionSource {
    return (ctx: CompletionContext): CompletionResult | null => {
        const root = schema()
        if (!root) return null
        const doc = ctx.state.doc.toString()
        const { root: file, spot } = readConfig(doc, format, ctx.pos)
        // an empty place offers its list when asked, or once a quote is typed
        if (!spot || (!ctx.explicit && !spot.typed && spot.from === spot.to)) return null
        let options: Completion[]
        if (spot.on === 'name') {
            const written = doc.slice(spot.from, spot.to).replace(/^["']|["']$/g, '')
            const taken = new Set(spot.header ? [] : namesIn(file, spot.path).filter(n => n !== written))
            options = ranked(settingsAt(root, spot.path).filter(s => !taken.has(s.name)), spot.typed, s => s.name).map(s => ({
                label: s.name,
                type: 'property',
                ...(s.takes ? { detail: s.takes } : {}),
                ...(s.info ? { info: s.info } : {}),
                apply: (view: EditorView, picked: Completion, from: number, to: number) => {
                    const { insert, caret, opens } = nameInsert(doc, format, spot, s)
                    applyCompletion(view, picked, from, to, insert, caret, opens)
                },
            }))
        } else {
            const at = schemaAt(root, spot.path)
            const def = at.find(s => s.default !== undefined)?.default
            options = ranked(valuesOf(at), spot.typed, String).map(v => ({
                label: String(v),
                type: 'enum',
                ...(v === def ? { detail: 'default' } : {}),
                ...(infoOf(at) ? { info: infoOf(at) } : {}),
                apply: (view: EditorView, _c: Completion, from: number, to: number) =>
                    view.dispatch(insertCompletionText(view.state, JSON.stringify(v), from, to)),
            }))
        }
        // Enter after a whole value that is already there stays a new line.
        if (options.length === 1 && options[0]!.label === spot.typed && !ctx.explicit) return null
        return options.length ? { from: spot.from, to: spot.to, options, filter: false } : null
    }
}

/** The marks for `doc`; [] without a schema. */
export function configDiagnostics(doc: string, format: ConfigFormat, root: JsonSchema | null): Diagnostic[] {
    if (!root) return []
    return schemaProblems(root, readConfig(doc, format).root).map(p => ({
        from: p.from,
        to: p.to,
        severity: 'warning',
        message: p.message,
        source: YAML_DIAGNOSTIC_SOURCE,
        markClass: 'property-mark',
        actions: p.fixes.map(fix => {
            const word = 'name' in fix ? fix.name : fix.value
            const insert = 'name' in fix && format === 'toml' ? tomlName(fix.name) : JSON.stringify(word)
            return {
                name: `→ ${String(word)}`,
                apply: (v: EditorView, from: number, to: number) => v.dispatch({ changes: { from, to, insert } }),
            }
        }),
    }))
}

export function configHelp(format: ConfigFormat, schema: () => JsonSchema | null): Extension {
    return [
        autocompletion({
            ...completionDisplayConfig,
            defaultKeymap: false, // see completionNavKeymap's doc comment
            override: [configCompletionSource(format, schema)],
        }),
        completionNavKeymap,
        linter(view => configDiagnostics(view.state.doc.toString(), format, schema()), {
            delay: 350,
            needsRefresh: relintNeedsRefresh,
            tooltipFilter: () => [],
        }),
        yamlFixHover(),
    ]
}
