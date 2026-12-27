// app/src/chat/chatTranscriptWindow.ts
// Which turns of a transcript are drawn. A long conversation holds thousands of pieces (a message, a
// tool call), and drawing them all takes seconds, so ChatTranscript draws the end and adds earlier
// turns as the reader nears the top. Counted in pieces, not turns: one reply can hold hundreds.
import type { TurnItem } from './chatTranscriptLogic'

/** Pieces drawn at a time. Only a step: the transcript adds more until it overfills its pane, so a
 *  tall one just takes another. */
export const WINDOW_PIECES = 80

const piecesOf = (item: TurnItem): number =>
    item.role === 'assistant' ? item.parts.length + 1 : 1

/** The first turn to draw so that at least `pieces` pieces sit before `before`; 0 when fewer do. */
export function startBefore(
    items: readonly TurnItem[],
    before: number,
    pieces: number,
): number {
    let i = Math.min(before, items.length)
    for (let n = 0; i > 0 && n < pieces; i--) n += piecesOf(items[i - 1])
    return i
}
