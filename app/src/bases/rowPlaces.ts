// The places of the rows this window deleted and has not put back. A delete names the rows the deleted one stood
// between, which leaves out one deleted just before it: with b and then c gone from a, b, c, d, both stood between
// a and d. So rows that went from one gap are remembered beside each other, and each goes back on its own side of
// the others, whichever is undone first. No framework and no api.
import { rowKey } from '../../../core/src/bases/rowKey'
import type { RowPlace } from '../../../core/src/bases/rowOps'

/** A row on one side of a deleted one, by what it reads; `null` is the end of the list. `gone` while that row is
 *  itself deleted: another row that reads the same is not it. */
type Step = { key: string | null; gone?: Gone }
/** Both sides nearest first, down to the row that was still in the file. */
type Gone = { file: string; key: string; above: Step[]; below: Step[] }

const byPlace = new Map<RowPlace, Gone>()

/** The row on a side that was in the file when it was last looked at. */
const last = (side: Step[]) => side.at(-1)!

/** A delete landed: the row that read `was` stood at `place`. */
export function rowGone(file: string, was: Record<string, unknown>, place: RowPlace): void {
    if (!place.above?.length || !place.below?.length) return // the server did not tell its neighbours
    const steps = (side: (string | null)[]): Step[] => side.map(key => ({ key }))
    const mine: Gone = { file, key: rowKey(was), above: steps(place.above), below: steps(place.below) }
    const [top, bottom] = [last(mine.above).key, last(mine.below).key]
    const others = [...byPlace.values()].filter(g => g.file === file)
    const above = others
        .filter(g => last(g.below).key === mine.key && last(g.above).key === top)
        .sort((a, b) => a.below.length - b.below.length)
    const below = others
        .filter(g => !above.includes(g) && last(g.above).key === mine.key && last(g.below).key === bottom)
        .sort((a, b) => a.above.length - b.above.length)
    const linked = (gone: Gone[]): Step[] => gone.map(g => ({ key: g.key, gone: g }))
    mine.above.unshift(...linked(above))
    mine.below.unshift(...linked(below))
    const copy = (side: Step[]) => side.map(step => ({ ...step }))
    for (const g of above) {
        last(g.below).gone = mine
        g.below.push(...copy(mine.below))
    }
    for (const g of below) {
        last(g.above).gone = mine
        g.above.push(...copy(mine.above))
    }
    byPlace.set(place, mine)
}

/** `place` as the server takes it now: beside the rows that are not deleted. */
export function placeNow(place: RowPlace): RowPlace {
    const mine = byPlace.get(place)
    if (!mine) return place
    const there = (side: Step[]) => side.filter(step => !step.gone).map(step => step.key)
    return { ...place, above: there(mine.above), below: there(mine.below) }
}

/** The row deleted from `place` is back: for the rows still gone it is the nearest one in the file again. */
export function rowBack(place: RowPlace): void {
    const mine = byPlace.get(place)
    if (!mine) return
    byPlace.delete(place)
    for (const { above, below } of byPlace.values())
        for (const side of [above, below]) {
            const at = side.findIndex(step => step.gone === mine)
            if (at < 0) continue
            side[at].gone = undefined
            side.length = at + 1
        }
}
