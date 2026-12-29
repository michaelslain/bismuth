// The router gates the backend that will actually RUN, and a refused resume tears nothing down.
import { test, expect, describe, beforeEach, afterEach } from 'bun:test'
import { TOOL_RESULT_SHOWN } from '../../src/chat/historyFrames'
import type { ChatFrame } from '../../src/chat'
import {
    gate,
    openSession,
    sendMessage,
    resumeSession,
    abortTurn,
    closeChat,
} from '../../src/chatProviders'
import { CHAT_BACKENDS } from '../../src/chatProviders/backends'

type Verdict = Awaited<ReturnType<typeof gate.resolve>>

const realResolve = gate.resolve
const saved = {
    claude: { ...CHAT_BACKENDS.claude },
    cline: { ...CHAT_BACKENDS.cline },
}
let judged: string[] = []
let calls: string[] = []
let verdict: Verdict = { allowed: true }
let frames: ChatFrame[] = []
const sink = (f: ChatFrame) => void frames.push(f)
const settle = () => new Promise(r => setTimeout(r, 0))

beforeEach(() => {
    judged = []
    calls = []
    frames = []
    verdict = { allowed: true }
    gate.resolve = async id => {
        judged.push(id)
        return verdict
    }
    for (const id of ['claude', 'cline'] as const) {
        const b = CHAT_BACKENDS[id]
        b.hasSession = () => false
        b.openSession = () => void calls.push(`${id}.open`)
        b.sendMessage = () => void calls.push(`${id}.send`)
        b.resumeSession = () => void calls.push(`${id}.resume`)
        b.closeChat = () => void calls.push(`${id}.close`)
    }
})

afterEach(() => {
    gate.resolve = realResolve
    Object.assign(CHAT_BACKENDS.claude, saved.claude)
    Object.assign(CHAT_BACKENDS.cline, saved.cline)
})

describe('dispatch gates the backend that runs', () => {
    test('a chat live under claude opened with provider cline is judged as claude and runs on claude', async () => {
        CHAT_BACKENDS.claude.hasSession = () => true
        openSession('c1', '/v', sink, undefined, 'cline')
        await settle()
        expect(judged).toEqual(['claude'])
        expect(calls).toEqual(['claude.open'])
    })

    test('sendMessage judges the live owner too', async () => {
        CHAT_BACKENDS.claude.hasSession = () => true
        sendMessage('c1', 'hi', '/v', sink, undefined, undefined, 'cline')
        await settle()
        expect(judged).toEqual(['claude'])
        expect(calls).toEqual(['claude.send'])
    })

    test('the refusal frame names the backend that was judged, not the raw provider', async () => {
        CHAT_BACKENDS.claude.hasSession = () => true
        verdict = { allowed: false, restrictedCount: 1, message: 'no' }
        openSession('c1', '/v', sink, undefined, 'cline')
        await settle()
        expect(calls).toEqual([])
        expect(frames).toEqual([
            {
                type: 'error',
                code: 'visibility-refused',
                binary: 'claude',
                message: 'no',
            },
        ])
    })
})

describe('resume teardown waits for the gate', () => {
    test('a refused resume leaves the other backend session alone', async () => {
        CHAT_BACKENDS.claude.hasSession = () => true
        verdict = { allowed: false, restrictedCount: 1, message: 'no' }
        resumeSession('c1', 's1', '/v', sink, undefined, 'cline')
        await settle()
        expect(judged).toEqual(['cline'])
        expect(calls).toEqual([])
        expect(frames[0]).toMatchObject({ code: 'visibility-refused' })
    })

    test('an allowed resume closes the other backend then resumes the chosen one', async () => {
        CHAT_BACKENDS.claude.hasSession = () => true
        resumeSession('c1', 's1', '/v', sink, undefined, 'cline')
        await settle()
        expect(calls).toEqual(['claude.close', 'cline.resume'])
    })
})

