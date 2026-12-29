// core/src/theme/seeThrough.ts
// Transparent mode's colours: the veil the page's colour becomes over the blurred desktop, the grounds
// that go clear over it, and the inks, each lifted until it reads over the worst desktop there can be.
// Pure and bundle-safe; app/src/app/useTransparentWindow.ts decides when a window wears them.
import { tokenDef } from './designTokens'
import { colorOf, hexOf, MARK_MIN, parseRgba, ratioOf, TEXT_MIN, type Read, type Rgba } from './themeChecks'

/** What is read as words on the page. The graph's hues go with them, so a cluster keeps the colour of its name. */
const WORDS = [
    'fg', 'text-muted', 'faint', 'accent', 'accent-purple', 'danger', 'warning', 'success', 'teal', 'blue', 'violet',
    'green', 'gold', 'rose', 'graph-0', 'graph-1', 'graph-2', 'graph-3', 'graph-4', 'node-self',
]
const MARKS = ['table-edge']
/** Lines that only have to stay as plain as the theme drew them. */
const LINES = ['border', 'border-soft']

/** How solid a menu or a dialog stays: words lie under it, so it is far less clear than the page. */
const MENU_SOLID = 80
/** Far enough that the words under a menu are no longer letters, px. */
const MENU_BLUR = 20
/** How far words that are faded on purpose fade at most. */
const DIM = 0.8
/** A code block keeps enough of its fill to be told from the page. */
const CODE_SOLID = 50
/** The fill of a chosen row, in percent of the ink: a tint of the ink, so it shows over any desktop. */
const FILL = 8

type Vars = Record<string, string>

const reader = (vars: Vars): Read => key => vars[`--${key}`] ?? tokenDef(key)?.default

const BLACK: Rgba = [0, 0, 0, 1]
const WHITE: Rgba = [255, 255, 255, 1]

/** Whether dark ink reads better on this page. Asked of the page itself, since a dark theme's page may be
 *  overridden with a light one. */
const isLightPage = (page: Rgba) => ratioOf(BLACK, page) > ratioOf(WHITE, page)

/** The desktop that is hardest to read over: a white one behind a dark page, a black one behind a light page. */
const worstDesktop = (light: boolean) => (light ? 0 : 255)

/** `ground` with `strength` percent of the worst desktop showing through it, as a hex colour. */
export function worstGround(ground: string, strength: number, light: boolean): string {
    const g = parseRgba(ground)
    if (!g) return ground
    const end = worstDesktop(light)
    return hexOf(g.map((c, i) => (i === 3 ? 1 : c + (end - c) * (strength / 100))) as Rgba)
}

/** `ink` moved toward the end that reads best on the page, only as far as it takes to read at `min` on `under`; the ink
 *  itself when it already does, and the far end when nothing does. */
function lifted(ink: Rgba, under: Rgba, min: number, light: boolean): string | null {
    const end = worstDesktop(light)
    for (let step = 0; step <= 100; step++) {
        const c = ink.map((v, i) => (i === 3 ? 1 : v + (end - v) * (step / 100))) as Rgba
        const painted = c.map(Math.round) as Rgba
        if (step === 100 || ratioOf(painted, under) >= min) return step === 0 ? null : hexOf(painted)
    }
    return null
}

/** The custom properties a see-through window lays over the theme's own (`vars`, as settingsCssVars
 *  projects them), with `strength` percent of the desktop let through. `blurs`: the engine can blur what
 *  lies under a box; without that, what covers words stays solid. */
export function seeThroughVars(vars: Vars, strength: number, blurs = true): Vars {
    const read = reader(vars)
    const scheme = read('color-scheme') === 'light'
    const page = colorOf('var(--bg)', read, scheme)
    if (!page) return {}
    const light = isLightPage(page)
    const worst = worstGround(hexOf(page), strength, light)
    // the words of a chosen row lie on the row's tint as well
    const fg = colorOf('var(--fg)', read, scheme)
    const under = parseRgba(worst)!.map((c, i) => (i === 3 || !fg ? c : c + (fg[i]! - c) * (FILL / 100))) as Rgba
    const out: Vars = {
        '--window-veil': `color-mix(in srgb, ${hexOf(page)} ${100 - strength}%, transparent)`,
        '--clear-ground': 'none',
        '--clear-fill': `color-mix(in srgb, var(--fg) ${FILL}%, transparent)`,
        '--clear-dim': `${DIM}`,
    }
    if (blurs) {
        // a header or button the page scrolls under wears --clear-blur alone, so no patch of colour shows
        out['--clear-stick'] = 'transparent'
        out['--clear-menu'] = `color-mix(in srgb, var(--menu-bg) ${MENU_SOLID}%, transparent)`
        out['--clear-blur'] = `blur(${MENU_BLUR}px)`
    }
    // from the fill the theme or the person gave it; one that is see-through already stays as it is
    const code = colorOf('var(--code-bg)', read, scheme)
    if (code && code[3] === 1) out['--code-bg'] = `color-mix(in srgb, ${hexOf(code)} ${CODE_SOLID}%, transparent)`
    // A terminal keeps its panel when its letters were made for another ground than the page: a light
    // theme's is a dark panel, whose pale letters would lie on the light veil.
    const letters = colorOf('var(--term-fg)', read, scheme)
    if (!light && letters && ratioOf(letters, page) >= TEXT_MIN) {
        out['--clear-term'] = 'none'
        out['--clear-term-worst'] = worst
    }
    const lift = (keys: string[], min: number) => {
        for (const key of keys) {
            const ink = colorOf(`var(--${key})`, read, scheme)
            const hex = ink && ink[3] === 1 ? lifted(ink, under, min, light) : null
            if (hex) out[`--${key}`] = hex
        }
    }
    lift(WORDS, TEXT_MIN)
    lift(MARKS, MARK_MIN)
    for (const key of LINES) {
        const line = colorOf(`var(--${key})`, read, scheme)
        if (line) lift([key], ratioOf(line, page))
    }
    return out
}
