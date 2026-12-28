// app/src/editor/settingsComplete.ts
// Autocomplete for the app `.settings` file: suggests setting KEYS (the names in the
// section the cursor is in, then any setting of any section that answers what is typed)
// and VALUES (enum members, true/false, a number's default, or — inside the
// `properties` section — the property type names). Nested-schema aware. Triggered
// while typing or on demand via Ctrl-Space (bound in Editor.tsx); wired into the
// editor only for the settings buffer (Editor.tsx, isSettingsBuffer). The file ships
// comment-free, so this is the discovery mechanism.
import {
    autocompletion,
    snippetCompletion,
    type Completion,
    type CompletionContext,
    type CompletionResult,
    type CompletionSource,
} from '@codemirror/autocomplete'
import type { Extension } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import {
    completionDisplayConfig,
    completionNavKeymap,
    type IconedCompletion,
} from './completionDisplay'
import type {
    Schema,
    SchemaEntry,
    PropertyType,
} from '../../../core/src/schema/types'
import {
    findSettings,
    isToken,
    settingsIndex,
    type Setting,
} from '../../../core/src/schema/settingsIndex'
import {
    parseSettingsText,
    settingText,
} from '../../../core/src/schema/settingsText'
import {
    applyHeader,
    applySetting,
    typedRemoval,
} from './settingsCompleteApply'
import { SCALAR_PROPERTY_TYPES } from '../../../core/src/schema/registry'
import { commandLabel } from '../../../core/src/commands'
import { TEMPLATE_TOKENS } from '../../../core/src/templates'
import { matchTemplateTokenPrefix } from './templateToken'
import {
    KEYBIND_MODIFIERS,
    KEYBIND_KEYS,
    modifierFamily,
    eventToCombo,
} from '../keybindings'
import { tokenDef } from '../../../core/src/theme/designTokens'
import { themeTokenValue } from './themeTokenValue'
import { HEADING_FONTS, MATH_FONTS, MONO_FONTS, PROSE_FONTS } from '../../../core/src/theme/fontFamilies'
import { setGalleryOpen } from '../ui/gallery/galleryState'
import { recordError } from '../recordError'

/**
 * Completions for a value inside the `properties:` registry — the full type vocabulary
 * accepted by core's `registry.parseType`: the scalar names (sourced from
 * SCALAR_PROPERTY_TYPES so they can't drift from the parser) plus snippet forms for the
 * composite types (enum/list/object). The composites insert inline YAML flow objects so
 * they parse on the same line, e.g. `status: { enum: [todo, done] }`.
 */
function propertyTypeCompletions(
    ctx: CompletionContext,
    typed: string,
): CompletionResult | null {
    const from = ctx.pos - typed.length
    const scalars: Completion[] = SCALAR_PROPERTY_TYPES.map(label => ({
        label,
        type: 'enum',
        detail: 'type',
    }))
    const composites: Completion[] = [
        snippetCompletion('{ enum: [${values}] }', {
            label: 'enum',
            type: 'enum',
            detail: 'one of a fixed set',
            info: 'Restrict the value to a fixed set of options.',
        }),
        snippetCompletion('{ list: ${string} }', {
            label: 'list',
            type: 'enum',
            detail: 'array of items',
            info: 'An array; the placeholder is the item type (e.g. string).',
        }),
        snippetCompletion('{ fields: { ${name}: ${string} } }', {
            label: 'object',
            type: 'enum',
            detail: 'nested fields',
            info: 'A nested object with typed sub-fields.',
        }),
    ]
    const p = typed.toLowerCase()
    const options = [...scalars, ...composites].filter(o =>
        o.label.toLowerCase().startsWith(p),
    )
    if (!options.length) return null
    return { from, options, validFor: /^[\w-]*$/ }
}

/** Extract the document's `dailyNotes:` ids + labels (for completing daily-note:<id>
 *  references in the toolbar `command` value). A tolerant line-scan of the dailyNotes
 *  block rather than a whole-doc YAML parse — so a half-typed line elsewhere (e.g. the
 *  `command:` value being edited right now) can't blank out the suggestions. */