describe('resume answers', () => {
    const wait = (ms: number) => new Promise(r => setTimeout(r, ms))

    test('a refused resume sends no history frame', async () => {
        verdict = { allowed: false, restrictedCount: 1, message: 'no' }
        resumeSession('c1', 's1', '/v', sink, undefined, 'cline')
        await wait(50)
        expect(frames.map(f => f.type)).toEqual(['error'])
    })

    test('an unreadable stored conversation answers with an empty history', async () => {
        CHAT_BACKENDS.cline.seedTranscript = undefined
        CHAT_BACKENDS.cline.sessionHistoryFrames = async () => {
            throw new Error('store unreadable')
        }
        resumeSession('c1', 's1', '/v', sink, undefined, 'cline')
        await wait(50)
        expect(calls).toEqual(['cline.resume'])
        expect(frames).toEqual([{ type: 'history', frames: [], turnActive: false }])
    })

    test('tool output reaches the app cut to what a tool row shows, stored or live', async () => {
        const log = [
            { type: 'tool-result', id: 't', content: 'x'.repeat(50_000), isError: false },
        ] as ChatFrame[]
        const sent = () => {
            const [h] = frames.splice(0).filter(f => f.type === 'history')
            return (h as { frames: { content: string }[] }).frames[0]!.content.length
        }
        CHAT_BACKENDS.cline.seedTranscript = undefined
        CHAT_BACKENDS.cline.sessionHistoryFrames = async () => log
        resumeSession('c1', 's1', '/v', sink, undefined, 'cline')
        await wait(50)
        expect(sent()).toBe(TOOL_RESULT_SHOWN + 1)
        CHAT_BACKENDS.cline.liveSessionId = () => 's1'
        CHAT_BACKENDS.cline.transcriptLog = () => ({
            frames: log,
            turnActive: false,
            prompts: [],
            header: [],
        })
        CHAT_BACKENDS.cline.rebindSink = () => true
        resumeSession('c1', 's1', '/v', sink, undefined, 'cline')
        expect(sent()).toBe(TOOL_RESULT_SHOWN + 1)
    })

    test("the live session's own id: history that ends with the unanswered prompts, then a replayed rebind", async () => {
        const order: string[] = []
        const prompt = { type: 'permission', id: 'p1', toolName: 'Bash', input: {} } as ChatFrame
        CHAT_BACKENDS.cline.liveSessionId = () => 's1'
        CHAT_BACKENDS.cline.transcriptLog = () => ({
            frames: [{ type: 'user-message', text: 'hi' }],
            turnActive: true,
            prompts: [prompt],
            header: [],
        })
        CHAT_BACKENDS.cline.rebindSink = (_id, _sink, replayed) => {
            order.push(`rebind:${replayed}`)
            return true
        }
        const seen = (f: ChatFrame) => {
            order.push(f.type)
            frames.push(f)
        }
        resumeSession('c1', 's1', '/v', seen, undefined, 'cline')
        await wait(50)
        expect(order).toEqual(['history', 'rebind:true'])
        expect(frames.flatMap(f => (f.type === 'history' ? f.frames.map(x => x.type) : []))).toEqual(['user-message', 'permission'])
        expect(calls).toEqual([]) // no teardown, no new session
    })

    test('a different id than the live one resumes it, without the live rebind', async () => {
        let rebinds = 0
        CHAT_BACKENDS.cline.liveSessionId = () => 'live-1'
        CHAT_BACKENDS.cline.transcriptLog = () => ({
            frames: [],
            turnActive: false,
            prompts: [],
            header: [],
        })
        CHAT_BACKENDS.cline.rebindSink = () => {
            rebinds++
            return true
        }
        CHAT_BACKENDS.cline.seedTranscript = undefined
        CHAT_BACKENDS.cline.sessionHistoryFrames = async () => []
        resumeSession('c1', 's2', '/v', sink, undefined, 'cline')
        await wait(50)
        expect(rebinds).toBe(0)
        expect(calls).toEqual(['cline.resume'])
        expect(frames.filter(f => f.type === 'history').length).toBe(1)
    })
    const header = [
        { type: 'models', models: [] },
        { type: 'manifest', manifest: {} },
    ] as unknown as ChatFrame[]
    const live = () => ({ frames: [], turnActive: false, prompts: [], header })

    test("a fresh page resuming the live session gets its header frames, a reconnecting one does not", () => {
        CHAT_BACKENDS.cline.liveSessionId = () => 's1'
        CHAT_BACKENDS.cline.transcriptLog = live
        CHAT_BACKENDS.cline.rebindSink = () => true
        resumeSession('c1', 's1', '/v', sink, undefined, 'cline', true)
        expect(frames.map(f => f.type)).toEqual(['models', 'manifest', 'history'])
        frames.length = 0
        resumeSession('c1', 's1', '/v', sink, undefined, 'cline', false)
        expect(frames.map(f => f.type)).toEqual(['history'])
    })

    test('opening a chat whose session is already live sends its header frames', async () => {
        CHAT_BACKENDS.cline.hasSession = () => true
        CHAT_BACKENDS.cline.transcriptLog = live
        // Its own sink: an earlier test's resume may still be waiting to answer the shared one.
        const got: ChatFrame[] = []
        openSession('c1', '/v', f => void got.push(f), undefined, 'cline')
        await wait(50)
        expect(got.map(f => f.type)).toEqual(['models', 'manifest'])
    })
})

