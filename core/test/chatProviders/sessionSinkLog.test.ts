import { expect, test } from 'bun:test'
import type { ChatFrame } from '../../src/chat'
import {
    emit,
    liveTranscript,
    reattachSessionSink,
    rebindSessionSink,
    recordUserMessage,
    scheduleSessionClose,
    settlePrompt,
    type SessionSink,
} from '../../src/chatProviders/sessionSink'

const make = (): SessionSink & { sent: ChatFrame[] } => {
    const sent: ChatFrame[] = []
    return {
        sent,
        sink: f => void sent.push(f),
        detached: false,
        buffer: [],
        turnActive: false,
        log: [],
    }
}

const join = (frames: ChatFrame[]) =>
    frames.map(f => (f.type === 'assistant-text' ? f.text : `[${f.type}]`)).join('')

test('detached deltas coalesce and flush whole on reattach', () => {
    const s = make()
    s.detached = true
    let want = ''
    for (let i = 0; i < 5000; i++) {
        emit(s, { type: 'assistant-text', text: `${i},` })
        want += `${i},`
    }
    emit(s, { type: 'tool-use', id: 't', name: 'Read', input: {} })
    for (let i = 5000; i < 10000; i++) {
        emit(s, { type: 'assistant-text', text: `${i},` })
        want += `${i},`
    }
    const got: ChatFrame[] = []
    reattachSessionSink(s, f => void got.push(f))
    expect(got.map(f => f.type)).toEqual([
        'assistant-text',
        'tool-use',
        'assistant-text',
    ])
    expect(join(got).replace('[tool-use]', '')).toBe(want)
})

test('log holds transcript frames only, deltas joined', () => {
    const s = make()
    emit(s, { type: 'assistant-text', text: 'he' })
    emit(s, { type: 'assistant-text', text: 'llo' })
    emit(s, { type: 'thinking', text: 'hm' })
    emit(s, { type: 'tool-use', id: 't', name: 'Read', input: {} })
    emit(s, { type: 'tool-result', id: 't', content: 'x', isError: false })
    emit(s, { type: 'assistant-text', text: 'done' })
    emit(s, { type: 'result', isError: false, numTurns: 1, costUsd: null })
    emit(s, { type: 'context', percentage: 1, totalTokens: 1, maxTokens: 2 })
    emit(s, { type: 'models', models: [] })
    emit(s, { type: 'done' })
    expect(s.log!.map(f => f.type)).toEqual([
        'assistant-text',
        'thinking',
        'tool-use',
        'tool-result',
        'assistant-text',
        'result',
    ])
    expect((s.log![0] as { text: string }).text).toBe('hello')
    expect(s.sent.length).toBe(10)
})

test('grace re-arms while a turn is active', async () => {
    const s = make()
    let closed = 0
    s.turnActive = true
    scheduleSessionClose(s, 20, () => void closed++)
    await Bun.sleep(50)
    expect(closed).toBe(0)
    s.turnActive = false
    await Bun.sleep(50)
    expect(closed).toBe(1)
})

test('reattach cancels the pending close', async () => {
    const s = make()
    let closed = 0
    s.turnActive = true
    scheduleSessionClose(s, 20, () => void closed++)
    await Bun.sleep(30)
    reattachSessionSink(s, () => {})
    s.turnActive = false
    await Bun.sleep(60)
    expect(closed).toBe(0)
})

test('an unanswered permission or question is kept in prompts until settled', () => {
    const s = make()
    emit(s, {
        type: 'permission',
        id: 'p1',
        toolName: 'Write',
        input: {},
    } as ChatFrame)
    emit(s, { type: 'question', id: 'q1', questions: [] } as ChatFrame)
    expect([...s.prompts!.keys()]).toEqual(['p1', 'q1'])
    // not a transcript frame
    expect(s.log!.some(f => f.type === 'permission')).toBe(false)
    settlePrompt(s, 'p1')
    expect([...s.prompts!.keys()]).toEqual(['q1'])
    settlePrompt(s, 'q1')
    expect(s.prompts!.size).toBe(0)
})

test('a turn that ends mid-grace still gets a full idle grace before the close', async () => {
    const s = make()
    let closed = 0
    s.turnActive = true
    scheduleSessionClose(s, 40, () => void closed++)
    await Bun.sleep(70) // fired at 40 mid-turn, re-armed to 80
    s.turnActive = false
    await Bun.sleep(30) // 100: only 30 ms idle, the 80 ms expiry must not close
    expect(closed).toBe(0)
    await Bun.sleep(50) // 150: past the re-armed 120
    expect(closed).toBe(1)
})

test('a replayed rebind drops the buffered frames the history carried, keeps the chrome', () => {
    const s = make()
    s.detached = true
    s.turnActive = true
    emit(s, { type: 'assistant-text', text: 'partial' })
    emit(s, { type: 'permission', id: 'p1', toolName: 'Bash', input: {} } as ChatFrame)
    emit(s, { type: 'title', title: 't' } as ChatFrame)
    const got: ChatFrame[] = []
    rebindSessionSink(s, f => void got.push(f), true)
    expect(got.map(f => f.type)).toEqual(['title'])
    expect(s.log?.map(f => f.type)).toEqual(['assistant-text'])
    expect([...(s.prompts?.keys() ?? [])]).toEqual(['p1'])
})

test('a plain rebind still flushes everything buffered', () => {
    const s = make()
    s.detached = true
    s.turnActive = true
    emit(s, { type: 'assistant-text', text: 'partial' })
    const got: ChatFrame[] = []
    rebindSessionSink(s, f => void got.push(f))
    expect(got.map(f => f.type)).toEqual(['assistant-text'])
})

test('recordUserMessage logs the text and images as data urls, sending nothing', () => {
    const s = make()
    recordUserMessage(s, 'look', [{ media_type: 'image/png', data: 'QQ==' }] as never, 'm1')
    expect(s.log).toEqual([
        { type: 'user-message', text: 'look', id: 'm1', images: ['data:image/png;base64,QQ=='] },
    ])
    expect(s.sent).toEqual([])
})

const manifest = (model: string): ChatFrame => ({
    type: 'manifest',
    manifest: {
        model,
        permissionMode: 'default',
        slashCommands: [],
        tools: [],
        mcpServers: [],
    },
})

test('header frames: the latest of each kind, models before the manifest', () => {
    const s = make()
    emit(s, manifest('a'))
    emit(s, { type: 'models', models: [] })
    emit(s, { type: 'assistant-text', text: 'hi' })
    s.detached = true // frames buffered while the page is away count too
    emit(s, manifest('b'))
    const { header, frames } = liveTranscript(s)
    expect(header).toEqual([{ type: 'models', models: [] }, manifest('b')])
    expect(frames.map(f => f.type)).toEqual(['assistant-text'])
    expect(liveTranscript(make()).header).toEqual([])
})

test('header frames name the model and agent picked since they were sent', () => {
    const s = make()
    emit(s, manifest('a'))
    emit(s, { type: 'agents', agents: [], current: 'build' })
    expect(liveTranscript(s, { model: 'b', agent: 'plan' }).header).toEqual([
        { type: 'agents', agents: [], current: 'plan' },
        manifest('b'),
    ])
    expect(liveTranscript(s).header[1]).toEqual(manifest('a'))
})
