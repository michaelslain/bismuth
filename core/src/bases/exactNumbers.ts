// Numbers JavaScript cannot hold. `9007199254740993` reads as 9007199254740992, so a number that is read and
// written back can come out as another one. A row edit keeps the text of every field it does not change; this
// module is for the two places that write a number they were given: a base converted to JSON Lines keeps its
// digits, and a row given to the CLI as JSON is refused.
import { Scalar, visit, type Document } from 'yaml'

/** A decimal number as its sign, digits and power of ten, the same for every spelling of one value. */
function canonical(text: string): string {
    const m = text.match(/^([-+]?)(\d*)\.?(\d*)(?:[eE]([-+]?\d+))?$/)
    if (!m) return text
    const digits = (m[2] + m[3]).replace(/^0+/, '')
    let end = digits.length
    while (digits[end - 1] === '0') end--
    const kept = digits.slice(0, end)
    return `${m[1] === '-' ? '-' : ''}${kept}e${Number(m[4] ?? 0) - m[3].length + digits.length - kept.length}`
}

/** `0x1f` and `0o17` as decimal digits, any other text without the `_` YAML 1.1 allows in a number. */
const decimal = (text: string) => (/^0[xo]/i.test(text) ? String(BigInt(text)) : text.replaceAll('_', ''))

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
    const [, sign, whole, fraction, exponent] = decimal(text).match(/^([-+]?)(\d*)(?:\.(\d*))?([eE][-+]?\d+)?$/)!
    return `${sign === '-' ? '-' : ''}${whole.replace(/^0+(?=\d)/, '') || '0'}${fraction ? `.${fraction}` : ''}${exponent ?? ''}`
}

/** A value `JSON.stringify` writes as the digits of `text`. Where the runtime has no such thing (it is newer
 *  than some webviews), this throws: the caller must not write a rounded number instead. */
export function exactNumber(text: string): unknown {
    const { rawJSON } = JSON as unknown as { rawJSON?: (text: string) => unknown }
    if (!rawJSON) throw new Error(`${text} is too large to be kept exactly here`)
    return rawJSON(jsonNumber(text))
}

/** `doc.toJS()` for `JSON.stringify`, nothing lost: a number it would round keeps its digits, and `.inf` and
 *  `.nan`, which JSON writes as null, become their text. Changes `doc`. */
export function exactJS(doc: Document.Parsed): unknown {
    visit(doc, {
        Scalar(key, node: Scalar) {
            if (typeof node.value !== 'number' || !node.source) return
            if (losesDigits(node.source)) node.value = key === 'key' ? jsonNumber(node.source) : exactNumber(node.source)
            else if (!Number.isFinite(node.value)) node.value = node.source
        },
    })
    return doc.toJS()
}

/** The first number of a JSON text that `JSON.parse` would round, as it is written. */
export function roundedNumber(json: string): string | undefined {
    let found: string | undefined
    // The third argument holds the text a value was read from.
    const look = (_key: string, value: unknown, at?: { source?: string }) => {
        if (typeof value === 'number' && at?.source !== undefined && losesDigits(at.source)) found ??= at.source
        return value
    }
    JSON.parse(json, look as (key: string, value: unknown) => unknown)
    return found
}
