// app/src/color/plainMix.ts
// `color-mix()` worked out to a plain color, for a value JS reads or a file keeps. Pure.
import { parseHex, type Rgb } from './parseHex'

const MIX = /^color-mix\(in srgb,\s*(#[0-9a-f]+)\s+([\d.]+)%,\s*(#[0-9a-f]+|transparent)(?:\s+([\d.]+)%)?\)$/i

const hexOf = (rgb: Rgb): string => `#${rgb.map(v => v.toString(16).padStart(2, '0')).join('')}`

/** What `color-mix(in srgb, #a p%, #b)` paints: a hex, or an `rgba()` when `#b` is `transparent` or
 *  the two shares together are under 100%. A mix inside the mix is worked out first. Null for anything else. */
export function plainMix(css: string): string | null {
    const inner = css.trim().replace(/(?<=.)color-mix\([^()]*\)/gi, mix => plainMix(mix) ?? mix)
    const m = MIX.exec(inner)
    const a = m && parseHex(m[1]!)
    if (!m || !a) return null
    const share = Number(m[2]) / 100
    if (m[3]!.toLowerCase() === 'transparent') return `rgba(${a.join(',')},${Number(share.toFixed(4))})`
    const b = parseHex(m[3]!)
    if (!b) return null
    const whole = m[4] === undefined ? 1 : share + Number(m[4]) / 100
    if (!whole) return null
    const rgb = [0, 1, 2].map(i => Math.round((a[i]! * share + b[i]! * (whole - share)) / whole)) as unknown as Rgb
    return whole < 1 ? `rgba(${rgb.join(',')},${Number(whole.toFixed(4))})` : hexOf(rgb)
}
