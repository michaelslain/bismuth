// app/src/editor/configText.ts
// Reads a config file that is being typed: the values it holds, each with its place in the text, and
// what the caret is on. JSON (comments and trailing commas allowed) and TOML. A half-written file is the
// normal case here, so nothing throws: what cannot be read is skipped.

export type Span = { from: number; to: number }
export type ConfigPath = readonly (string | number)[]
export type ConfigKind = 'object' | 'array' | 'string' | 'number' | 'boolean' | 'null' | 'other'
export type ConfigNode = Span & {
    kind: ConfigKind
    /** A string, number or boolean's value. */
    scalar?: string | number | boolean
    fields: { name: string; key: Span; node: ConfigNode | null }[]
    items: ConfigNode[]
}
/** What the caret is on: a setting's name inside `path`, or the value at `path`. `from`..`to` is the
 *  text a pick replaces, `typed` the part of it before the caret. */
export type ConfigSpot = Span & {
    on: 'name' | 'value'
    path: ConfigPath
    typed: string
    /** On a TOML `[table]` header. */
    header?: boolean
    /** A JSON name that follows a value with no comma between. */
    unparted?: boolean
}
export type ConfigRead = { root: ConfigNode; spot: ConfigSpot | null }
export type ConfigFormat = 'json' | 'toml' | 'yaml'

const node = (kind: ConfigKind, from: number, to = from): ConfigNode => ({ kind, from, to, fields: [], items: [] })

function bareNode(text: string, from: number, to: number): ConfigNode {
    const word = text.slice(from, to)
    if (word === 'true' || word === 'false') return { ...node('boolean', from, to), scalar: word === 'true' }
    if (word === 'null') return node('null', from, to)
    if (/^[-+]?(\d[\d_]*)(\.\d[\d_]*)?([eE][-+]?\d+)?$/.test(word))
        return { ...node('number', from, to), scalar: Number(word.replaceAll('_', '')) }
    return node('other', from, to)
}

