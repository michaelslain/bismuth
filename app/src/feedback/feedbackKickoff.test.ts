import { describe, expect, test } from 'bun:test'
import type { ChatManifest } from '../../../core/src/chat'
import { RETRY_MS, armFeedbackKickoff, sendFeedbackKickoff } from './feedbackKickoff'
import { INTERVIEW_KICKOFF } from './feedbackLogic'

/** A session whose send lands later, like the real one, with its conditions set by hand. */
function fake() {
    const state = {
        connected: false,
        streaming: false,
        setupError: false,
        refused: false,
        dropped: false,
        delivered: [] as string[],
    }
    const target = {
        manifest: () => (state.connected ? ({} as ChatManifest) : null),
        streaming: () => state.streaming,
        setupError: () => (state.setupError ? ('claude' as const) : null),
        gateRefusal: () => (state.refused ? { code: 'x', message: 'x' } : null),
        sendText: async (text: string) => {
            await Promise.resolve()
            if (state.dropped) return false
            state.delivered.push(text)
            return true
        },
    } as unknown as Parameters<typeof sendFeedbackKickoff>[1]
    return { state, target }
}
const settle = () => new Promise(r => setTimeout(r, 0))

describe('sendFeedbackKickoff', () => {
    test('waits for a late manifest, then delivers exactly once however often it re-runs', async () => {
        const { state, target } = fake()
        armFeedbackKickoff('a')
        sendFeedbackKickoff('a', undefined)
        sendFeedbackKickoff('a', target)
        await settle()
        expect(state.delivered).toEqual([])
        state.connected = true
        // re-runs and a remounted page, before and after the send lands
        sendFeedbackKickoff('a', target)
        sendFeedbackKickoff('a', target)
        await settle()
        sendFeedbackKickoff('a', target)
        await settle()
        expect(state.delivered).toEqual([INTERVIEW_KICKOFF])
    })

    test('stays owed through a setup error, a refusal and a running turn', async () => {
        const { state, target } = fake()
        state.connected = true
        armFeedbackKickoff('b')
        for (const block of ['setupError', 'refused', 'streaming'] as const) {
            state[block] = true
            sendFeedbackKickoff('b', target)
            await settle()
            expect(state.delivered).toEqual([])
            state[block] = false
        }
        sendFeedbackKickoff('b', target)
        await settle()
        expect(state.delivered).toEqual([INTERVIEW_KICKOFF])
    })

    test('a send the connection dropped is owed again', async () => {
        const { state, target } = fake()
        state.connected = true
        state.dropped = true
        armFeedbackKickoff('d')
        sendFeedbackKickoff('d', target)
        await settle()
        // not at once: the calling effect re-runs as soon as it is owed
        state.dropped = false
        sendFeedbackKickoff('d', target)
        await settle()
        expect(state.delivered).toEqual([])
        await new Promise(r => setTimeout(r, RETRY_MS + 50))
        sendFeedbackKickoff('d', target)
        await settle()
        expect(state.delivered).toEqual([INTERVIEW_KICKOFF])
    })

    test('goes only to the chat it was armed for', async () => {
        const { state, target } = fake()
        state.connected = true
        armFeedbackKickoff('c')
        sendFeedbackKickoff('other', target)
        sendFeedbackKickoff(null, target)
        await settle()
        expect(state.delivered).toEqual([])
    })
})
