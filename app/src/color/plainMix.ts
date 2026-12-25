// app/src/color/plainMix.ts
// `color-mix()` worked out to a plain color, for a value JS reads or a file keeps. Pure.
import { parseHex, type Rgb } from './parseHex'

const MIX = /^color-mix\(in srgb,\s*(#[0-9a-f]+)\s+([\d.]+)%,\s*(#[0-9a-f]+|transparent)\)$/i

const hexOf = (rgb: Rgb): string => `#${rgb.map(v => v.toString(16).padStart(2, '0')).join('')}`

/** What `color-mix(in srgb, #a p%, #b)` paints: a hex, or an `rgba()` when `#b` is `transparent`. Null for
 *  anything else. */
export function plainMix(css: string): string | null {
    const m = MIX.exec(css.trim())
    const a = m && parseHex(m[1]!)
    if (!m || !a) return null
    const share = Number(m[2]) / 100
    if (m[3]!.toLowerCase() === 'transparent') return `rgba(${a.join(',')},${Number(share.toFixed(4))})`
    const b = parseHex(m[3]!)
    return b && hexOf([0, 1, 2].map(i => Math.round(a[i]! * share + b[i]! * (1 - share))) as unknown as Rgb)
}
