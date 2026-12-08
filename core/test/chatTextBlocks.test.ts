import { describe, expect, test } from 'bun:test'
import {
    streamEventFrame,
    translateSdkMessage,
    unstreamedAssistantFrames,
} from '../src/chat/translate'
import type { ChatFrame } from '../src/chat/frames'

// Every assistant text block is marked where it starts, so the transcript never joins two blocks
// into one markdown string: a block ending in a code fence would swallow the text after it.

const blockStart = (type: string) => ({
    type: 'content_block_start',
    content_block: { type },
})
const textDelta = (text: string) => ({
    type: 'content_block_delta',
    delta: { type: 'text_delta', text },
})

describe('streamEventFrame', () => {
    test('the first delta of a text block carries start, the rest do not', () => {
        const block = { starting: false }
        const frames = [
            blockStart('text'),
            textDelta('see\n```\na/b.md\n'),
            textDelta('```'),
            blockStart('thinking'),
            blockStart('text'),
            textDelta('The set is done.'),
        ]
            .map(ev => streamEventFrame(ev, block))
            .filter((f): f is ChatFrame => f !== null)
        expect(frames).toEqual([
            { type: 'assistant-text', text: 'see\n```\na/b.md\n', start: true },
            { type: 'assistant-text', text: '```' },
            { type: 'assistant-text', text: 'The set is done.', start: true },
        ])
    })

    test('thinking deltas pass through and leave a pending text start alone', () => {
        const block = { starting: false }
        streamEventFrame(blockStart('text'), block)
        expect(
            streamEventFrame(
                {
                    type: 'content_block_delta',
                    delta: { type: 'thinking_delta', thinking: 'hm' },
                },
                block,
            ),
        ).toEqual({ type: 'thinking', text: 'hm' })
        expect(block.starting).toBe(true)
    })

    test('events with nothing to show give no frame', () => {
        const block = { starting: false }
        expect(streamEventFrame({ type: 'message_start' }, block)).toBeNull()
        expect(streamEventFrame(textDelta(''), block)).toBeNull()
        expect(streamEventFrame(null, block)).toBeNull()
    })
})

describe('replayed text blocks', () => {
    test('each history text block starts its own part, even across an empty thinking block', () => {
        const msgs = [
            {
                type: 'assistant',
                message: {
                    content: [{ type: 'text', text: 'path:\n```\na/b.md\n```' }],
                },
            },
            {
                type: 'assistant',
                message: { content: [{ type: 'thinking', thinking: '' }] },
            },
            {
                type: 'assistant',
                message: {
                    content: [{ type: 'text', text: 'The set is done.' }],
                },
            },
        ]
        const frames = msgs.flatMap(m =>
            translateSdkMessage(m as never, { live: false }),
        )
        expect(frames).toEqual([
            {
                type: 'assistant-text',
                text: 'path:\n```\na/b.md\n```',
                start: true,
            },
            { type: 'assistant-text', text: 'The set is done.', start: true },
        ])
    })

    test('an unstreamed text block starts its own part', () => {
        expect(
            unstreamedAssistantFrames(
                { message: { content: [{ type: 'text', text: 'out' }] } },
                0,
                0,
            ),
        ).toEqual([{ type: 'assistant-text', text: 'out', start: true }])
    })
})
