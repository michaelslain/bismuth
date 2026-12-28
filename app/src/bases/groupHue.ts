// app/src/bases/groupHue.ts
// The colour a group key gets with no explicit override: the known-status palette first, then one
// of the theme's five hues picked by a stable hash of the KEY, never its
// position — so reordering groups/columns never recolours them. Shared by KanbanView (column
// colour) and CardsView (a grouped card's cover hue) so one key reads as one category everywhere.
import { RAMP_HUES, swatchKey } from '../ui/palette'
import { statusColor } from '../ui/statusColors'

// By name, so a picked colour is saved as its hue and not as a place in the ramp.
export const GROUP_PALETTE = RAMP_HUES.map(hue => `var(--${hue})`)

// A status colour (`var(--green)`), a stored token (`teal`) and a ramp slot (`var(--graph-4)`) of one
// hue count as ONE colour.
function slotOf(color: string): number {
    const key = swatchKey(color)
    return RAMP_HUES.findIndex(hue => key === `var(--${hue})`)
}

/** The palette slots a board's NAMED columns already own: a key with a known-status colour
 *  (`doing` = gold) or a stored override takes that swatch. An auto-coloured key never claims one,
 *  so one key's colour depends only on its own hash and this set, never on the others' order. */
export function claimedSlots(
    keys: readonly string[],
    overrides: Readonly<Record<string, string>> = {},
): Set<number> {
    const claimed = new Set<number>()
    for (const key of keys) {
        const color = (Object.hasOwn(overrides, key) ? overrides[key] : undefined) ?? statusColor(key)
        const slot = color === undefined ? -1 : slotOf(color)
        if (slot >= 0) claimed.add(slot)
    }
    return claimed
}

/** `claimed` (from `claimedSlots`) makes an auto-coloured key step past the swatches a named column
 *  on the same board already owns, so two columns never paint the same dot. The step is allocation
 *  only: it picks a different slot of the same ramp, no swatch value changes. */
export function autoGroupColor(key: string, claimed?: ReadonlySet<number>): string {
    const status = statusColor(key)
    if (status) return status
    let h = 0
    for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) | 0
    const start = Math.abs(h) % GROUP_PALETTE.length
    if (claimed)
        for (let i = 0; i < GROUP_PALETTE.length; i++) {
            const slot = (start + i) % GROUP_PALETTE.length
            if (!claimed.has(slot)) return GROUP_PALETTE[slot]
        }
    return GROUP_PALETTE[start]
}
