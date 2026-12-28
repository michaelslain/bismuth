// app/src/mods/frameTheme.ts: what the host sends a mod view's frame so it paints in the app's own
// colours and font. No JSX.
import { DESIGN_TOKENS } from '../../../core/src/theme/designTokens'
import type { ModFontFace } from '../../../core/src/mods/types'

/** The computed value of every design token (key without `--` → value), plus `--ui-font-stack`.
 *  Keys keep their `--` so the frame can set them as custom properties as they are. */
export function themeVars(root: Element): Record<string, string> {
    const cs = getComputedStyle(root)
    const out: Record<string, string> = {}
    for (const d of DESIGN_TOKENS) out[`--${d.key}`] = cs.getPropertyValue(`--${d.key}`).trim()
    out['--ui-font-stack'] = cs.getPropertyValue('--ui-font-stack').trim()
    return out
}

/** `url(...)` targets in an @font-face `src`, in order, resolved against the stylesheet. */
function srcUrl(src: string, base: string | null): string | null {
    const m = /url\(\s*(['"]?)(.*?)\1\s*\)/.exec(src)
    if (!m) return null
    try {
        return new URL(m[2]!, base ?? location.href).href
    } catch {
        return null
    }
}

const cached = new Map<string, Promise<ModFontFace[]>>()

/** The stylesheet's name of each FontFace descriptor a face may carry. Without its range, a face that
 *  lends another family one sign would draw every letter. */
const DESCRIPTORS = {
    weight: 'font-weight',
    style: 'font-style',
    unicodeRange: 'unicode-range',
    sizeAdjust: 'size-adjust',
    ascentOverride: 'ascent-override',
    descentOverride: 'descent-override',
    lineGapOverride: 'line-gap-override',
} as const

export function faceDescriptors(style: Pick<CSSStyleDeclaration, 'getPropertyValue'>): Record<string, string> {
    return Object.fromEntries(
        Object.entries(DESCRIPTORS).flatMap(([name, property]) => {
            const value = style.getPropertyValue(property).trim()
            return value ? [[name, value]] : []
        }),
    )
}

/** The app's UI font stack as it is now. */
export const uiFontStack = (): string =>
    getComputedStyle(document.documentElement).getPropertyValue('--ui-font-stack').trim()

/** The app's own UI font files, as bytes. A sandboxed frame has an opaque origin, so a font URL
 *  would be a CORS request the app's origin may refuse; bytes need no request. Only the faces of the
 *  families named in `stack` (`--ui-font-stack`) are read: it is the one family the frame's body
 *  uses. */
export function fontFaces(stack: string): Promise<ModFontFace[]> {
    const known = cached.get(stack)
    if (known) return known
    const faces = readFaces(stack).catch(() => {
        cached.delete(stack) // the next frame asks again
        return []
    })
    cached.set(stack, faces)
    return faces
}

async function readFaces(stack: string): Promise<ModFontFace[]> {
    const families = stack
        .split(',')
        .map(f => f.replace(/["']/g, '').trim())
        .filter(Boolean)
    const wanted: { family: string; descriptors: Record<string, string>; url: string }[] = []
    for (const sheet of Array.from(document.styleSheets)) {
        let rules: CSSRuleList
        try {
            rules = sheet.cssRules
        } catch {
            continue
        }
        for (const rule of Array.from(rules)) {
            if (!(rule instanceof CSSFontFaceRule)) continue
            const s = rule.style
            const family = s.getPropertyValue('font-family').replace(/["']/g, '').trim()
            if (!families.includes(family)) continue
            const url = srcUrl(s.getPropertyValue('src'), sheet.href)
            if (!url) continue
            wanted.push({
                family,
                descriptors: faceDescriptors(s),
                url,
            })
        }
    }
    const faces = await Promise.all(
        wanted.map(async w => {
            const res = await fetch(w.url)
            if (!res.ok) return null
            return { family: w.family, descriptors: w.descriptors, data: await res.arrayBuffer() }
        }),
    )
    return faces.filter((f): f is ModFontFace => f !== null)
}
