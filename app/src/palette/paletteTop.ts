// app/src/palette/paletteTop.ts
// Where `ui.paletteTopOffset` puts the top of the command palette. Pure: the palette takes it as CSS
// (settingsCssVars.ts), quick ask's `center` place as pixels (quickAsk/QuickAsk.tsx).

/** The furthest down it goes, in vh: the palette is up to 60vh tall. */
const MAX_VH = 40

/** The setting as a number and a unit; null for `auto` and for anything that is not a plain length, so
 *  a typo never throws the palette to the top edge. `%` is of the window's height. */
function parse(value: string): { n: number; unit: 'px' | 'vh' } | null {
    const m = /^(\d+(?:\.\d+)?)(px|vh|%)$/.exec(value.trim())
    return m ? { n: Number(m[1]), unit: m[2] === 'px' ? 'px' : 'vh' } : null
}

/** The palette's `margin-top`: `auto` centres it. */
export function paletteTop(value: string): string {
    const at = parse(value)
    return at ? `min(${at.n}${at.unit}, ${MAX_VH}vh)` : 'auto'
}

/** The same place in px, in a window `height` px tall; null when the palette is centred. */
export function paletteTopPx(value: string, height: number): number | null {
    const at = parse(value)
    if (!at) return null
    const px = at.unit === 'px' ? at.n : (at.n * height) / 100
    return Math.round(Math.min(px, (MAX_VH * height) / 100))
}
