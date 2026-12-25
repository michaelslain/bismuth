// Finds a look written by hand in a page: a colour, font, size or corner that stays the same when the
// theme changes. Each is a warning, since a person may want exactly that. Pure.
import { DESIGN_TOKENS } from '../../core/src/theme/designTokens'

/** `line` is 0-based within the text given. `broken` marks markup that is removed or does nothing. */
export type LookFind = { line: number; message: string; broken?: true }

const TOKENS = new Set(DESIGN_TOKENS.map(t => t.key))

const COLOR_NAMES =
    'aqua|aquamarine|beige|black|blue|brown|chocolate|coral|crimson|cyan|fuchsia|gold|goldenrod|gr[ae]y|green|' +
    'hotpink|indigo|ivory|khaki|lavender|lime|magenta|maroon|navy|olive|orange|orchid|pink|plum|purple|red|' +
    'salmon|sienna|silver|skyblue|steelblue|tan|teal|tomato|turquoise|violet|wheat|white|yellow'
/** A colour in a CSS or Vega value: hex, a colour function, or a name such as `lightblue`. */
const COLOR = new RegExp(
    `#[0-9a-f]{3,8}\\b|\\b(?:rgb|hsl|hwb|lab|lch|oklab|oklch)a?\\(|` +
        `(?<![\\w-])(?:light|dark|medium|pale|deep)?(?:${COLOR_NAMES}|slate(?:blue|gr[ae]y)|sea ?green|forestgreen|royalblue|dodgerblue|firebrick|orangered)(?![\\w-])`,
    'i',
)

/** A value without its tokens and addresses, neither of which is a look written by hand. */
const noVars = (value: string) => value.replace(/url\([^)]*\)/gi, ' ').replace(/var\(\s*--[\w-]+\s*(?:,[^()]*)?\)/g, ' ')

/** What is wrong with one CSS declaration's look, or undefined. */
function declarationLook(prop: string, value: string): string | undefined {
    const unknown = [...value.matchAll(/var\(\s*--([\w-]+)/g)].find(m => !TOKENS.has(m[1]!))
    if (unknown) return `--${unknown[1]} is not a design token, list them with: bismuth theme tokens`
    const plain = noVars(value)
    const written = `${prop}: ${value}`
    if (/color|^background|^border|^outline|shadow|^fill$|^stroke$/.test(prop) && COLOR.test(plain))
        return `${written} is a fixed colour, use a token such as var(--accent) or var(--danger)`
    if (/^font(-family)?$/.test(prop) && /[a-z]{3}/i.test(plain.replace(/\b(inherit|initial|unset|normal|bold|italic)\b/gi, '')))
        return `${written} is a fixed font, leave it out or use var(--prose-font) or var(--ui-font-stack)`
    if (prop === 'font-size' && /\d/.test(plain))
        return `${written} is a fixed size, use a token such as var(--fs-lead) or a heading`
    if (/radius$/.test(prop) && /[1-9]/.test(plain)) return `${written} is a fixed corner, use var(--r-card)`
    return undefined
}

// Runs are bounded, so a hostile page costs no more than its length.
const TAG = /<([a-z][\w-]{0,40})((?:\s(?:[^<>"']|"[^"]*"|'[^']*')*)?)>/gi
const ATTR = /(?<![\w:-])([\w:-]{1,64})\s{0,20}=\s{0,20}(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g

/** The looks and dead markup in a page's own HTML. `text` is the page with its code blanked out. */
export function htmlLook(text: string): LookFind[] {
    const finds: LookFind[] = []
    if (!text.includes('<')) return finds
    let line = 0
    let counted = 0
    for (const tag of text.matchAll(TAG)) {
        const name = tag[1]!.toLowerCase()
        for (; counted < tag.index; counted++) if (text[counted] === '\n') line++
        const at = line
        const dead = (message: string) => finds.push({ line: at, message, broken: true })
        const look = (message: string) => finds.push({ line: at, message })
        if (name === 'script' || name === 'iframe') dead(`<${name}> is removed when the page is drawn`)
        else if (name === 'button') dead('<button> does nothing here, use a ```button block')
        else if (name === 'style') look('<style> restyles the whole app, not only this page: leave it out')
        else if (name === 'font') look('<font> does not follow the theme, use a span with a token')
        for (const [, rawAttr, a, b, c] of tag[2]!.matchAll(ATTR)) {
            const attr = rawAttr!.toLowerCase()
            const value = (a ?? b ?? c ?? '').trim()
            if (/^on[a-z]+$/.test(attr)) dead(`${attr}= is removed when the page is drawn, use a \`\`\`button block`)
            else if (attr === 'style')
                for (const declaration of value.split(';')) {
                    const colon = declaration.indexOf(':')
                    if (colon < 0) continue
                    const found = declarationLook(
                        declaration.slice(0, colon).trim().toLowerCase(),
                        declaration.slice(colon + 1).trim(),
                    )
                    if (found) look(found)
                }
            else if (/^(color|bgcolor|fill|stroke)$/.test(attr) && COLOR.test(noVars(value)))
                look(`${attr}="${value}" is a fixed colour, use style="${attr === 'bgcolor' ? 'background' : attr}: var(--accent)"`)
        }
    }
    return finds
}

const isObject = (v: unknown): v is Record<string, unknown> =>
    typeof v === 'object' && v !== null && !Array.isArray(v)

/** Rows, whose words are never a look. */
const ROWS = new Set(['data', 'datasets', 'values', 'usermeta', 'transform', 'params'])
const COLOR_KEY = /^(color|fill|stroke|background)$|Color$/

/** The fixed colours and fonts of a plot's spec, each with the path of its key. */
export function plotLook(spec: Record<string, unknown>): string[] {
    const finds: string[] = []
    const walk = (node: unknown, path: string, inColor: boolean): void => {
        if (Array.isArray(node)) return node.forEach((child, i) => walk(child, `${path}[${i}]`, inColor))
        if (!isObject(node)) return
        for (const [key, value] of Object.entries(node)) {
            if (ROWS.has(key)) continue
            const at = path ? `${path}.${key}` : key
            const color = COLOR_KEY.test(key) || (inColor && key === 'value')
            if (typeof value === 'string') {
                if (color && COLOR.test(value)) finds.push(`${at}: ${value} is a fixed colour, leave it out and the plot takes the theme's`)
                else if (/^font$|Font$/.test(key)) finds.push(`${at}: ${value} is a fixed font, leave it out and the plot takes the app's`)
                else if (key === 'scheme') finds.push(`${at}: ${value} is a fixed set of colours, leave it out and the plot takes the theme's`)
            } else if (key === 'range' && Array.isArray(value) && value.some(v => typeof v === 'string' && COLOR.test(v)))
                finds.push(`${at} is a fixed set of colours, leave it out and the plot takes the theme's`)
            else walk(value, at, inColor || COLOR_KEY.test(key))
        }
    }
    walk(spec, '', false)
    return finds
}
