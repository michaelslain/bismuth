// What a `history` frame carries to the app: the whole conversation, with each tool result cut to the
// length a tool row shows. A long session's tool output is most of its size (tens of megabytes), and
// the app draws only the start of each. `GET /chat/session-messages` (`bismuth chat read`) keeps the
// full text. Imported by the app too, so it stays free of Bun and node imports.
import type { ChatFrame } from './frames'

/** Characters of a tool result a chat's tool row shows. */
export const TOOL_RESULT_SHOWN = 4000

/** `frames` with every longer tool result cut one character past what is shown, so the row still
 *  ends it with an ellipsis. Never changes the frames it is given, which a live session's log holds. */
export function framesForApp(frames: readonly ChatFrame[]): ChatFrame[] {
    return frames.map(f =>
        f.type === 'tool-result' && f.content.length > TOOL_RESULT_SHOWN + 1
            ? { ...f, content: f.content.slice(0, TOOL_RESULT_SHOWN + 1) }
            : f,
    )
}
