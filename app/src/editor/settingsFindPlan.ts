// app/src/editor/settingsFindPlan.ts
// Where a search's settings show in the `.settings` text: the lines that hold one, the lines to draw for
// those the file does not hold, and the rest, which fades. Pure; settingsFind.tsx draws it.
import { TEXT_SIZE_ID, type Setting } from '../../../core/src/schema/settingsIndex'
import { lineWithComment, locateSetting, settingLineIds } from '../../../core/src/schema/settingsText'

/** Settings the file has no line for, drawn as one block of lines. */
export type UnsetLines = {
    /** Beside this line (0-based): above it, or below it. -1 below = the top of an empty file. */
    line: number
    above: boolean
    /** Section headers the file lacks, written above the settings. */
    heads: string[]
    indent: number
    items: Setting[]
}
export type FoundLine = {
    line: number
    setting: Setting
    /** The value's range in the text. */
    from: number
    to: number
}
export type FindPlan = {
    found: FoundLine[]
    unset: UnsetLines[]
    /** Lines (0-based) that are no part of a match. */
    rest: number[]
    /** Every match in the order it shows, top to bottom. */
    order: Setting[]
}

/** `hits` section by section, best section first, a section's own settings before those of the sections in
 *  it; the size that moves the others heads its own. */
function bySection(hits: readonly Setting[]): Setting[][] {
    const out = new Map<string, Setting[]>()
    for (const s of hits) {
        const section = s.path.slice(0, -1).join('.')
        const items = out.get(section) ?? []
        if (s.id === TEXT_SIZE_ID) items.unshift(s)
        else items.push(s)
        out.set(section, items)
    }
    const tops: string[] = []
    const depth = (id: string) => id.split('.').length
    for (const id of out.keys()) if (!tops.includes(topOf(id))) tops.push(topOf(id))
    return tops.flatMap(top =>
        [...out.keys()]
            .filter(id => topOf(id) === top)
            .sort((a, b) => depth(a) - depth(b))
            .map(id => out.get(id)!),
    )
}

const topOf = (section: string) => section.split('.')[0]!

export function planFind(text: string, hits: readonly Setting[]): FindPlan {
    const lines = text.split('\n')
    const found: FoundLine[] = []
    const unset: UnsetLines[] = []
    // where each one shows: its line, then above (0), on (1) or below (2) it
    const places: { at: number; s: Setting[] }[] = []
    for (const items of bySection(hits)) {
        let run: Setting[] = []
        const flush = (line: number, above: boolean, heads: string[], indent: number) => {
            if (!run.length) return
            unset.push({ line, above, heads, indent, items: run })
            places.push({ at: line * 3 + (above ? 0 : 2), s: run })
            run = []
        }
        for (const s of items) {
            const spot = locateSetting(text, s.path)
            if (!spot?.found) {
                run.push(s)
                continue
            }
            const indent = lines[spot.line]!.match(/^ */)![0].length
            flush(lineWithComment(text, spot.line), true, [], indent)
            found.push({ line: spot.line, setting: s, from: spot.valueFrom, to: spot.valueTo })
            places.push({ at: spot.line * 3 + 1, s: [s] })
        }
        const first = run[0]
        if (!first) continue
        const spot = locateSetting(text, first.path)
        if (spot && !spot.found) flush(spot.after, false, spot.missing.slice(0, -1), spot.indent)
        // its section is written on one line (`appearance: { … }`): below that line
        else flush(sectionLine(text, first.path), false, [], (first.path.length - 1) * 2)
    }

    // two blocks in one place that share a header the file lacks show it once
    const shown = new Map<number, string[]>()
    for (const block of unset) {
        if (block.above) continue
        const { heads } = block
        const last = shown.get(block.line) ?? []
        shown.set(block.line, heads)
        let same = 0
        while (same < heads.length && heads[same] === last[same]) same++
        block.heads = heads.slice(same)
        block.indent += same * 2
    }

    const kept = new Set(hits.flatMap(s => s.path.map((_, i) => s.path.slice(0, i + 1).join('.'))))
    const own = new Set(hits.map(s => s.id))
    const rest: number[] = []
    let owner = ''
    settingLineIds(text).forEach((id, i) => {
        // a line that names nothing (a list's own) belongs to the setting above it
        if (id !== null) owner = id
        if (id !== null ? !kept.has(id) : !own.has(owner)) rest.push(i)
    })
    places.sort((a, b) => a.at - b.at)
    return { found, unset, rest, order: places.flatMap(p => p.s) }
}

function sectionLine(text: string, path: readonly string[]): number {
    for (let d = path.length - 1; d > 0; d--) {
        const spot = locateSetting(text, path.slice(0, d))
        if (spot?.found) return spot.line
    }
    return text.split('\n').length - 1
}
