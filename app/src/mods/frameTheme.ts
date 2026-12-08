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

let cached: Promise<ModFontFace[]> | null = null

/** The app's own UI font files, as bytes. A sandboxed frame has an opaque origin, so a font URL
 *  would be a CORS request the app's origin may refuse; bytes need no request. Only the faces of the
 *  families named in `--ui-font-stack` are read: it is the one family the frame's body uses. */
export function fontFaces(): Promise<ModFontFace[]> {
    cached ??= readFaces().catch(() => [])
    return cached
}

async function readFaces(): Promise<ModFontFace[]> {
    const stack = getComputedStyle(document.documentElement).getPropertyValue('--ui-font-stack')
    const families = stack
        .split(',')
        .map(f => f.replace(/["']/g, '').trim())
        .filter(Boolean)
    const wanted: { family: string; weight: string; style: string; url: string }[] = []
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
                weight: s.getPropertyValue('font-weight').trim() || '400',
                style: s.getPropertyValue('font-style').trim() || 'normal',
                url,
            })
        }
    }
    const faces = await Promise.all(
        wanted.map(async w => {
            const res = await fetch(w.url)
            if (!res.ok) return null
            return { family: w.family, weight: w.weight, style: w.style, data: await res.arrayBuffer() }
        }),
    )
    return faces.filter((f): f is ModFontFace => f !== null)
}
