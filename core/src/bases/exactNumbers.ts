// Numbers JavaScript cannot hold. `9007199254740993` reads as 9007199254740992, so a number that is read and
// written back can come out as another one. A row edit keeps the text of every field it does not change; this
// module is for the places that take a number as it is written: a base converted to JSON Lines keeps its
// digits, a row is found by all the digits of a field, a row or a property is printed with all of them, and
// JSON given to the CLI is refused.
import { isMap, isPair, isScalar, isSeq, parseDocument, type Document, type Scalar, type ScalarTag } from 'yaml'

/** A decimal number as its sign, digits and power of ten, the same for every spelling of one value. */
function canonical(text: string): string {
    // one way to read each text, or a very long one that is no number takes minutes to refuse
    const m = text.match(/^([-+]?)(\d*)(?:\.(\d*))?(?:[eE]([-+]?\d+))?$/)
    if (!m) return text
    const fraction = m[3] ?? ''
    const digits = (m[2] + fraction).replace(/^0+/, '')
    let end = digits.length
    while (digits[end - 1] === '0') end--
    const kept = digits.slice(0, end)
    return `${m[1] === '-' ? '-' : ''}${kept}e${Number(m[4] ?? 0) - fraction.length + digits.length - kept.length}`
}

/** `0x1f`, `0o17` and `0b11` as decimal digits, any other text as it is; the `_` YAML 1.1 allows in a number goes. */
function decimal(text: string): string {
    const plain = text.replaceAll('_', '')
    const digits = plain.replace(/^[-+]/, '')
    if (!/^0[xob]/i.test(digits)) return plain
    return `${plain.startsWith('-') ? '-' : ''}${BigInt(digits)}`
}

/** Whether a number written as `text` is too large to come back with the same digits. A long fraction, which
 *  only loses precision (0.1234567890123456789), is not. */
export function losesDigits(text: string): boolean {
    const plain = decimal(text)
    if (!/\d/.test(plain)) return false // .inf, .nan
    const n = Number(plain)
    if (Number.isNaN(n) || Math.abs(n) <= Number.MAX_SAFE_INTEGER) return false
    return canonical(plain) !== canonical(String(n))
}

/** A YAML or table number in JSON's spelling, every digit kept: `+007.50` is `7.50`, `.5` is `0.5`. */
export function jsonNumber(text: string): string {
    const [, sign, whole = '', fraction, exponent] = decimal(text).match(/^([-+]?)(\d*)(?:\.(\d*))?([eE][-+]?\d+)?$/)!
    return `${sign === '-' ? '-' : ''}${whole.replace(/^0+(?=\d)/, '') || '0'}${fraction ? `.${fraction}` : ''}${exponent ?? ''}`
}

/** A value `JSON.stringify` writes as the digits of `text`. Where the runtime has no such thing (it is newer
 *  than some webviews), this throws: the caller must not write a rounded number instead. */
export function exactNumber(text: string): unknown {
    const { rawJSON } = JSON as unknown as { rawJSON?: (text: string) => unknown }
    if (!rawJSON) throw new Error(`${text} is too large to be kept exactly here`)
    return rawJSON(jsonNumber(text))
}

/** Every scalar under `node`. `visit` of `yaml` copies the whole path at each level, slow in a deep value. */
function eachScalar(node: unknown, see: (node: Scalar, isKey: boolean) => void, isKey = false): void {
    if (isScalar(node)) see(node, isKey)
    else if (isSeq(node)) for (const item of node.items) eachItem(item, see)
    else if (isMap(node)) for (const item of node.items) eachItem(item, see)
}
function eachItem(item: unknown, see: (node: Scalar, isKey: boolean) => void): void {
    if (!isPair(item)) return eachScalar(item, see)
    eachScalar(item.key, see, true)
    eachScalar(item.value, see)
}

/** `doc.toJS()` for `JSON.stringify`, nothing lost: a number it would round keeps its digits, and `.inf` and
 *  `.nan`, which JSON writes as null, become their text. Changes `doc`. */
export function exactJS(doc: Document.Parsed): unknown {
    eachScalar(doc.contents, (node, isKey) => {
        if (typeof node.value !== 'number' || !node.source) return
        if (losesDigits(node.source)) node.value = isKey ? jsonNumber(node.source) : exactNumber(node.source)
        else if (!Number.isFinite(node.value)) node.value = node.source
    })
    return doc.toJS()
}

/** Whether two texts write one number, digit for digit: `1e3` and `1000`. */
export const sameNumber = (a: string, b: string): boolean => canonical(a) === canonical(b)

type Reviver = (key: string, value: unknown) => unknown

