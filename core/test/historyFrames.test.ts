import { expect, test } from 'bun:test'
import { framesForApp, TOOL_RESULT_SHOWN } from '../src/chat/historyFrames'
import type { ChatFrame } from '../src/chat'

const result = (content: string): ChatFrame => ({
    type: 'tool-result',
    id: 't',
    content,
    isError: false,
})

test('a tool result longer than a row shows is cut just past what is shown', () => {
    const long = result('x'.repeat(100_000))
    const [cut] = framesForApp([long]) as { content: string }[]
    expect(cut!.content.length).toBe(TOOL_RESULT_SHOWN + 1)
    // the frame a live session's log holds is left whole
    expect((long as { content: string }).content.length).toBe(100_000)
})

test('everything else goes through as it is', () => {
    const said = 'y'.repeat(100_000)
    const frames: ChatFrame[] = [
        { type: 'user-message', text: said },
        { type: 'assistant-text', text: said },
        result('x'.repeat(TOOL_RESULT_SHOWN)),
        result('x'.repeat(TOOL_RESULT_SHOWN + 1)),
    ]
    expect(framesForApp(frames)).toEqual(frames)
})
