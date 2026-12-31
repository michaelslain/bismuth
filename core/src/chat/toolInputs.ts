// core/src/chat/toolInputs.ts
// What an agent says of a tool call only once the call is done, beside the frame that ends it: some agents start a call with no
// input at all. For the check of what the call wrote (chatProcessWrites.ts); no window gets it.
import type { ChatFrame } from '../chat'

const inputs = new WeakMap<ChatFrame, unknown>()

/** `frame`, of which {@link lateInput} knows `input`. */
export function withInput(frame: ChatFrame, input: unknown): ChatFrame {
    if (input !== undefined) inputs.set(frame, input)
    return frame
}

export const lateInput = (frame: ChatFrame): unknown => inputs.get(frame)
