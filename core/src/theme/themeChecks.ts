// core/src/theme/themeChecks.ts
// What `bismuth theme validate` holds a resolved theme to: every pair of ink and ground the app draws
// is readable, and every row and control has room for the text set in it. A theme's tokens are read the
// way the app projects them (its own, else its parent theme's sizes and colours, else the registry
// default), with `var()`, `color-mix()`, `light-dark()` and `calc()` worked out to plain colours and
// pixels. Pure and bundle-safe.
import { tokenDef, type TokenDef, type TokenMap } from './designTokens'
import { inkHeight } from './fontMetrics'
import { THEME_LOOKS } from './looks'
import type { ColorTokens, ThemeName } from './tokens'

export type ResolvedTheme = { extends: ThemeName; tokens: TokenMap; colors: ColorTokens }
export type ThemeFinding = { field: string; problem: string }

// ── colours ─────────────────────────────────────────────────────────────────────────────────

/** Channels 0 to 255 and alpha 0 to 1. */
export type Rgba = [number, number, number, number]

const FUNCTION = /^(rgb|rgba|hsl|hsla)\((.*)\)$/i

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
    const a = s * Math.min(l, 1 - l)
    const f = (n: number) => {
        const k = (n + ((h % 360) + 360) / 30) % 12
        return 255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))
    }
    return [f(0), f(8), f(4)]
}

/** A plain colour as a token may write it; null for anything else. */
export function parseRgba(input: string): Rgba | null {
    const c = input.trim().toLowerCase()
    if (c === 'transparent') return [0, 0, 0, 0]
    const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(c)
    if (hex) {
        const h = hex[1]!.length < 6 ? hex[1]!.replace(/./g, ch => ch + ch) : hex[1]!
        const n = (i: number) => parseInt(h.slice(i, i + 2), 16)
        return [n(0), n(2), n(4), h.length === 8 ? n(6) / 255 : 1]
    }
    const fn = FUNCTION.exec(c)
    if (!fn) return null
    const parts = fn[2]!.split(/[\s,/]+/).filter(Boolean)
    if (parts.length < 3) return null
    const num = (s: string, full: number) => (s.endsWith('%') ? (parseFloat(s) / 100) * full : parseFloat(s))
    const alpha = parts[3] === undefined ? 1 : num(parts[3], 1)
    const rgb = fn[1]!.startsWith('hsl')
        ? hslToRgb(parseFloat(parts[0]!), num(parts[1]!, 1), num(parts[2]!, 1))
        : ([0, 1, 2].map(i => num(parts[i]!, 255)) as [number, number, number])
    return [...rgb, alpha].some(v => Number.isNaN(v)) ? null : [rgb[0], rgb[1], rgb[2], alpha]
}

/** `top` laid over the opaque `under`, in whole channels as it is painted. */
const over = (top: Rgba, under: Rgba): Rgba => [
    ...([0, 1, 2].map(i => Math.round(top[i]! * top[3] + under[i]! * (1 - top[3]))) as [number, number, number]),
    1,
]

