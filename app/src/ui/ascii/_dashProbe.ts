// Story helper: assert a ui/DashRule paints the typed grid's dash. Shared by every story that
// checks a lone dashed line, so the check is written once.
import { expect } from 'storybook/test'
import { whenAsciiGlyphTilesInstalled } from './asciiGlyphTiles'

/** From the painted style: a DashRule's dash length and pitch match the table's `--ascii-dash` /
 *  `--ascii-pitch` within 0.5px, and it is 1px thick. */
export async function expectGridDash(el: HTMLElement | null, label: string) {
    await whenAsciiGlyphTilesInstalled()
    expect(el, `${label} renders a DashRule`).not.toBeNull()
    const root = getComputedStyle(document.documentElement)
    const dash = parseFloat(root.getPropertyValue('--ascii-dash'))
    const pitch = parseFloat(root.getPropertyValue('--ascii-pitch'))
    const cs = getComputedStyle(el!)
    expect(Math.abs(parseFloat(cs.backgroundSize) - pitch), `${label} pitch`).toBeLessThanOrEqual(0.5)
    const stop = parseFloat(/\)\s+([\d.]+)px/.exec(cs.backgroundImage)?.[1] ?? 'NaN')
    expect(Math.abs(stop - dash), `${label} dash`).toBeLessThanOrEqual(0.5)
    expect(el!.getBoundingClientRect().height, `${label} thickness`).toBeCloseTo(1, 1)
}