/** `JSON.parse`, with each number it would round held as its digits (`exactNumber`). */
export function parseExact(json: string): unknown {
    // The third argument holds the text a value was read from.
    const exact = (_key: string, value: unknown, at?: { source?: string }) =>
        typeof value === 'number' && at?.source !== undefined && losesDigits(at.source) ? exactNumber(at.source) : value
    return JSON.parse(json, exact as Reviver)
}

/** `JSON.parse`, with each number held as its digits, also one that it would not round: written over a number that rounds to the same one, it is then told from that. */
export function parseWritten(json: string): unknown {
    const written = (_key: string, value: unknown, at?: { source?: string }) =>
        typeof value === 'number' && at?.source !== undefined ? exactNumber(at.source) : value
    return JSON.parse(json, written as Reviver)
}

/** The first number of a JSON text that `JSON.parse` would round, as it is written. */
export function roundedNumber(json: string): string | undefined {
    let found: string | undefined
    // The third argument holds the text a value was read from.
    const look = (_key: string, value: unknown, at?: { source?: string }) => {
        if (typeof value === 'number' && at?.source !== undefined && losesDigits(at.source)) found ??= at.source
        return value
    }
    JSON.parse(json, look as Reviver)
    return found
}

// ---- read as a number, printed as it is written -----------------------------------------------------------
// What is read from a file holds plain numbers, rounded where they must be, so sorting, filters and sums work. An
// object with a rounded one also remembers its digits under a symbol: a spread copies them, JSON and
// `Object.keys` do not see them, and `exactJson` prints them.

const DIGITS = Symbol('digits')
type Held = Record<string, unknown> & { [DIGITS]?: Record<string, string> }

const canPrintDigits = (): boolean => 'rawJSON' in JSON
/** The digits `exactNumber` holds, undefined for any other value. */
export const digitsOf = (value: unknown): string | undefined =>
    (JSON as unknown as { isRawJSON?: (v: unknown) => boolean }).isRawJSON?.(value) ? (value as { rawJSON: string }).rawJSON : undefined

/** Whether `value`, from {@link parseWritten}, is or holds a number held as its digits. */
export const holdsDigits = (value: unknown): boolean =>
    value !== null && typeof value === 'object' && (digitsOf(value) !== undefined || Object.values(value).some(holdsDigits))

/** Whether `text` may hold a number that is rounded when it is read; most text is ruled out by this alone. */
const mayRound = (text: string): boolean => /\d{16}|\d\.?e[-+]?\d|0x[\da-f]{14}|0o\d{18}/i.test(text)

/** Whether an object has been given digits since this process started: until then JSON needs no closer look. */
let anyKept = false

/** Remember that the number under `key` is written `digits`. */
export function keepDigits(held: object, key: string, digits: string): void {
    if (!canPrintDigits()) return
    keepAll(held, { ...(held as Held)[DIGITS], [key]: digits })
}

/** A new record each time, since the copies of an object share the one it had. */
function keepAll(held: object, digits: Record<string, string>): void {
    anyKept = true
    ;(held as Held)[DIGITS] = digits
}

/** The digits of the number under `key` where reading it rounded it; undefined once it was given another value. */
export function digitsAt(held: object, key: string): string | undefined {
    const digits = (held as Held)[DIGITS]
    if (!digits || !Object.hasOwn(digits, key)) return undefined
    return Number(digits[key]) === (held as Held)[key] ? digits[key] : undefined
}

/** `value`, with the digits that `exact` (the same tree, from `parseExact` or `exactJS`) has for its numbers. */
function withDigits<T>(value: T, exact: unknown, seen = new Set<unknown>()): T {
    if (value === null || typeof value !== 'object' || exact === null || typeof exact !== 'object' || seen.has(value)) return value
    seen.add(value) // a YAML anchor can put a value inside itself
    const kept: [string, string][] = []
    for (const [key, inner] of Object.entries(value)) {
        if (!Object.hasOwn(exact, key)) continue
        const other = (exact as Held)[key]
        const digits = typeof inner === 'number' ? digitsOf(other) : undefined
        if (digits !== undefined) kept.push([key, digits])
        else withDigits(inner, other, seen)
    }
    if (kept.length) keepAll(value, Object.fromEntries(kept))
    return value
}

/** `withDigits`, or `value` as it is where its digits cannot be told (it is nested too deep to walk). */
function tryDigits<T>(value: T, exact: () => unknown): T {
    try {
        return withDigits(value, exact())
    } catch {
        return value
    }
}

/** `JSON.parse` that remembers the digits of a number it rounds. */
export function readJson(text: string): unknown {
    const value = JSON.parse(text) as unknown
    return canPrintDigits() && mayRound(text) ? tryDigits(value, () => parseExact(text)) : value
}

/** `value`, read from the YAML `src`, with the digits of its rounded numbers remembered. */
export function readYamlDigits<T>(value: T, src: string): T {
    if (!canPrintDigits() || !mayRound(src)) return value
    return tryDigits(value, () => exactJS(parseDocument(src, { logLevel: 'error' })))
}