export function dailyNoteIdsFromDoc(
    doc: string,
): { id: string; label: string }[] {
    const lines = doc.split('\n')
    let i = lines.findIndex(l => /^dailyNotes:\s*$/.test(l))
    if (i === -1) return []
    const out: { id: string; label: string }[] = []
    let cur: { id: string; label: string } | null = null
    const unquote = (s: string) => s.trim().replace(/^["']|["']$/g, '')
    for (i = i + 1; i < lines.length; i++) {
        const line = lines[i]
        if (line.trim() === '') continue
        if (/^\S/.test(line)) break // dedent to a top-level key → block ends
        if (/^\s*-/.test(line)) {
            if (cur) out.push(cur)
            cur = { id: '', label: '' }
        } // new list item
        if (!cur) continue
        const m = line.match(/(?:^|\s)(id|label):\s*(.*)$/)
        if (m) {
            if (m[1] === 'id') cur.id = unquote(m[2])
            else cur.label = unquote(m[2])
        }
    }
    if (cur) out.push(cur)
    return out.filter(x => x.id.length > 0)
}

function typeLabel(type: PropertyType): string {
    if (typeof type === 'string') return type
    return type.kind // "enum" | "list" | "object"
}

/** A compact human range for a setting: "11–28" (number bounds), "≥0"/"≤10"
 *  (one-sided), or "dark | light" (enum members). Empty when there's nothing to show. */
export function rangeLabel(entry: SchemaEntry): string {
    const t = entry.type
    if (typeof t === 'object' && t.kind === 'enum') return t.values.join(' | ')
    const { min, max } = entry
    if (typeof min === 'number' && typeof max === 'number')
        return `${min}–${max}`
    if (typeof min === 'number') return `≥${min}`
    if (typeof max === 'number') return `≤${max}`
    return ''
}

/** The setting's documentation string plus its default (shown as the completion's info tooltip).
 *  `.settings` is sparse — an absent key reads as its default — so this tooltip is where a user
 *  learns what they are overriding. Object sections have no single default and show the doc alone. */
export function docInfo(entry: SchemaEntry): string {
    const isObject =
        typeof entry.type === 'object' && entry.type.kind === 'object'
    const def =
        isObject || entry.default === undefined
            ? ''
            : `default: ${JSON.stringify(entry.default)}`
    return [entry.doc ?? '', def].filter(Boolean).join('\n')
}

/** The nested fields available under an entry: object fields directly, or a
 *  list-of-object's item fields (so list items complete their keys). null for scalars. */
function fieldsOf(entry: SchemaEntry | undefined): Schema | null {
    if (!entry) return null
    const t = entry.type
    if (typeof t === 'object' && t.kind === 'object') return t.fields
    if (
        typeof t === 'object' &&
        t.kind === 'list' &&
        t.item &&
        typeof t.item === 'object' &&
        t.item.kind === 'object'
    ) {
        return t.item.fields
    }
    return null
}

/** Values to offer after `key:` — enum members or booleans; [] otherwise. */
function valueOptions(type: PropertyType, text = ''): string[] {
    if (typeof type === 'string')
        return type === 'boolean' ? ['true', 'false'] : []
    if (type.kind === 'enum') return type.values
    if (type.kind === 'token') return tokenValueOptions(type.token, text)
    return []
}

const EASING_KEYWORDS = ['ease', 'linear', 'ease-in', 'ease-out', 'ease-in-out']

/** Values to offer on a design-token value: the family lists for font kinds, light/dark for the
 *  scheme, the easing keywords, and otherwise what the token has without a line in `text`. */
function tokenValueOptions(key: string, text: string): string[] {
    const def = tokenDef(key)
    if (!def) return []
    switch (def.kind) {
        case 'font-mono':
            return [...MONO_FONTS]
        case 'font-prose':
            return [...PROSE_FONTS]
        case 'font-heading':
            return [...HEADING_FONTS]
        case 'font-math':
            return [...MATH_FONTS]
        case 'scheme':
            return ['light', 'dark']
        case 'easing':
            return [...new Set([...EASING_KEYWORDS, themeTokenValue(text, key)])]
        default:
            return [themeTokenValue(text, key)]
    }
}

/**
 * Resolve the schema in scope at `indent`: walk up to the nearest line that is
 * less-indented and ends in `key:` — that key's nested fields are the scope. At
 * top level (indent 0) the scope is the root schema (section names).
 */
function scopeAt(
    root: Schema,
    ctx: CompletionContext,
    lineNumber: number,
    indent: number,
): { schema: Schema; sectionKey: string | null; parentKey: string | null } {
    if (indent === 0) return { schema: root, sectionKey: null, parentKey: null }
    // Walk up to the nearest SECTION HEADER ("key:" with no inline value) that is
    // less-indented than this line — skipping sibling `key: value` lines. That
    // header's nested fields are the scope. Stop at a top-level non-section line.
    for (let n = lineNumber - 1; n >= 1; n--) {
        const text = ctx.state.doc.line(n).text
        const header = text.match(/^(\s*)([\w-]+):\s*(?:\s#.*)?$/)
        if (header && header[1].length < indent) {
            // A nested header (appearance > tokens) resolves through its own parent's scope.
            const parent =
                header[1].length === 0
                    ? null
                    : scopeAt(root, ctx, n, header[1].length)
            return {
                schema: fieldsOf((parent?.schema ?? root)[header[2]]) ?? {},
                sectionKey: header[2],
                parentKey: parent?.sectionKey ?? null,
            }
        }
        const lineIndent = (text.match(/^\s*/)?.[0] ?? '').length
        if (text.trim() && lineIndent === 0 && !header) break // hit a top-level scalar — no enclosing section
    }
    return { schema: root, sectionKey: null, parentKey: null }
}

/** True inside a property→type map: `properties:` itself, or one named schema under `schemas:`. */
function inTypeMap(scope: {
    sectionKey: string | null
    parentKey: string | null
}): boolean {
    return scope.sectionKey === 'properties' || scope.parentKey === 'schemas'
}

/**
 * For a bare list-item line (`- value`) at `itemIndent`, find the enclosing
 * `key:`-introduced list and return its ITEM type — so a scalar list of enums
 * (e.g. toolbar `commands:`) can complete its members. null when the enclosing
 * key isn't a list, or none is found. The header may itself be `- key:` (a list
 * item that introduces a nested list), so the dash is optional in the match.
 */
function enclosingListItemType(
    root: Schema,
    ctx: CompletionContext,
    lineNumber: number,
    itemIndent: number,
): PropertyType | null {
    for (let n = lineNumber - 1; n >= 1; n--) {
        const text = ctx.state.doc.line(n).text
        const lineIndent = (text.match(/^\s*/)?.[0] ?? '').length
        const header = text.match(/^\s*-?\s*([\w-]+):\s*(?:\s#.*)?$/)
        if (header && lineIndent < itemIndent) {
            const { schema } = scopeAt(root, ctx, n, lineIndent)
            const t = schema[header[1]]?.type
            if (t && typeof t === 'object' && t.kind === 'list' && t.item)
                return t.item
            return null
        }
        if (text.trim() && lineIndent === 0 && !header) break
    }
    return null
}

/**
 * Smart completion for a `keybind` value (e.g. "Mod+Shift+D"). The combo grammar
 * is order-free: modifiers and the key can be typed in any order, joined by "+",
 * with comma-separated alternatives. We complete the CURRENT token (the text after
 * the last "+" within the current ","-separated combo): offer the remaining
 * modifier families and the key list, plus a "Record shortcut…" action that listens
 * to the keyboard for 3 seconds and writes whatever it hears.
 */
export function keybindCompletions(
    ctx: CompletionContext,
    valueSoFar: string,
): CompletionResult | null {
    const comboStart = valueSoFar.lastIndexOf(',') + 1 // current combo = text after the last comma
    const currentCombo = valueSoFar.slice(comboStart)
    const plusIdx = currentCombo.lastIndexOf('+')
    const token = (
        plusIdx >= 0 ? currentCombo.slice(plusIdx + 1) : currentCombo
    ).replace(/^\s+/, '')
    const tokenFrom = ctx.pos - token.length
    const valueFrom = ctx.pos - valueSoFar.length // doc pos where the whole value begins

    // Auto-pop only once there's something to complete; always available on Ctrl-Space.
    const justAfterSep = /[+,]\s*$/.test(valueSoFar)
    if (!ctx.explicit && token.length === 0 && !justAfterSep) return null

    const p = token.toLowerCase()
    // Modifier families already present in this combo → hide that whole family.
    const prior = (plusIdx >= 0 ? currentCombo.slice(0, plusIdx) : '')
        .split('+')
        .map(t => t.trim())
        .filter(Boolean)
    const usedFamilies = new Set(
        prior.map(modifierFamily).filter((f): f is string => !!f),
    )

    const options: Completion[] = []

    // "Record shortcut" action — highest priority, replaces the whole value on apply.
    if (token.length === 0 || 'record'.startsWith(p)) {
        options.push({
            label: 'Record shortcut…',
            detail: 'listens 3s',
            type: 'record',
            boost: 99,
            apply: (view: EditorView) => recordShortcut(view, valueFrom),
        })
    }
    // Remaining modifiers (apply appends "+" so the combo keeps building).
    for (const mod of KEYBIND_MODIFIERS) {
        const fam = modifierFamily(mod)
        if ((fam && usedFamilies.has(fam)) || !mod.toLowerCase().startsWith(p))
            continue
        options.push({
            label: mod,
            apply: mod + '+',
            type: 'modifier',
            detail: 'modifier',
            boost: 10,
        })
    }
    // Keys (any order; completes the combo).
    for (const k of KEYBIND_KEYS) {
        if (k.toLowerCase().startsWith(p))
            options.push({ label: k, type: 'key' })
    }

    if (!options.length) return null
    return { from: tokenFrom, options, validFor: /^[^\s,+]*$/ }
}

/**
 * Listen for a single keyboard shortcut for up to 3 seconds, then replace the
 * keybind value (from `valueFrom` to end of line) with the captured combo. Bare
 * modifier presses are ignored until a real key lands. Keystrokes are swallowed
 * (capture phase + preventDefault) so they don't type into the editor or fire app
 * shortcuts while recording.
 *
 * The capture listener is scoped to THIS editor's DOM (not `window`) and is torn
 * down on Escape, on blur, and after a 3s backstop. Previously it lived on
 * `window` and only unbound on a successful combo or the timeout — so a bare
 * modifier press (or clicking away) left a window-level capture listener calling
 * `stopPropagation()` on every keystroke, which silently killed global shortcuts
 * like Cmd+O until the timer fired. Scoping + the extra exits make that
 * impossible: app shortcuts pressed outside this editor never reach the listener.
 */
function recordShortcut(view: EditorView, valueFrom: number): void {
    let done = false
    let toastId: number | null = null
    let dismiss: ((id: number) => void) | null = null

    const finish = (combo: string | null, refocus = true) => {
        if (done) return
        done = true
        view.dom.removeEventListener('keydown', onKey, true)
        view.contentDOM.removeEventListener('blur', onBlur, true)
        clearTimeout(timer)
        if (toastId !== null && dismiss) dismiss(toastId)
        if (combo) {
            const line = view.state.doc.lineAt(valueFrom)
            view.dispatch({
                changes: { from: valueFrom, to: line.to, insert: combo },
                selection: { anchor: valueFrom + combo.length },
            })
        }
        // Don't yank focus back to a torn-down view (timeout after the buffer closed)
        // or away from wherever the user clicked when a blur cancelled recording.
        if (refocus && view.dom.isConnected) view.focus()
    }

    const onKey = (e: KeyboardEvent) => {
        e.preventDefault()
        e.stopPropagation()
        if (e.key === 'Escape') {
            finish(null)
            return
        } // cancel, don't record Escape
        const combo = eventToCombo(e) // null for a bare modifier → keep waiting
        if (combo) finish(combo)
    }
    // Clicking out of the editor cancels recording so the capture listener can't
    // linger and swallow keys aimed at the rest of the app.
    const onBlur = () => finish(null, false)

    view.dom.addEventListener('keydown', onKey, true)
    view.contentDOM.addEventListener('blur', onBlur, true)
    const timer = setTimeout(() => finish(null), 3000)

    // Lazy toast import keeps the Solid store out of this module's static path.
    import('../ui/ToastHost')
        .then(({ pushToast, dismissToast }) => {
            if (done) return
            dismiss = dismissToast
            toastId = pushToast('Recording shortcut… press keys', { ttl: 3200 })
        })
        .catch(() => {})
}

/** A vault entry usable for path completion (mirrors /tree). */
export type VaultPath = { path: string; kind: 'file' | 'dir' }

/**
 * Open the shared symbol gallery and, on pick, replace [from, end-of-line) with the
 * chosen value. `source` selects which gallery ("icons"). The gallery + sources are
 * dynamically imported so the icon registry never enters this module’s static graph
 * (it can't be imported outside a DOM — see icons/registry.ts).
 */
function launchGallery(view: EditorView, from: number, source: 'icons'): void {
    const lineEnd = view.state.doc.lineAt(from).to
    // Set the gallery-open flag synchronously before the async dynamic import — same rationale
    // as the emoji gallery in autocomplete.ts (#67/#49).
    setGalleryOpen(true)
    void Promise.all([
        import('../ui/gallery/galleryStore'),
        import('../ui/gallery/sources'),
    ])
        .then(([{ openGallery }, sources]) =>
            openGallery({ source: sources.iconSource }),
        )
        .then(picked => {
            if (picked) {
                view.dispatch({
                    changes: { from, to: lineEnd, insert: picked },
                    selection: { anchor: from + picked.length },
                })
            }
            view.focus()
        })
        .catch(err => {
            setGalleryOpen(false)
            console.error('Failed to open icon gallery', err)
            recordError('Failed to open icon gallery', err)
        })
    void source // single source today; param keeps call sites self-documenting
}

/**
 * Rank vault paths for a query, case-INSENSITIVELY. Prefix-on-full-path first, then
 * prefix-on-basename (so "jour" finds "Templates/Journal.md"), then substring. The
 * caller returns these with `filter: false` so CodeMirror does NOT re-filter — that
 * second filter is exactly what used to drop case-mismatched paths (you type
 * "templates/" but the folder is "Templates/"), so owning the match here fixes it.
 */
export function rankPaths(candidates: VaultPath[], query: string): VaultPath[] {
    const q = query.toLowerCase()
    if (!q) return candidates
    const starts: VaultPath[] = [],
        baseStarts: VaultPath[] = [],
        includes: VaultPath[] = []
    for (const e of candidates) {
        const p = e.path.toLowerCase()
        const base = p.slice(p.lastIndexOf('/') + 1)
        if (p.startsWith(q)) starts.push(e)
        else if (base.startsWith(q)) baseStarts.push(e)
        else if (p.includes(q)) includes.push(e)
    }
    return [...starts, ...baseStarts, ...includes]
}

/** Where the value being typed ends: past its closing quote when the cursor is inside the quotes. */
function quotedEnd(ctx: CompletionContext, rawValue: string): number {
    const quote = rawValue[0]
    if ((quote !== '"' && quote !== "'") || (rawValue.length > 1 && rawValue.endsWith(quote))) return ctx.pos
    const after = ctx.state.sliceDoc(ctx.pos, ctx.state.doc.lineAt(ctx.pos).to)
    const end = after.indexOf(quote) + 1
    // a quote with a letter after it closes nothing: it is in the comment behind an unclosed value
    return /^\S/.test(after.slice(end)) ? ctx.pos : ctx.pos + end
}

/**
 * Completion for a `path`-typed value. The value is matched with `(.*)` (NOT the
 * generic `\S*`) so folder names containing spaces ("Daily Notes") complete. Sources:
 * `scope:"templates"` → the template files (already folder-scoped server-side);
 * otherwise the whole vault tree, narrowed by `only` to dirs or files. Each row shows
 * a Folder/File glyph. Returns `filter: false` (own ranking; case-insensitive) and no
 * `validFor`, so every keystroke re-queries — no stale CM re-filter to break casing.
 */
function pathCompletions(
    ctx: CompletionContext,
    rawValue: string,
    type: Extract<PropertyType, { kind: 'path' }>,
    getTemplatePaths: () => string[],
    getVaultPaths: () => VaultPath[],
): CompletionResult | null {
    const from = ctx.pos - rawValue.length // doc pos where the value text begins
    // Tolerate quotes in a YAML-quoted value for MATCHING, but anchor `from` at the
    // value start (quote included) and `to` past the closing one,
    // so accepting replaces the whole token and leaves no dangling quote.
    const q = rawValue.replace(/^["']/, '').replace(/["']$/, '')

    const candidates: VaultPath[] =
        type.scope === 'templates'
            ? getTemplatePaths().map(path => ({ path, kind: 'file' as const }))
            : getVaultPaths().filter(e => !type.only || e.kind === type.only)

    const ranked = rankPaths(candidates, q)
    const pages: IconedCompletion[] = (type.pages ?? [])
        .filter(p => p.startsWith(q.toLowerCase()))
        .map(label => ({ label, type: 'enum', detail: 'page', iconName: 'AppWindow' }))
    if (!ranked.length && !pages.length) return null
    const options: IconedCompletion[] = [
        ...pages,
        ...ranked.slice(0, 50).map(e => ({
            label: e.path,
            type: 'path',
            iconName: e.kind === 'dir' ? 'Folder' : 'File',
            ...written(e.path),
        })),
    ]
    return { from, to: quotedEnd(ctx, rawValue), options, filter: false }
}

/**
 * Completion for a `scope:"fs"` path value — the filesystem-rooted counterpart of
 * pathCompletions. The candidate listing lives on the backend (it must readdir the
 * real filesystem), so this is ASYNC: it returns a Promise the autocomplete engine
 * awaits. The server already filters by the typed basename and returns full display
 * paths, so we pass them straight through (`filter:false`) and anchor `from` at the
 * value start, replacing the whole token on accept. No `validFor`, so each keystroke
 * re-queries (re-listing the parent dir as the user drills down).
 */
function fsPathCompletions(
    ctx: CompletionContext,
    rawValue: string,
    only: 'dir' | 'file' | undefined,
    listFsPaths: (value: string, only?: 'dir' | 'file') => Promise<VaultPath[]>,
): Promise<CompletionResult | null> {
    const from = ctx.pos - rawValue.length
    const q = rawValue.replace(/^["']/, '').replace(/["']$/, '')
    return listFsPaths(q, only).then((entries): CompletionResult | null => {
        if (!entries.length) return null
        const options: IconedCompletion[] = entries.slice(0, 50).map(e => ({
            label: e.path,
            type: 'path',
            iconName: e.kind === 'dir' ? 'Folder' : 'File',
            ...written(e.path),
        }))
        return { from, to: quotedEnd(ctx, rawValue), options, filter: false }
    })
}

/** The keys of the sections around a line indented by `indent`, outermost first; [] at the top level.
 *  Null under anything but plain section headers (a list item, a value). */
function sectionPathAt(
    ctx: CompletionContext,
    lineNumber: number,
    indent: number,
): string[] | null {
    const path: string[] = []
    let need = indent
    for (let n = lineNumber - 1; need > 0 && n >= 1; n--) {
        const text = ctx.state.doc.line(n).text
        if (!/^\s*[^\s#]/.test(text)) continue
        const at = text.match(/^\s*/)![0].length
        if (at >= need) continue
        const header = text.match(/^\s*([\w-]+):\s*(?:\s#.*)?$/)
        if (!header) return null
        path.unshift(header[1]!)
        need = at
    }
    return need > 0 ? null : path
}

/** The value on the cursor's `key: value` line, when the cursor is in or at an end of it. */
function valueAt(
    ctx: CompletionContext,
): { key: string; from: number; to: number; text: string } | null {
    const line = ctx.state.doc.lineAt(ctx.pos)
    const m = line.text.match(/^\s*-?\s*([\w-]+):[ \t]*/)
    if (!m) return null
    const rest = line.text.slice(m[0].length)
    const quoted = rest.match(/^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*')/)
    const text = quoted ? quoted[0] : rest.replace(/(^|\s)#.*$/, '').trimEnd()
    const from = line.from + m[0].length
    const to = from + text.length
    return ctx.pos < from || ctx.pos > to
        ? null
        : { key: m[1]!, from, to, text }
}

/** What a row that puts the word `value` in the file writes: quoted when yaml would read it as anything
 *  else, as it reads `#93BDB0` as a comment. */
const written = (value: string): Pick<Completion, 'apply'> => {
    const apply = settingText(value)
    return apply === value ? {} : { apply }
}

/** The values a key takes, each row saying what it is: a command's or daily note's label, else
 *  `default` on the default of a boolean or an enum. */
function valueRows(entry: SchemaEntry, ctx: CompletionContext): Completion[] {
    const type = entry.type
    // Toolbar `command:` enum carries allowPrefixes ["daily-note:"] — also offer the
    // document's configured daily-note ids (so daily-note:<id> autocompletes).
    const isCommand =
        typeof type === 'object' &&
        type.kind === 'enum' &&
        type.allowPrefixes?.includes('daily-note:')
    const dailyIds = isCommand
        ? dailyNoteIdsFromDoc(ctx.state.doc.toString())
        : []
    const dailyLabels = new Map<string, string>(
        dailyIds.map(d => [`daily-note:${d.id}`, d.label || d.id]),
    )
    const marksDefault =
        type === 'boolean' || (typeof type === 'object' && type.kind === 'enum')
    return [...valueOptions(type, ctx.state.doc.toString()), ...dailyLabels.keys()].map(label => {
        const detail =
            dailyLabels.get(label) ??
            commandLabel(label) ?? // non-undefined for command ids
            (marksDefault && label === String(entry.default)
                ? 'default'
                : undefined)
        return {
            label,
            type: 'enum',
            ...(detail ? { detail } : {}),
            // a switch's two are no words: quoted, they would be
            ...(type === 'boolean' ? {} : written(label)),
        }
    })
}

/** The one row of a number: its default, with the range it takes. Typing anything closes it, so
 *  Enter after a typed number stays a new line. */
function numberCompletion(
    entry: SchemaEntry,
    from: number,
    to: number,
): CompletionResult | null {
    if (entry.default === undefined) return null
    const { min, max } = entry
    const range =
        min !== undefined && max !== undefined
            ? `${min} to ${max}`
            : min !== undefined
              ? `at least ${min}`
              : max !== undefined
                ? `at most ${max}`
                : ''
    const detail = range ? `default, ${range}` : 'default'
    return {
        from,
        to,
        options: [{ label: settingText(entry.default), type: 'enum', detail }],
        filter: false,
        update: (_current, at) => ({ from: at, options: [] }),
    }
}

/** A key's row where the settings index has no say: inside a list item, a map, a type registry. */
function keyRow(name: string, e: SchemaEntry): Completion {
    const isToken = typeof e.type === 'object' && e.type.kind === 'token'
    const detail = isToken
        ? (e.doc ?? '')
        : [typeLabel(e.type), rangeLabel(e)].filter(Boolean).join(' ')
    const info = docInfo(e)
    return {
        label: name,
        type: 'property',
        detail,
        ...(info ? { info } : {}),
    }
}

/** What a setting takes and its default, for the info panel. */
function settingInfo(entry: SchemaEntry): string {
    return [docInfo(entry), rangeLabel(entry)].filter(Boolean).join('\n')
}

/** The rows at a key position in a section the settings index covers: the section's own names that
 *  start with what is typed, then every other setting that answers it, best first. */
function settingRows(
    ctx: CompletionContext,
    index: Setting[],
    schema: Schema,
    section: string[],
    typed: string,
): Completion[] {
    const under = section.map(k => `${k}.`).join('')
    const byId = new Map(index.map(s => [s.id, s]))
    const listed = new Set<string>()
    const isHere = (s: Setting) =>
        s.path.length === section.length + 1 && s.id === under + s.key
    // Another section's line is written into the file as it stands without the typed word, so
    // a file that does not parse then takes no such row.
    const doc = ctx.state.doc
    const removal = typedRemoval(doc, ctx.pos - typed.length, ctx.pos)
    const rest =
        doc.sliceString(0, removal.from) + doc.sliceString(removal.to)
    const settingRow = (hit: Setting): Completion => {
        const s = isToken(hit) ? { ...hit, default: themeTokenValue(rest, hit.key) } : hit
        const info = settingInfo({ ...s.entry, default: s.default })
        return {
            label: isHere(s) ? s.key : s.id,
            type: 'property',
            detail: s.about,
            ...(info ? { info } : {}),
            apply: applySetting(s, isHere(s)),
        }
    }

    const p = typed.toLowerCase()
    const own = Object.entries(schema)
        .filter(([name]) => name.toLowerCase().startsWith(p))
        .map(([name, e]): Completion => {
            const setting = byId.get(under + name)
            if (!setting)
                return { ...keyRow(name, e), apply: applyHeader((under + name).split('.'), e) }
            listed.add(setting.id)
            return settingRow(setting)
        })
    if (!typed) return own

    const writable = parseSettingsText(rest) !== null
    const others = findSettings(index, typed)
        .filter(s => !listed.has(s.id) && (writable || isHere(s)))
        .map(settingRow)
    return [...own, ...others]
}

export function settingsCompletionSource(
    getSchema: () => Schema,
    getIconNames: () => string[],
    getTemplatePaths: () => string[],
    getVaultPaths: () => VaultPath[],
    listFsPaths: (value: string, only?: 'dir' | 'file') => Promise<VaultPath[]>,
): CompletionSource {
    // The index is rebuilt only when the schema differs. A schema with custom themes is a new
    // object on every call, so it is told apart by its sections and its theme names.
    let cached: { key: string; index: Setting[] } | null = null
    const indexFor = (schema: Schema): Setting[] => {
        const appearance = fieldsOf(schema.appearance)
        const key = [
            ...Object.keys(schema),
            ...(appearance?.theme ? valueOptions(appearance.theme.type) : []),
        ].join()
        if (cached?.key !== key)
            cached = { key, index: settingsIndex(schema) }
        return cached.index
    }

    return (
        ctx: CompletionContext,
    ): CompletionResult | Promise<CompletionResult | null> | null => {
        const root = getSchema()
        const line = ctx.state.doc.lineAt(ctx.pos)
        const before = line.text.slice(0, ctx.pos - line.from)
        const indent = (before.match(/^\s*/)?.[0] ?? '').length

        // Template-token completion inside a dailyNotes `fileName:` value (e.g. fileName: "{{da").
        // The generic value regex below only captures a trailing non-space token, so it can't
        // see "{{" inside a quoted multi-word filename — handle it explicitly here.
        const tokenMatch = matchTemplateTokenPrefix(before)
        if (tokenMatch) {
            const keyM = before.match(/^\s*-?\s*([\w-]+):/)
            if (keyM) {
                const { sectionKey } = scopeAt(root, ctx, line.number, indent)
                if (sectionKey === 'dailyNotes' && keyM[1] === 'fileName') {
                    const q = tokenMatch.query.toLowerCase()
                    const options = TEMPLATE_TOKENS.filter(t =>
                        t.token.toLowerCase().includes(q),
                    ).map(t => ({ label: t.token, type: 'enum', info: t.doc }))
                    if (options.length)
                        return {
                            from: line.from + tokenMatch.from,
                            options,
                            validFor: /^\{\{[\w+:-]*$/,
                        }
                }
            }
        }

        // With the cursor at the start of a value that is there (selected after a pick), a
        // row takes the whole value's place.
        const value = valueAt(ctx)
        const replacing = (
            res: CompletionResult | null,
        ): CompletionResult | null =>
            res && value && ctx.pos === value.from && value.to > ctx.pos
                ? { ...res, to: value.to, filter: false, validFor: undefined }
                : res

        // Asked for by hand over a value: everything the key takes, the value it has first.
        if (value && ctx.explicit) {
            const scope = scopeAt(root, ctx, line.number, indent)
            const entry = inTypeMap(scope)
                ? undefined
                : scope.schema[value.key]
            if (entry?.type === 'number')
                return numberCompletion(entry, value.from, value.to)
            if (entry && value.text) {
                const now = value.text.replace(/^["']|["']$/g, '')
                const rows = valueRows(entry, ctx)
                const at = rows.findIndex(r => r.label === now)
                if (rows.length && (at >= 0 || ctx.pos < value.to)) {
                    if (at > 0) rows.unshift(...rows.splice(at, 1))
                    return {
                        from: value.from,
                        to: value.to,
                        options: rows,
                        filter: false,
                    }
                }
            }
        }

        // FULL-VALUE position: "key: <value so far>" capturing the WHOLE value (incl.
        // spaces/commas). Handled before the generic \S* match because keybind combos
        // ("Mod+`, Mod+J") and paths with spaces ("Daily Notes") would otherwise be
        // mis-split. Dispatches by field type; other types fall through to the generic
        // value match below.
        const fullVal = before.match(/^\s*-?\s*([\w-]+):\s*(.*)$/)
        if (fullVal) {
            const scope = scopeAt(root, ctx, line.number, indent)
            const { schema } = scope
            const ft = inTypeMap(scope)
                ? 'string'
                : (schema[fullVal[1]]?.type ?? 'string')
            if (ft === 'keybind')
                return replacing(keybindCompletions(ctx, fullVal[2]))
            if (typeof ft === 'object' && ft.kind === 'path') {
                if (!ctx.explicit && fullVal[2].length === 0) return null
                if (ft.scope === 'fs')
                    return fsPathCompletions(
                        ctx,
                        fullVal[2],
                        ft.only,
                        listFsPaths,
                    ).then(replacing)
                return replacing(
                    pathCompletions(
                        ctx,
                        fullVal[2],
                        ft,
                        getTemplatePaths,
                        getVaultPaths,
                    ),
                )
            }
        }

        // VALUE position: "key: <partial>" or "- key: <partial>" (list item).
        const val = before.match(/^\s*-?\s*([\w-]+):\s*(\S*)$/)
        if (val) {
            const [, key, typed] = val
            if (!ctx.explicit && typed.length === 0) return null
            const scope = scopeAt(root, ctx, line.number, indent)
            const { schema } = scope
            // Inside `properties:` or a named schema, a value is a TYPE name (scalar or composite
            // snippet), not a typed field — handle it before the icon/enum/path branches below.
            if (inTypeMap(scope)) return propertyTypeCompletions(ctx, typed)
            const fieldType = schema[key]?.type ?? 'string'

            // icon-typed field -> a "open icon gallery" action (always first) + icon
            // names, EACH row showing its own icon (iconName override). filter:false so the
            // gallery row is never filtered out and our case-insensitive name match owns the
            // list (no stale CM re-filter). The template `template:` and folder paths are
            // `path`-typed now and handled by the full-value branch above.
            if (fieldType === 'icon') {
                const from = ctx.pos - typed.length
                const p = typed.toLowerCase()
                const gallery: IconedCompletion = {
                    label: 'Open icon gallery',
                    type: 'gallery',
                    iconName: 'Grip',
                    apply: (
                        view: EditorView,
                        _c: Completion,
                        applyFrom: number,
                    ) => launchGallery(view, applyFrom, 'icons'),
                }
                const names: IconedCompletion[] = getIconNames()
                    .filter(n => n.toLowerCase().startsWith(p))
                    .slice(0, 50)
                    .map(label => ({ label, type: 'icon', iconName: label }))
                return replacing({
                    from,
                    options: [gallery, ...names],
                    filter: false,
                })
            }

            const entry = schema[key]
            if (!entry) return null
            const p = typed.toLowerCase()
            const options = valueRows(entry, ctx).filter(o =>
                o.label.toLowerCase().startsWith(p),
            )
            if (!options.length) return null
            // Widen validFor so the popup survives typing the ":" in daily-note:<id>.
            return replacing({
                from: ctx.pos - typed.length,
                options,
                validFor: /^[\w:-]*$/,
            })
        }

        // BARE LIST-ITEM position: "- <partial>" with no colon — a scalar inside a
        // `key:`-introduced list. If that list's item type is an enum (e.g. toolbar
        // `commands:`), offer its members; otherwise fall through to the KEY branch
        // (object-list items like `- command:` complete their field keys there).
        const listItem = before.match(/^(\s*)-\s+([\w-]*)$/)
        if (listItem) {
            const itemType = enclosingListItemType(
                root,
                ctx,
                line.number,
                listItem[1].length,
            )
            if (
                itemType &&
                typeof itemType === 'object' &&
                itemType.kind === 'enum'
            ) {
                const typed = listItem[2]
                if (!ctx.explicit && typed.length === 0) return null
                const p = typed.toLowerCase()
                const options = itemType.values
                    .filter(v => v.toLowerCase().startsWith(p))
                    .map(label => {
                        const detail = commandLabel(label) // non-undefined only for command ids
                        return detail
                            ? { label, type: 'enum', detail }
                            : { label, type: 'enum' }
                    })
                if (!options.length) return null
                return {
                    from: ctx.pos - typed.length,
                    options,
                    validFor: /^[\w-]*$/,
                }
            }
        }

        // KEY position: an (optionally `- `-prefixed) partial word, no colon yet.
        const keyM = before.match(/^\s*-?\s*([\w-]*)$/)
        if (keyM) {
            const typed = keyM[1]
            if (!ctx.explicit && typed.length === 0) return null
            const scope = scopeAt(root, ctx, line.number, indent)
            const { schema } = scope
            if (inTypeMap(scope)) return null
            const from = ctx.pos - typed.length

            // Settings of other sections are offered on a line of its own in a section the
            // index covers; a list item, a map or a list keeps to its own names.
            const section =
                /^\s*-/.test(before) || line.text.slice(before.length).trim()
                    ? null
                    : sectionPathAt(ctx, line.number, indent)
            const index = section ? indexFor(root) : []
            if (
                section &&
                index.some(
                    s =>
                        s.path.length > section.length &&
                        section.every((k, i) => s.path[i] === k),
                )
            ) {
                const options = settingRows(
                    ctx,
                    index,
                    schema,
                    section,
                    typed,
                )
                // Not every row starts with what is typed, so CM does no filtering of its own
                // and every keystroke asks again.
                return options.length ? { from, options, filter: false } : null
            }

            const options = Object.entries(schema)
                .filter(([name]) =>
                    name.toLowerCase().startsWith(typed.toLowerCase()),
                )
                .map(([name, e]) => keyRow(name, e))
            if (!options.length) return null
            return { from, options, validFor: /^[\w-]*$/ }
        }
        return null
    }
}

export function settingsCompletion(
    getSchema: () => Schema,
    getIconNames: () => string[],
    getTemplatePaths: () => string[],
    getVaultPaths: () => VaultPath[],
    listFsPaths: (value: string, only?: 'dir' | 'file') => Promise<VaultPath[]>,
): Extension {
    return [
        autocompletion({
            ...completionDisplayConfig,
            defaultKeymap: false, // see completionNavKeymap's doc comment
            override: [
                settingsCompletionSource(
                    getSchema,
                    getIconNames,
                    getTemplatePaths,
                    getVaultPaths,
                    listFsPaths,
                ),
            ],
        }),
        completionNavKeymap,
    ]
}