/** A cursor over the text that both formats read through. */
class Reader {
    i = 0
    spot: ConfigSpot | null = null
    /** The caret is in a comment, where nothing is offered. */
    commented = false
    /** A `.` joins two names. */
    readonly dotted: boolean = false
    constructor(
        readonly text: string,
        readonly pos: number,
        readonly comment: RegExp,
    ) {}
    at(): string {
        return this.text[this.i] ?? ''
    }
    /** Skip white space and comments. `gap` hears of the white space the caret is in. */
    skip(gap?: () => void): void {
        for (;;) {
            const from = this.i
            while (/\s/.test(this.at())) this.i++
            if (gap && this.pos >= from && this.pos <= this.i) gap()
            this.comment.lastIndex = this.i
            const m = this.comment.exec(this.text)
            if (!m) return
            const start = this.i
            this.i += m[0].length
            // the end of a line comment is still in it, the end of a closed block is not
            const end = m[0].endsWith('*/') ? this.i - 1 : this.i
            if (this.pos > start && this.pos <= end) this.commented = true
        }
    }
    /** The caret at a place with nothing typed yet; white space right behind a word belongs to the word. */
    empty(on: ConfigSpot['on'], path: ConfigPath, extra: Partial<ConfigSpot> = {}): void {
        this.spot ??= { on, path, from: this.pos, to: this.pos, typed: '', ...extra }
    }
    /** `from`..the cursor is a name or a value: note it when the caret is in it. */
    note(on: ConfigSpot['on'], path: ConfigPath, from: number, extra: Partial<ConfigSpot> = {}): void {
        if (this.pos < from || this.pos > this.i) return
        const word = this.text.slice(from, this.i)
        const typed = this.text.slice(from, this.pos).replace(/^["']/, '').replace(/["']$/, '')
        // An unclosed quote runs to the end of its line, or to the quote that opens the next word: text that
        // is not this one's. Behind a real end there is a gap, a comment or a mark of the format.
        const ends = on === 'name' && this.dotted ? /^(?:$|[\s,:=\]}#.]|\/[/*])/ : /^(?:$|[\s,:=\]}#]|\/[/*])/
        const behind = this.text.slice(this.i, this.i + 2)
        const open = /^["']/.test(word) && (word.length < 2 || word.at(-1) !== word[0] || !ends.test(behind))
        this.spot = { on, path, from, to: open ? this.pos : this.i, typed, ...extra }
    }
    /** A quoted string on one line; an unclosed one ends with its line. TOML's `'` takes a `\` as it is. */
    quoted(escapes = true): ConfigNode {
        const from = this.i
        const q = this.at()
        this.i++
        while (this.i < this.text.length && this.at() !== q && this.at() !== '\n') this.i += this.at() === '\\' && escapes ? 2 : 1
        if (this.at() === q) this.i++
        this.i = Math.min(this.i, this.text.length)
        const raw = this.text.slice(from, this.i)
        let scalar = raw.slice(1, raw.length > 1 && raw.endsWith(q) ? -1 : undefined)
        if (q === '"')
            try {
                scalar = JSON.parse(raw) as string
            } catch {}
        return { ...node('string', from, this.i), scalar }
    }
    bare(stop: RegExp): Span {
        const from = this.i
        while (this.i < this.text.length && !stop.test(this.at())) this.i++
        return { from, to: this.i }
    }
}

/** Deeper than any config goes; the reading is recursive. */
const DEEPEST = 100

function jsonValue(r: Reader, path: ConfigPath): ConfigNode | null {
    if (path.length > DEEPEST && /[[{]/.test(r.at())) return null
    if (r.at() === '{') return jsonObject(r, path)
    if (r.at() === '[') {
        const n = node('array', r.i++)
        for (;;) {
            const at = [...path, n.items.length]
            r.skip(() => r.empty('value', at))
            if (!r.at() || r.at() === '}') break
            if (r.at() === ']') {
                r.i++
                break
            }
            if (r.at() === ',') {
                r.i++
                continue
            }
            const before = r.i
            const item = jsonValue(r, at)
            if (item) n.items.push(item)
            if (r.i === before) r.i++
        }
        n.to = r.i
        return n
    }
    const from = r.i
    const n = /["']/.test(r.at()) ? r.quoted() : bareNode(r.text, from, r.bare(/[\s,:{}[\]"']/).to)
    if (n.to === n.from) return null
    r.note('value', path, from)
    return n
}

function jsonObject(r: Reader, path: ConfigPath): ConfigNode {
    const n = node('object', r.i++)
    let unparted = false
    for (;;) {
        r.skip(() => r.empty('name', path, { unparted }))
        if (!r.at() || r.at() === ']') break
        if (r.at() === '}') {
            r.i++
            break
        }
        if (r.at() === ',') {
            r.i++
            unparted = false
            continue
        }
        const from = r.i
        const name = /["']/.test(r.at()) ? String(r.quoted().scalar) : r.text.slice(from, r.bare(/[\s,:{}[\]"']/).to)
        if (r.i === from) {
            r.i++
            continue
        }
        r.note('name', path, from, { unparted })
        unparted = true
        const key = { from, to: r.i }
        r.skip()
        let value: ConfigNode | null = null
        if (r.at() === ':') {
            r.i++
            const at = [...path, name]
            r.skip(() => r.empty('value', at))
            // a name with nothing behind it yet: what follows is the next one
            if (!/^(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|[\w$-]+)\s*:/.test(r.text.slice(r.i, r.i + 200))) value = jsonValue(r, at)
        }
        n.fields.push({ name, key, node: value })
    }
    n.to = r.i
    return n
}

function readJson(text: string, pos: number): ConfigRead {
    const r = new Reader(text, pos, /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/y)
    r.skip()
    const root = r.at() === '{' ? jsonObject(r, []) : node('object', 0)
    return { root, spot: r.commented || pos > root.to ? null : r.spot }
}

/** A table's header, from the start of its line. */
const TOML_TABLE = /^(?:\[\[[\w-][\w."' -]*\]\]|\[[\w-][\w."' -]*\])[ \t\r]*(?:\n|#|$)/
const TOML_WORD = /[\s,=#{}[\]"']/

class TomlReader extends Reader {
    override readonly dotted = true
    readonly closed = tomlClosed(this.text)
}

const TOML_MARKS =
    /"""(?:\\[\s\S]|[^\\])*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|"(?:\\.|[^"\\\n])*"?|'[^'\n]*'?|#[^\n]*|\n[ \t]*(?:\[\[[\w."' -]+\]\]|\[[\w."' -]+\])(?=[ \t\r]*(?:\n|#|$))|[{}[\]]/g

/** Where each `{` and `[` that is closed before the next table ends. */
function tomlClosed(text: string): Map<number, number> {
    const closed = new Map<number, number>()
    let open: { at: number; mark: string }[] = []
    for (const m of text.matchAll(TOML_MARKS)) {
        const mark = m[0]
        // a list on a line of its own reads like a table header, but only inside another list
        if (mark[0] === '\n') open = open.at(-1)?.mark === '[' ? open : []
        else if (mark === '{' || mark === '[') open.push({ at: m.index, mark })
        else if (mark === '}' || mark === ']') {
            if (open.at(-1)?.mark !== (mark === '}' ? '{' : '[')) continue
            const { at } = open.pop()!
            closed.set(at, m.index)
        }
    }
    return closed
}

function tomlValue(r: TomlReader, path: ConfigPath): ConfigNode | null {
    if (path.length > DEEPEST && /[[{]/.test(r.at())) return null
    const from = r.i
    const block = /"""(?:\\[\s\S]|[^\\])*?(?:"""|$)|'''[\s\S]*?(?:'''|$)/y
    block.lastIndex = from
    const long = block.exec(r.text)
    if (long) {
        r.i += long[0].length
        return { ...node('string', from, r.i), scalar: long[0].slice(3, -3) }
    }
    if (r.at() === '"' || r.at() === "'") {
        const n = r.quoted(r.at() === '"')
        r.note('value', path, from)
        return n
    }
    if (r.at() === '[') {
        const n = node('array', r.i++)
        for (;;) {
            const at = [...path, n.items.length]
            const gap = r.i
            r.skip(() => r.empty('value', at))
            if (!r.at()) break
            // a line that starts a setting or a table: the list was never closed, and that line is not its
            const ahead = r.text.slice(r.i, r.i + 120)
            if (/^[\w.-]+\s*=/.test(ahead) || (!r.closed.has(from) && r.text.slice(gap, r.i).includes('\n') && TOML_TABLE.test(ahead))) {
                r.i = gap
                break
            }
            if (r.at() === ']') {
                r.i++
                break
            }
            const before = r.i
            const item = r.at() === ',' ? null : tomlValue(r, at)
            if (item) n.items.push(item)
            if (r.i === before) r.i++
        }
        n.to = r.i
        return n
    }
    if (r.at() === '{') {
        const n = node('object', r.i++)
        // It may run over lines, but one that is never closed ends with its own.
        const line = r.text.indexOf('\n', r.i)
        const last = r.closed.has(from) ? r.closed.get(from)! + 1 : line < 0 ? r.text.length : line
        while (r.i < last) {
            const gap = r.i
            r.skip(() => r.pos <= last && r.empty('name', path))
            if (r.i >= last) {
                r.i = gap
                break
            }
            if (r.at() === ',') {
                r.i++
                continue
            }
            if (r.at() === '}') {
                r.i++
                break
            }
            const before = r.i
            tomlSetting(r, n, path)
            if (r.i === before) r.i++
        }
        n.to = r.i
        return n
    }
    const { to } = r.bare(/[\s,#{}[\]"'=]/)
    if (to === from) return null
    r.note('value', path, from)
    return bareNode(r.text, from, to)
}

/** `a.b."c"`: the names of a dotted key, each noted as a name inside the ones before it. */
function tomlNames(r: TomlReader, path: ConfigPath, header: boolean): { name: string; key: Span }[] {
    const names: { name: string; key: Span }[] = []
    for (;;) {
        while (/[ \t]/.test(r.at())) r.i++
        const from = r.i
        const name =
            r.at() === '"' || r.at() === "'"
                ? String(r.quoted(r.at() === '"').scalar)
                : r.text.slice(from, r.bare(/[\s,=#{}[\]"'.]/).to)
        if (r.pos >= from && r.pos <= r.i) r.note('name', [...path, ...names.map(n => n.name)], from, header ? { header } : {})
        if (r.i > from) names.push({ name, key: { from, to: r.i } })
        while (/[ \t]/.test(r.at())) r.i++
        if (r.at() !== '.') return names
        r.i++
    }
}

/** The object at `names` under `at`, made where it is missing; the last item of a list of tables. */
function tomlStep(at: ConfigNode, name: string, key: Span): ConfigNode {
    const found = at.fields.find(f => f.name === name)?.node
    if (found) return found.kind === 'array' ? (found.items.at(-1) ?? found) : found
    const made = node('object', key.from, key.to)
    at.fields.push({ name, key, node: made })
    return made
}

function tomlSetting(r: TomlReader, into: ConfigNode, path: ConfigPath): void {
    const names = tomlNames(r, path, false)
    const last = names.pop()
    if (!last) return
    if (r.at() !== '=') {
        for (const n of names) into = tomlStep(into, n.name, n.key)
        into.fields.push({ ...last, node: null })
        return
    }
    r.i++
    const gap = r.i
    while (/[ \t]/.test(r.at())) r.i++
    const at = [...path, ...names.map(n => n.name), last.name]
    if (r.pos >= gap && r.pos <= r.i) r.empty('value', at)
    for (const n of names) into = tomlStep(into, n.name, n.key)
    into.fields.push({ ...last, node: !r.at() || TOML_WORD.test(r.at()) && /[\s#]/.test(r.at()) ? null : tomlValue(r, at) })
}

function readToml(text: string, pos: number): ConfigRead {
    const r = new TomlReader(text, pos, /#[^\n]*/y)
    const root = node('object', 0, text.length)
    let into = root
    let path: ConfigPath = []
    for (;;) {
        r.skip(() => r.empty('name', path))
        if (!r.at()) break
        const before = r.i
        if (r.at() === '[') {
            const list = r.text[r.i + 1] === '['
            r.i += list ? 2 : 1
            const names = tomlNames(r, [], true)
            into = root
            path = []
            names.forEach((n, k) => {
                if (list && k === names.length - 1) {
                    let f = into.fields.find(x => x.name === n.name)
                    if (!f) into.fields.push((f = { ...n, node: node('array', n.key.from, n.key.to) }))
                    const items = (f.node ??= node('array', n.key.from, n.key.to)).items
                    path = [...path, n.name, items.length]
                    items.push((into = node('object', n.key.from, n.key.to)))
                    return
                }
                const next = into.fields.find(x => x.name === n.name)?.node
                path = next?.kind === 'array' ? [...path, n.name, Math.max(0, next.items.length - 1)] : [...path, n.name]
                into = tomlStep(into, n.name, n.key)
            })
        } else tomlSetting(r, into, path)
        // whatever is left of the line is not a setting; a comment is skipped by the next round
        if (r.i === before || !/[\s#]/.test(r.at() || ' ')) r.bare(/\n/)
        while (/[ \t]/.test(r.at())) r.i++
        if (r.at() && r.at() !== '\n' && r.at() !== '\r' && r.at() !== '#') r.bare(/\n/)
    }
    return { root, spot: r.commented ? null : r.spot }
}

/** Read `text`; `pos` is the caret, for `spot`. */
export function readConfig(text: string, format: ConfigFormat, pos = -1): ConfigRead {
    if (format === 'json') return readJson(text, pos)
    if (format === 'toml') return readToml(text, pos)
    return { root: node('object', 0), spot: null }
}