type Replace = (held: Record<string, unknown>, key: string, value: unknown) => unknown

/** `JSON.stringify` with every digit of the numbers that were rounded when they were read. `replace` goes first. */
export function exactJson(data: unknown, { space, replace }: { space?: number; replace?: Replace } = {}): string {
    if (!anyKept && !replace) return JSON.stringify(data, null, space)
    return JSON.stringify(
        data,
        function (this: Record<string, unknown>, key: string, value: unknown) {
            const digits = typeof value === 'number' ? digitsAt(this, key) : undefined
            if (digits !== undefined) return exactNumber(digits)
            return replace ? replace(this, key, value) : value
        },
        space,
    )
}

/** `value` for a YAML writer: each number that was rounded when it was read held as its digits (`YAML_DIGITS`). */
export function exactTree<T>(value: T, made = new Map<unknown, unknown>()): T {
    if (!anyKept || value === null || typeof value !== 'object') return value
    if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype) return value
    const known = made.get(value)
    if (known) return known as T
    const out = (Array.isArray(value) ? [] : {}) as Record<string, unknown>
    made.set(value, out) // first: a YAML anchor can put a value inside itself
    for (const [key, inner] of Object.entries(value)) {
        const digits = digitsAt(value, key)
        // defineProperty, so a `__proto__` key stays a field
        Object.defineProperty(out, key, {
            value: digits === undefined ? exactTree(inner, made) : exactNumber(digits),
            enumerable: true,
            writable: true,
            configurable: true,
        })
    }
    return out as T
}

/** Whether `value`, read from `text`, is written with other digits, those of a long fraction included. */
const isRounded = (text: string, value: number): boolean => /\d/.test(text) && canonical(decimal(text)) !== canonical(String(value))

/** The tags whose value `yaml` writes from what it read, and not from the text: `!!int 1_000` would come out as `.nan`. */
const READ_TAGS = ['int', 'float', 'bool', 'null'].map(name => `tag:yaml.org,2002:${name}`)
const AS_WRITTEN = 'AS_WRITTEN'

/** The text of a tagged scalar, so that it reads as the same thing. */
function writtenText({ source = '', type }: Scalar): string {
    if (source.includes('\n')) return JSON.stringify(source)
    if (type === 'PLAIN') return source
    return type === 'QUOTE_SINGLE' ? `'${source.replaceAll("'", "''")}'` : JSON.stringify(source)
}

/** Lets `yaml` write a tagged scalar as its text ({@link keepTagged}). */
export const YAML_WRITTEN: ScalarTag[] = READ_TAGS.map(tag => ({
    tag,
    format: AS_WRITTEN,
    default: true,
    resolve: text => text,
    test: /(?!)/,
    stringify: writtenText,
}))

/** Looks at the tagged scalars of `doc`, parsed with `YAML_WRITTEN`, before an edit. What it returns is called after the
 *  edit: those that still hold what they held are then written as they were. One that was given a value its tag is not
 *  for loses the tag, which would make `.nan` of a text. */
export function keepTagged(doc: Document): () => void {
    const held = new Map<Scalar, unknown>()
    eachScalar(doc.contents, node => {
        if (node.tag && READ_TAGS.includes(node.tag)) held.set(node, node.value)
    })
    return () => {
        for (const [node, was] of held) {
            if (Object.is(node.value, was)) node.format = AS_WRITTEN
            else {
                if (!node.tag!.endsWith(':int') || !Number.isInteger(node.value)) node.tag = undefined
                node.format = undefined
            }
        }
    }
}

/** Has `doc`, parsed with `YAML_DIGITS`, written back with the digits of every number it still holds as it read it. */
export function writeSourceDigits(doc: Document): void {
    if (!canPrintDigits()) return
    eachScalar(doc.contents, node => {
        // one with a tag is `keepTagged`'s, and a text that was set to a number still has the source of the text
        if (node.tag || typeof node.value !== 'number' || node.type !== 'PLAIN' || !node.source || !isRounded(node.source, node.value)) return
        if (Number(decimal(node.source)) !== node.value) return
        // hex and octal are written by their own tag, which takes a BigInt
        if (node.format === 'HEX' || node.format === 'OCT') {
            if (/^[-+]?\d+$/.test(decimal(node.source))) node.value = BigInt(decimal(node.source))
        } else node.value = exactNumber(node.source)
    })
}

/** Lets `yaml` write a number held as its digits. */
export const YAML_DIGITS: ScalarTag = {
    tag: 'tag:yaml.org,2002:float',
    default: true,
    identify: value => digitsOf(value) !== undefined,
    resolve: text => text,
    test: /(?!)/,
    stringify: ({ value }) => digitsOf(value)!,
}