function luminance([r, g, b]: Rgba): number {
    const lin = (v: number) => {
        const s = v / 255
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
    }
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

export const ratioOf = (a: Rgba, b: Rgba): number => {
    const la = luminance(a)
    const lb = luminance(b)
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

/** WCAG contrast ratio; null if either side is not an opaque colour. */
export function contrastRatio(a: string, b: string): number | null {
    const ca = parseRgba(a)
    const cb = parseRgba(b)
    if (!ca || !cb || ca[3] < 1 || cb[3] < 1) return null
    return ratioOf(ca, cb)
}

export const hexOf = (c: Rgba): string =>
    `#${[0, 1, 2].map(i => Math.round(c[i]!).toString(16).padStart(2, '0')).join('')}`

// ── tokens ──────────────────────────────────────────────────────────────────────────────────

/** The value a ColorTokens carries for a field token, as a token string; undefined if absent. */
export function fieldValue(def: TokenDef, full: ColorTokens): string | undefined {
    if (def.field === 'isLight') return full.isLight ? 'light' : 'dark'
    if (def.field === 'accentPalette')
        return def.index === undefined ? undefined : full.accentPalette[def.index]
    const v = (full as unknown as Record<string, unknown>)[def.field as string]
    return typeof v === 'string' ? v : undefined
}

/** What `--key` holds in this theme, or undefined for a name the theme cannot reach. */
function valueOf(theme: ResolvedTheme, key: string): string | undefined {
    const own = theme.tokens[key]
    const def = tokenDef(key)
    if (own !== undefined && !def?.field) return own
    if (def?.field) return fieldValue(def, theme.colors) ?? def.default
    return THEME_LOOKS[theme.extends].sizes?.[key] ?? def?.default
}

/** Split on `sep` outside parentheses. */
function splitTop(s: string, sep: ',' | ' '): string[] {
    const out: string[] = []
    let depth = 0
    let cur = ''
    for (const c of s) {
        if (c === '(') depth++
        else if (c === ')') depth--
        if (depth === 0 && c === sep) {
            out.push(cur.trim())
            cur = ''
        } else cur += c
    }
    out.push(cur.trim())
    return out.filter(Boolean)
}

export type Read = (key: string) => string | undefined

/** A colour expression worked out; null when it is not one this can read. */
export function colorOf(expr: string, read: Read, light: boolean, depth = 0): Rgba | null {
    if (depth > 12) return null
    const s = expr.trim()
    const next = (e: string) => colorOf(e, read, light, depth + 1)
    const ref = /^var\(\s*--([a-z0-9-]+)\s*\)$/.exec(s)
    if (ref) {
        const v = read(ref[1]!)
        return v === undefined ? null : next(v)
    }
    const pair = /^light-dark\((.*)\)$/s.exec(s)
    if (pair) {
        const [a, b] = splitTop(pair[1]!, ',')
        return a && b ? next(light ? a : b) : null
    }
    const mix = /^color-mix\((.*)\)$/s.exec(s)
    if (mix) {
        const [, first, second] = splitTop(mix[1]!, ',')
        if (!first || !second) return null
        const [ink, percent] = splitTop(first, ' ')
        const a = ink ? next(ink) : null
        const b = next(second)
        const p = parseFloat(percent ?? '') / 100
        if (!a || !b || Number.isNaN(p)) return null
        const alpha = a[3] * p + b[3] * (1 - p)
        if (!alpha) return [0, 0, 0, 0]
        const rgb = [0, 1, 2].map(i => (a[i]! * a[3] * p + b[i]! * b[3] * (1 - p)) / alpha)
        return [rgb[0]!, rgb[1]!, rgb[2]!, alpha]
    }
    return parseRgba(s)
}

// ── lengths ─────────────────────────────────────────────────────────────────────────────────

const MATH_TOKEN = /\s*(calc|min|max|clamp|round|-?(?:\d+\.?\d*|\.\d+)(?:px|rem)?(?![a-z%\d.])|[+\-*/(),])/y

/** A length or number token in px; null when it depends on what it is drawn in (em, ch, %, cap). */
export function pixelsOf(expr: string, read: Read, known = new Map<string, number | null>()): number | null {
    let failed = false
    const flat = expr.replace(/var\(\s*--([a-z0-9-]+)\s*\)/g, (_, key: string) => {
        if (failed) return ''
        if (!known.has(key)) {
            known.set(key, null) // until it is worked out: a token inside itself has no value
            const v = read(key)
            if (v !== undefined) known.set(key, pixelsOf(v, read, known))
        }
        const px = known.get(key)!
        if (px === null) failed = true
        return ` ${px} `
    }).trim()
    if (failed) return null
    const tokens: string[] = []
    let at = 0
    while (at < flat.length) {
        MATH_TOKEN.lastIndex = at
        const m = MATH_TOKEN.exec(flat)
        if (!m) return null
        tokens.push(m[1]!)
        at = MATH_TOKEN.lastIndex
    }
    let i = 0
    const sum = (): number => {
        let v = product()
        for (;;) {
            const t = tokens[i]
            if (t === '+') (i++, (v += product()))
            else if (t === '-') (i++, (v -= product()))
            // `8px -2px` lexes as two numbers: a signed one after a value is a subtraction
            else if (t !== undefined && /^-[\d.]/.test(t)) v += product()
            else return v
        }
    }
    const product = (): number => {
        let v = factor()
        for (;;) {
            if (tokens[i] === '*') (i++, (v *= factor()))
            else if (tokens[i] === '/') (i++, (v /= factor()))
            else return v
        }
    }
    const factor = (): number => {
        const t = tokens[i++]
        if (t === '(') {
            const v = sum()
            i++
            return v
        }
        if (t && /^(calc|min|max|clamp|round)$/.test(t)) {
            i++
            const args = [sum()]
            while (tokens[i] === ',') (i++, args.push(sum()))
            i++
            if (t === 'min') return Math.min(...args)
            if (t === 'max') return Math.max(...args)
            if (t === 'clamp') return Math.max(args[0]!, Math.min(args[1]!, args[2]!))
            if (t === 'round') return Math.round(args[0]! / (args[1] ?? 1)) * (args[1] ?? 1)
            return args[0]!
        }
        const n = parseFloat(t ?? '')
        return t?.endsWith('rem') ? n * 16 : n
    }
    const out = sum()
    return Number.isFinite(out) ? out : null
}

// ── contrast ────────────────────────────────────────────────────────────────────────────────

export const TEXT_MIN = 4.5
/** For lines and marks that carry meaning, and for the structure ink where it is never content. */
export const MARK_MIN = 3

type Ground = { name: string; layers: string[] }
type Pair = { ink: string; ground: Ground; min: number }

/** A token's colour, or `over` one: `btn-bg-on over surface-1`. */
const on = (...keys: string[]): Ground => ({
    name: [...keys].reverse().join(' over '),
    layers: keys.map(k => `var(--${k})`),
})
/** A tint a stylesheet mixes itself. */
const tinted = (name: string, under: string, mix: string): Ground => ({
    name: `${name} over ${under}`,
    layers: [`var(--${under})`, mix],
})

/** Every ink a panel or the page carries as words. */
const INKS = ['fg', 'text-muted', 'faint', 'accent', 'danger', 'warning', 'success', 'teal', 'blue', 'violet', 'green', 'gold', 'rose']
const CALLOUT_WORDS = ['note', 'tip', 'success', 'question', 'warning', 'failure', 'danger', 'bug', 'example', 'quote', 'abstract', 'todo', 'important']
const DANGER_TINT = 'color-mix(in srgb, var(--danger) 12%, transparent)'

const pairs = (min: number, inks: string[], grounds: Ground[]): Pair[] =>
    inks.flatMap(ink => grounds.map(ground => ({ ink, ground, min })))

/** The pairs the app draws. A ground's layers run bottom to top. */
const DRAWN: readonly Pair[] = [
    ...pairs(TEXT_MIN, INKS, [on('bg'), on('surface-1')]),
    ...pairs(TEXT_MIN, ['fg'], [
        on('rail'), on('editor'), on('menu-bg'), on('bg', 'pop-bg'), on('bg', 'pop-bg-strong'), on('graph-bg'),
        on('surface-2'), on('surface-3'), on('bg', 'code-bg'), on('bg', 'hover-bg'), on('surface-1', 'hover-bg'),
        on('bg', 'btn-bg'), on('surface-1', 'btn-bg'), on('bg', 'btn-bg-hover'), on('bg', 'state-hover-bg'),
        on('bg', 'state-active-bg'), on('bg', 'state-selected-bg'), on('bg', 'selection'),
    ]),
    ...pairs(TEXT_MIN, ['text-muted'], [on('rail'), on('editor'), on('menu-bg'), on('bg', 'pop-bg'), on('surface-2')]),
    ...pairs(TEXT_MIN, ['accent'], [
        on('rail'), on('menu-bg'), on('bg', 'state-selected-bg'), on('rail', 'state-selected-bg'),
        on('bg', 'btn-bg-on'), on('surface-1', 'btn-bg-on'),
    ]),
    ...pairs(TEXT_MIN, ['fence-ink'], [on('bg', 'code-bg')]),
    ...pairs(TEXT_MIN, ['on-accent'], [
        on('accent'),
        { name: 'accent under the pointer', layers: ['color-mix(in srgb, var(--accent) 86%, var(--fg))'] },
    ]),
    ...pairs(TEXT_MIN, ['danger'], [tinted('the red tint', 'bg', DANGER_TINT), tinted('the red tint', 'surface-1', DANGER_TINT)]),
    ...pairs(TEXT_MIN, CALLOUT_WORDS.map(w => `callout-${w}`), [on('bg')]),
    // the terminal lifts its sixteen colours toward term-fg until they read, so term-fg decides them all
    ...pairs(TEXT_MIN, ['term-fg'], [on('term-bg')]),
    ...pairs(MARK_MIN, ['table-edge'], [on('bg')]),
    ...pairs(MARK_MIN, ['graph-0', 'graph-1', 'graph-2', 'graph-3', 'graph-4', 'node-self'], [on('graph-bg')]),
    ...pairs(MARK_MIN, ['faint'], [on('surface-2'), on('surface-3')]),
]

/** Grounds a theme picks as colours of their own; every other ground is a tint over one of them. */
const PLAIN_GROUNDS = /^(bg|surface-\d|rail|editor|menu-bg|term-bg|graph-bg|accent)$/

type Measured = Pair & { ratio: number }

/** The ratio a pair has in this theme, with `swap` standing in for one token; null for a colour that
 *  cannot be worked out. */
function meter(theme: ResolvedTheme, swap: TokenMap = {}): (pair: Pair) => number | null {
    const read: Read = key => swap[key] ?? valueOf(theme, key)
    const light = read('color-scheme') === 'light'
    const seen = new Map<Ground, Rgba | null>()
    const paint = (ground: Ground): Rgba | null => {
        const known = seen.get(ground)
        if (known !== undefined) return known
        // a see-through bottom layer lies on the window's page
        let out = colorOf('var(--bg)', read, light)
        for (const layer of ground.layers) {
            const c = colorOf(layer, read, light)
            out = out && c ? over(c, out) : null
        }
        seen.set(ground, out)
        return out
    }
    return pair => {
        const under = paint(pair.ground)
        const ink = colorOf(`var(--${pair.ink})`, read, light)
        return under && ink ? ratioOf(over(ink, under), under) : null
    }
}

/** Every drawn pair of this theme with its ratio. */
function measure(theme: ResolvedTheme): Measured[] {
    const ratio = meter(theme)
    return DRAWN.flatMap(pair => {
        // a callout word a theme leaves alone is its hue, checked above
        if (pair.ink.startsWith('callout-') && theme.tokens[pair.ink] === undefined) return []
        const r = ratio(pair)
        return r === null ? [] : [{ ...pair, ratio: r }]
    })
}

const passes = (m: Measured) => m.ratio >= m.min
const idOf = (m: Pair) => `${m.ink}|${m.ground.name}`

/** The colour nearest `from`, toward white or black, that `ok` takes. */
function nearest(from: Rgba, ok: (hex: string) => boolean): string | undefined {
    for (let step = 1; step <= 100; step++)
        for (const end of [255, 0]) {
            const hex = hexOf([0, 1, 2].map(i => from[i]! + (end - from[i]!) * (step / 100)) as unknown as Rgba)
            if (ok(hex)) return hex
        }
    return undefined
}

/** What to write so `failing` passes. A colour of `ink` that leaves every passing pair alone comes first;
 *  then, where one tint (a selection, a hover) is all it fails on, a colour of the tint; then a colour of `ink` that
 *  the other grounds do not take. */
function adviceFor(theme: ResolvedTheme, ink: string, all: Measured[], failing: Measured[]): string {
    const read: Read = key => valueOf(theme, key)
    const light = read('color-scheme') === 'light'
    const keep = new Set(all.filter(passes).map(idOf))
    const wanted = new Set(failing.map(idOf))
    const worst = failing[0]!
    const search = (token: string, goal: (m: Measured) => boolean) => {
        const from = colorOf(`var(--${token})`, read, light)
        // the pairs that fail now go first: most colours are refused by one of them
        const held = [...failing, ...all.filter(passes)].filter(goal)
        return from && nearest(from, hex => {
            const ratio = meter(theme, { [token]: hex })
            return held.every(m => (ratio(m) ?? m.min) >= m.min)
        })
    }
    const clean = (m: Measured) => keep.has(idOf(m)) || wanted.has(idOf(m))

    const own = search(ink, clean)
    if (own) return `nearest ${ink} that passes: '${own}'`
    const under = /^var\(--([a-z0-9-]+)\)$/.exec(worst.ground.layers.at(-1)!)?.[1]
    const oneTint = under && !PLAIN_GROUNDS.test(under) && failing.every(m => m.ground.layers.at(-1) === `var(--${under})`)
    const ground = oneTint ? search(under, clean) : undefined
    if (ground) return `no ${ink} passes on all its grounds; nearest ${under} that passes: '${ground}'`
    const some = search(ink, m => wanted.has(idOf(m))) ?? search(ink, m => idOf(m) === idOf(worst))
    return some
        ? `${ink} '${some}' passes on ${worst.ground.name} but not on every ground it is drawn on: change those grounds too`
        : `no colour of ${ink} passes there: change the ground`
}

/** Cut, never rounded up: 4.497 must not read as the 4.5 it misses. */
const shown = (ratio: number) => (Math.floor(ratio * 100) / 100).toFixed(2)

/** The drawn pairs under their minimum, as `ink|ground`. */
export const weakPairs = (theme: ResolvedTheme): string[] => measure(theme).filter(m => !passes(m)).map(idOf)

function checkContrast(theme: ResolvedTheme): ThemeFinding[] {
    const all = measure(theme)
    const byInk = new Map<string, Measured[]>()
    for (const m of all.filter(m => !passes(m))) byInk.set(m.ink, [...(byInk.get(m.ink) ?? []), m])
    return [...byInk].map(([ink, found]) => {
        const failing = [...found].sort((a, b) => a.ratio / a.min - b.ratio / b.min)
        const list = failing.slice(0, 4).map(m => `${m.ground.name} (${shown(m.ratio)}:1, needs ${m.min}:1)`)
        if (failing.length > 4) list.push(`${failing.length - 4} more`)
        return { field: ink, problem: `low contrast on ${list.join(', ')}; ${adviceFor(theme, ink, all, failing)}` }
    })
}

// ── sizes ───────────────────────────────────────────────────────────────────────────────────

/** Heights a thing is drawn at: a part of a pixel blurs the lines around it. */
const HEIGHTS = ['row-h', 'h-row', 'h-control', 'h-table-row', 'h-status', 'h-band', 'lh-h1', 'lh-h2', 'code-row']
const SPACING = [
    'sp-1', 'sp-2', 'sp-3', 'sp-4', 'sp-5', 'sp-6', 'sp-7', 'pair-gap', 'card-gap', 'card-lead', 'list-lead',
    'view-gutter', 'note-gutter', 'bar-icon-gap', 'bar-crumb-gap', 'popover-gap', 'popover-pad',
    'popover-row-pad-x', 'popover-row-pad-y', 'popover-row-gap',
]
type Face = 'ui-font-stack' | 'prose-font' | 'heading-font'
/** Which text is set in which height, and in which face. */
const HOLDS: [height: string, size: string, face: Face][] = [
    ['row-h', 'fs-ui', 'ui-font-stack'],
    ['row-h', 'fs-ui-prose', 'prose-font'],
    ['h-row', 'fs-ui', 'ui-font-stack'],
    ['h-control', 'fs-ui', 'ui-font-stack'],
    ['btn-block', 'fs-ui', 'ui-font-stack'],
    ['h-table-row', 'fs-ui', 'ui-font-stack'],
    ['h-table-row', 'fs-ui-prose', 'prose-font'],
    ['h-status', 'fs-ui', 'ui-font-stack'],
    ['h-band', 'fs-ui', 'ui-font-stack'],
    ['lh-h1', 'fs-h1', 'heading-font'],
    ['lh-h2', 'fs-h2', 'heading-font'],
]

function checkSizes(theme: ResolvedTheme): ThemeFinding[] {
    const look = THEME_LOOKS[theme.extends]
    const read: Read = key => valueOf(theme, key)
    const px = (key: string) => {
        const v = read(key)
        return v === undefined ? null : pixelsOf(v, read)
    }
    const family: Record<Face, string> = {
        'ui-font-stack': theme.tokens['ui-font-stack'] ?? look.uiFont,
        'prose-font': theme.tokens['prose-font'] ?? look.proseFont,
        'heading-font': theme.tokens['heading-font'] ?? theme.tokens['prose-font'] ?? look.headingFont ?? look.proseFont,
    }
    /** The token a value comes from: `h-status: var(--row-h)` is row-h's to fix. */
    const source = (key: string): string => {
        const ref = /^var\(\s*--([a-z0-9-]+)\s*\)$/.exec(read(key) ?? '')
        return ref ? source(ref[1]!) : key
    }
    const found = new Map<string, string>()
    // the first fault of a token is the one named
    const add = (field: string, problem: string) => {
        if (!found.has(field)) found.set(field, problem)
    }
    // a token too short for several things names the largest of what they need, so one fix settles all
    const short = new Map<string, { value: number; why: string }>()
    const atLeast = (field: string, value: number, why: string) => {
        if (value > (short.get(field)?.value ?? 0)) short.set(field, { value, why })
    }
    /** `key` in px once its fault is fixed. */
    const fixed = (key: string) => {
        const v = px(key)
        return v === null ? null : Math.max(v, short.get(source(key))?.value ?? 0)
    }

    for (const key of SPACING) {
        const v = px(key)
        if (v !== null && v < 0) add(source(key), `spacing below 0 (${v}px): use 0px`)
    }
    for (const [height, size, face] of HOLDS) {
        const h = px(height)
        const fs = px(size)
        if (h === null || fs === null) continue
        const need = Math.ceil(fs * inkHeight(family[face]))
        if (h >= need) continue
        const why = `too short for the letters of ${size} (${shown(fs)}px ${family[face]} needs ${need}px)`
        // the painted block of a button is the control less its inset, or a row where that is less
        if (height === 'btn-block' && theme.tokens['btn-block'] === undefined) {
            const inset = px('sp-1') ?? 0
            if ((px('h-control') ?? 0) - 2 * inset < need) atLeast(source('h-control'), need + 2 * inset, why)
            else atLeast(source('row-h'), Math.ceil(need - inset), why)
        } else atLeast(source(height), need, why)
    }

    const fs = px('fs-ui')
    // half a pixel: a line height written to four places lands a hair over its row
    const lineBox = (key: string, height: string) => {
        const lh = px(key)
        const h = px(height)
        if (fs === null || lh === null || h === null || fs * lh <= h + 0.5) return
        atLeast(source(height), Math.ceil(fs * lh - 0.5), `the line of ${key} ${lh} at fs-ui ${shown(fs)}px is ${shown(fs * lh)}px tall, over the ${h}px of ${height}`)
    }
    lineBox('lh-tight', 'row-h')
    // where a theme sets the chrome line itself, that line is its row; else it is the line of a field
    const chromeIsRow = theme.tokens['lh-ui'] !== undefined || look.sizes?.['lh-ui'] !== undefined
    lineBox('lh-ui', chromeIsRow ? 'row-h' : 'h-control')

    for (const [height, under, what] of [
        ['h-table-row', 'row-h', 'a row'],
        ['h-band', 'h-control', 'the controls a bar holds'],
    ] as const) {
        const h = px(height)
        const least = fixed(under)
        if (h !== null && least !== null && h < least)
            atLeast(source(height), least, `shorter than ${what} (${under}, ${least}px)`)
    }

    for (const key of HEIGHTS) {
        const v = px(key)
        // unset, a code line is a multiple of the row and may fall between pixels
        if (v === null || (key === 'code-row' && theme.tokens[key] === undefined)) continue
        if (source(key) !== key || Math.abs(v - Math.round(v)) <= 0.01) continue
        const least = short.get(key)
        const value = Math.max(Math.round(v), Math.ceil(least?.value ?? 0))
        short.delete(key)
        add(key, `${Math.round(v * 100) / 100}px is not a whole number of pixels${least ? `, and ${least.why}` : ''}: use ${value}px`)
    }
    for (const [field, { value, why }] of short) add(field, `${why}: use ${Math.ceil(value)}px`)

    const prose = px('prose-line-height')
    const ink = inkHeight(family['prose-font'])
    if (prose !== null && prose < ink)
        add('prose-line-height', `lines of ${family['prose-font']} overlap at ${prose}: use ${Math.ceil(ink * 20) / 20} or more`)
    const codeRow = px('code-row')
    const code = ['editor-font-size', 'prose-scale', 'code-scale', 'mono-scale'].reduce<number>((n, k) => n * (px(k) ?? 1), 1)
    const need = Math.ceil(code * inkHeight(family['ui-font-stack']))
    if (codeRow !== null && codeRow < need) add(source('code-row'), `too short for code at ${shown(code)}px: use ${need}px`)

    return [...found].map(([field, problem]) => ({ field, problem }))
}

/** The theme's own tokens that lead back to themselves: none of them paints anything. */
function checkLoops(theme: ResolvedTheme): ThemeFinding[] {
    const refs = (key: string) => [...(valueOf(theme, key) ?? '').matchAll(/var\(\s*--([a-z0-9-]+)\s*\)/g)].map(m => m[1]!)
    return Object.keys(theme.tokens).flatMap(key => {
        const seen = new Set<string>()
        const reach = (from: string): boolean =>
            refs(from).some(to => to === key || (!seen.has(to) && (seen.add(to), reach(to))))
        return reach(key) ? [{ field: key, problem: `its value leads back to ${key} itself, so it paints nothing: give it a plain value` }] : []
    })
}

/** Every fault of a resolved theme, contrast first. */
export const checkTheme = (theme: ResolvedTheme): ThemeFinding[] => [
    ...checkContrast(theme),
    ...checkLoops(theme),
    ...checkSizes(theme),
]
