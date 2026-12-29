// app/src/chat/outsideWays.ts
// The places a command asks to write to, by the way it gets there, so that a card says each way once.
import type { OutsidePlace } from '../../../core/src/chat/frames'

/** `places` in groups that share a link and a folder. A link to one file is a way of its own. */
export function outsideWays(places: OutsidePlace[]): OutsidePlace[][] {
    const ways = new Map<string, OutsidePlace[]>()
    for (const p of places) {
        const way = JSON.stringify([p.link, p.folder, p.folder === undefined ? p.landing : ''])
        ways.set(way, [...(ways.get(way) ?? []), p])
    }
    return [...ways.values()]
}
