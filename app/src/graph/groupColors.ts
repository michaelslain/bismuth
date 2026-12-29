// The colour of each group on screen, biggest first through the theme's five graph hues, as the field
// colours its notes (clusterVisual.ts). The loose notes take none.
import { buildColorSlots } from './clusterVisual'
import type { NoteGroup } from './groupNest'

const HUES = ['--graph-0', '--graph-1', '--graph-2', '--graph-3', '--graph-4']

export const LOOSE_COLOR = 'var(--text-muted)'

/** Group key to colour. Read after the theme is on the page (`createThemeKey`). */
export function groupColors(groups: NoteGroup[]): Map<string, string> {
    const css = getComputedStyle(document.documentElement)
    const idOf = (g: NoteGroup) => Number(g.key.split(':')[1])
    const own = groups.filter(g => g.hub !== null)
    const slots = buildColorSlots(
        new Map(own.map(g => [idOf(g), g.nodes.length])),
        HUES.map(v => css.getPropertyValue(v).trim()),
    )
    return new Map(groups.map(g => [g.key, (g.hub !== null && slots.get(idOf(g))) || LOOSE_COLOR]))
}
