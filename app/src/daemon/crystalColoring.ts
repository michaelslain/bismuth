// The two colourings of the bismuth crystal, one for a daemon at rest and one for a daemon at work.
// The crystals inside the app and the drawn logo marks (app/scripts/logoMarks.ts) read them here.

/** The logo marks that are the crystal: `crystal-lit` is violet outside, `crystal` gold outside. */
export type CrystalMark = 'crystal-lit' | 'crystal'

/** Each is a category token of the same name. */
export type CrystalHue = 'violet' | 'blue' | 'green' | 'gold'

/** One hue a square, outermost first. `small` is the drawing with one square fewer. */
export const CRYSTAL_HUES: Record<CrystalMark, { full: CrystalHue[]; small: CrystalHue[] }> = {
    'crystal-lit': { full: ['violet', 'blue', 'green', 'gold'], small: ['violet', 'blue', 'gold'] },
    crystal: { full: ['gold', 'green', 'blue', 'violet'], small: ['gold', 'blue', 'violet'] },
}

/** The crystal's hues for a daemon at rest or at work, for a drawing of `count` squares. */
export function crystalHues(working: boolean, count: number): CrystalHue[] {
    const { full, small } = CRYSTAL_HUES[working ? 'crystal' : 'crystal-lit']
    return count === full.length ? full : small
}
