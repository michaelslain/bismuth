import { describe, expect, test } from 'bun:test'
import type { ChatFrame } from '../../../core/src/chat/frames'
import {
    applyChatFrame,
    buildTranscript,
    type TurnItem,
} from './chatTranscriptLogic'
import {
    lostMessages,
    PRIVATE_SESSION_GONE_LINE,
    reconnectResumeId,
    resumableSessionId,
    sessionGoneAction,
    transcriptAfterHistory,
} from './chatReconnect'

const frames = [
    { type: 'user-message', text: 'hi' },
    { type: 'assistant-text', text: 'a' },
    { type: 'assistant-text', text: 'b' },
    { type: 'assistant-text', text: 'c' },
    { type: 'tool-use', id: 't1', name: 'Read', input: { file_path: 'x' } },
    { type: 'tool-result', id: 't1', content: 'ok', isError: false },
    { type: 'assistant-text', text: 'done' },
] as unknown as ChatFrame[]

describe('history frame', () => {
    test('builds the same transcript as streaming the frames live', () => {
        const live: TurnItem[] = []
        for (const f of frames) applyChatFrame(live, f)
        const replay = buildTranscript(frames)
        expect(replay.length).toBeGreaterThan(0)
        expect(JSON.parse(JSON.stringify(replay))).toEqual(
            JSON.parse(JSON.stringify(live)),
        )
    })
    test('the coalesced log replays as the live deltas did', () => {
        const live: TurnItem[] = []
        for (const f of frames) applyChatFrame(live, f)
        const coalesced = [
            frames[0],
            { type: 'assistant-text', text: 'abc' },
            ...frames.slice(4),
        ] as ChatFrame[]
        expect(JSON.parse(JSON.stringify(buildTranscript(coalesced)))).toEqual(
            JSON.parse(JSON.stringify(live)),
        )
    })
    test('the tool result settles its chip', () => {
        const tool = buildTranscript(frames)
            .flatMap(i => (i.role === 'assistant' ? i.parts : []))
            .find(p => p.kind === 'tool')
        expect(tool).toMatchObject({ kind: 'tool', id: 't1', pending: false })
    })
})

describe('session-gone', () => {
    test('remembered public conversation resumes', () => {
        expect(
            sessionGoneAction({ lastSessionId: 's1', isPrivate: false }),
        ).toEqual({ kind: 'resume', sessionId: 's1' })
    })
    test('no conversation opens', () => {
        expect(
            sessionGoneAction({ lastSessionId: null, isPrivate: false }),
        ).toEqual({ kind: 'open' })
    })
    test('private says it was erased', () => {
        expect(
            sessionGoneAction({ lastSessionId: 's1', isPrivate: true }),
        ).toEqual({ kind: 'error', message: PRIVATE_SESSION_GONE_LINE })
        expect(PRIVATE_SESSION_GONE_LINE).toBe(
            'This private chat ended while the app was disconnected, and was erased.',
        )
    })
})

describe('session id before any turn', () => {
    test('an un-turned session id reaches open, not resume', () => {
        expect(
            sessionGoneAction({
                lastSessionId: resumableSessionId('s1', false),
                isPrivate: false,
            }),
        ).toEqual({ kind: 'open' })
    })
    test('a turned session id still resumes', () => {
        expect(
            sessionGoneAction({
                lastSessionId: resumableSessionId('s1', true),
                isPrivate: false,
            }),
        ).toEqual({ kind: 'resume', sessionId: 's1' })
    })
})

describe('transcriptAfterHistory', () => {
    const held = buildTranscript(frames)
    test('empty history keeps a held transcript', () => {
        expect(transcriptAfterHistory(held, [])).toEqual(held)
    })
    test('empty history on an empty transcript stays empty', () => {
        expect(transcriptAfterHistory([], [])).toEqual([])
    })
    test('non-empty history replaces', () => {
        const other = [frames[0]]
        expect(transcriptAfterHistory(held, other)).toEqual(
            buildTranscript(other),
        )
    })
})

describe('reconnectResumeId', () => {
    test('a remembered public conversation resumes', () => {
        expect(
            reconnectResumeId({
                hasTurn: true,
                lastSessionId: 's1',
                isPrivate: false,
            }),
        ).toBe('s1')
    })
    test('private, no turn or no id resumes nothing', () => {
        expect(
            reconnectResumeId({
                hasTurn: true,
                lastSessionId: 's1',
                isPrivate: true,
            }),
        ).toBeNull()
        expect(
            reconnectResumeId({
                hasTurn: false,
                lastSessionId: 's1',
                isPrivate: false,
            }),
        ).toBeNull()
        expect(
            reconnectResumeId({
                hasTurn: true,
                lastSessionId: null,
                isPrivate: false,
            }),
        ).toBeNull()
    })
    test('a resumed conversation id is what session-gone resumes', () => {
        const id = reconnectResumeId({
            hasTurn: true,
            lastSessionId: 'resumed-1',
            isPrivate: false,
        })
        expect(
            sessionGoneAction({ lastSessionId: id, isPrivate: false }),
        ).toEqual({ kind: 'resume', sessionId: 'resumed-1' })
    })
})

describe('lostMessages', () => {
    const said = (text: string, id?: string): ChatFrame => ({ type: 'user-message', text, id })
    const sent = [{ id: 'm2', text: 'go on' }]
    // `go on` was answered once, then sent again just before the socket dropped.
    const before = buildTranscript([said('go on'), said('go on')])

    test('a repeat the history holds by its id is not sent again, though a compaction dropped the first', () => {
        expect(lostMessages(sent, before, [said('go on', 'm2')])).toEqual([])
    })
    test('a repeat the history lacks is lost, though it says the same as one that is there', () => {
        expect(lostMessages(sent, before, [said('go on', 'm1')])).toEqual(sent)
        expect(lostMessages(sent, before, [said('go on')])).toEqual(sent)
    })
    test('a held message never stands in for another with the same words', () => {
        const two = [...sent, { id: 'm3', text: 'go on' }]
        const all = buildTranscript([said('go on'), said('go on')])
        expect(lostMessages(two, all, [said('go on', 'm2')]).map(m => m.id)).toEqual(['m3'])
        expect(lostMessages(two, all, [said('go on', 'm2'), said('go on')])).toEqual([])
    })
})