describe('stop or close while the check runs', () => {
    let release: (v: Verdict) => void = () => {}
    beforeEach(() => {
        gate.resolve = id => {
            judged.push(id)
            return new Promise<Verdict>(r => (release = r))
        }
    })

    test('stop sends nothing and ends the message once', async () => {
        sendMessage('c1', 'hi', '/v', sink, undefined, undefined, 'cline')
        sendMessage('c1', 'again', '/v', sink, undefined, undefined, 'cline')
        abortTurn('c1')
        release({ allowed: true })
        await settle()
        expect(calls).toEqual([])
        expect(frames.map(f => f.type)).toEqual(['result', 'done'])
    })

    test('a turn already running ends through its backend, with no second end', async () => {
        CHAT_BACKENDS.cline.hasSession = () => true
        CHAT_BACKENDS.cline.transcriptLog = () => ({
            frames: [],
            turnActive: true,
            prompts: [],
            header: [],
        })
        CHAT_BACKENDS.cline.abortTurn = () => void calls.push('cline.abort')
        sendMessage('c1', 'queued', '/v', sink, undefined, undefined, 'cline')
        abortTurn('c1')
        release({ allowed: true })
        await settle()
        expect(calls).toEqual(['cline.abort'])
        expect(frames).toEqual([])
    })

    test('stop leaves an open waiting on the check to go on', async () => {
        openSession('c1', '/v', sink, undefined, 'cline')
        abortTurn('c1')
        release({ allowed: true })
        await settle()
        expect(calls).toEqual(['cline.open'])
    })

    test('a closed chat starts nothing that waited on the check', async () => {
        openSession('c1', '/v', sink, undefined, 'cline')
        sendMessage('c1', 'hi', '/v', sink, undefined, undefined, 'cline')
        closeChat('c1')
        release({ allowed: true })
        await settle()
        expect(calls).toEqual([])
        expect(frames).toEqual([])
    })

    test('a message sent after the stop runs', async () => {
        sendMessage('c1', 'hi', '/v', sink, undefined, undefined, 'cline')
        abortTurn('c1')
        const first = release
        sendMessage('c1', 'next', '/v', sink, undefined, undefined, 'cline')
        first({ allowed: true })
        release({ allowed: true })
        await settle()
        expect(calls).toEqual(['cline.send'])
    })
})
