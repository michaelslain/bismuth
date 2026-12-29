import { afterEach, describe, expect, test } from 'bun:test'
import { realpathSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import type { ChatFrame } from '../../src/chat'
import { answerOutside, askInChat, dropOutside } from '../../src/chatProviders/outsideAsk'
import type { SessionSink } from '../../src/chatProviders/sessionSink'
import { processChangeAt } from '../../src/definitionFiles'
import { outsideWriteAt } from '../../src/outsideWrite'
import { commandPrint, isAlwaysAllowed, outsideWritesFile, takeOnce } from '../../src/outsideWriteStore'
import { makeVault, tempDir } from '../helpers'

afterEach(() => rmSync(outsideWritesFile(), { force: true }))

const JOT = { args: ['jot', 'x'], cwd: '/v' }

let n = 0
function setUp(...more: string[]) {
    const vault = makeVault({})
    const out = realpathSync(tempDir('outside-'))
    symlinkSync(out, join(vault, 'Away'))
    const writes = ['Away/x.md', ...more].map(p => outsideWriteAt(vault, p)!)
    const write = writes[0]!
    const frames: ChatFrame[] = []
    const session: SessionSink = { sink: f => void frames.push(f), detached: false, buffer: [], turnActive: true }
    const chatId = `outside-ask-${n++}`
    const ask = (ms = 5_000, gone?: AbortSignal) => askInChat({ chatId, session }, { vault: write.vault, writes }, JOT, 'bismuth jot', { waitMs: ms, gone })
    const id = () => (frames.findLast(f => f.type === 'permission') as { id: string }).id
    return { write, writes, out, frames, session, chatId, ask, id }
}

describe('the card for a write outside the vault', () => {
    test('shows the place and the command, and a yes answers the command and is not kept', async () => {
        const t = setUp()
        const answer = t.ask()
        expect(t.frames[0]).toMatchObject({ type: 'permission', toolName: 'bismuth jot', input: { command: 'bismuth jot x' }, outside: { places: [{ link: 'Away' }], always: 'always allow in this folder' } })
        expect(answerOutside(t.chatId, t.session, t.id(), 'allow')).toBe(true)
        expect(await answer).toBe('allow')
        expect(takeOnce(t.write.vault, commandPrint(JOT))).toEqual([])
        expect(isAlwaysAllowed(t.write.vault, t.write.landing)).toBe(false)
    })

    test('several places are one card, and its yes, late or for always, is for each of them', async () => {
        const t = setUp('Away/y.md', 'Away/sub/z.md')
        expect(await t.ask(1)).toBe('waiting')
        const card = t.frames[0] as { outside: { places: { landing: string }[]; always?: string } }
        expect(card.outside.places).toHaveLength(3)
        answerOutside(t.chatId, t.session, t.id(), 'allow')
        expect(takeOnce(t.write.vault, commandPrint(JOT)).sort()).toEqual(t.writes.map(w => w.landing).sort())
        const yes = t.ask()
        answerOutside(t.chatId, t.session, t.id(), 'allow', true)
        expect(await yes).toBe('allow')
        for (const w of t.writes) expect(isAlwaysAllowed(w.vault, w.landing)).toBe(true)
    })

    test('always is kept, a no is not', async () => {
        const t = setUp()
        const yes = t.ask()
        answerOutside(t.chatId, t.session, t.id(), 'allow', true)
        expect(await yes).toBe('allow')
        expect(isAlwaysAllowed(t.write.vault, t.write.landing)).toBe(true)
        const u = setUp()
        const no = u.ask()
        answerOutside(u.chatId, u.session, u.id(), 'deny', true)
        expect(await no).toBe('deny')
        expect(isAlwaysAllowed(u.write.vault, u.write.landing)).toBe(false)
    })

    test('a yes after the command gave up counts for its next run, on the same card', async () => {
        const t = setUp()
        expect(await t.ask(1)).toBe('waiting')
        expect(await t.ask(1)).toBe('waiting')
        // shown again for the second run, with one id: the chat moves the card down
        expect(new Set(t.frames.flatMap(f => (f.type === 'permission' ? [f.id] : []))).size).toBe(1)
        expect(t.frames.filter(f => f.type === 'permission')).toHaveLength(2)
        expect([...(t.session.prompts?.values() ?? [])]).toHaveLength(1)
        answerOutside(t.chatId, t.session, t.id(), 'allow')
        expect(takeOnce(t.write.vault, commandPrint(JOT))).toEqual([t.write.landing])
    })

    test('a yes after the command was stopped is kept for its next run', async () => {
        const t = setUp()
        const stop = new AbortController()
        const answer = t.ask(5_000, stop.signal)
        stop.abort()
        expect(await answer).toBe('waiting')
        answerOutside(t.chatId, t.session, t.id(), 'allow')
        expect(takeOnce(t.write.vault, commandPrint(JOT))).toEqual([t.write.landing])
    })

    test('a chat that lost the card shows it again', async () => {
        const t = setUp()
        await t.ask(1)
        t.session.prompts?.clear()
        await t.ask(1)
        expect(t.frames.filter(f => f.type === 'permission')).toHaveLength(2)
    })

    test('stopping the turn is a no, and a press that comes after it allows nothing', async () => {
        const t = setUp()
        const answer = t.ask()
        dropOutside(t.chatId, t.session)
        expect(await answer).toBe('deny')
        expect(answerOutside(t.chatId, t.session, t.id(), 'allow', true)).toBe(true)
        expect(isAlwaysAllowed(t.write.vault, t.write.landing)).toBe(false)
    })

    test("another chat cannot answer it, and an agent's own card is passed on", async () => {
        const t = setUp()
        const answer = t.ask(50)
        answerOutside('someone-else', t.session, t.id(), 'allow', true)
        expect(await answer).toBe('waiting')
        expect(isAlwaysAllowed(t.write.vault, t.write.landing)).toBe(false)
        expect(answerOutside(t.chatId, t.session, 'toolu_1', 'allow')).toBe(false)
    })
})

describe('the card for a change of a background process', () => {
    test('shows what the process runs, and a yes is for this once whatever the chat sends', async () => {
        const vault = makeVault({ '.daemon/processes/p.md': '---\nname: Mirror\ncommand: rsync\nenabled: false\n---\n\nCopies.\n' })
        const change = processChangeAt(vault, 'on', 'Mirror')
        const frames: ChatFrame[] = []
        const session: SessionSink = { sink: f => void frames.push(f), detached: false, buffer: [], turnActive: true }
        const chatId = `outside-ask-${n++}`
        const answer = askInChat({ chatId, session }, change, JOT, 'bismuth daemon process toggle', { waitMs: 5_000 })
        expect(frames[0]).toMatchObject({ type: 'permission', process: { action: 'on', what: 'turn on a background process', name: 'Mirror', definition: 'command: rsync\nname: Mirror\nenabled: true' } })
        expect(frames[0]).not.toHaveProperty('outside')
        answerOutside(chatId, session, (frames[0] as { id: string }).id, 'allow', true)
        expect(await answer).toBe('allow')
        expect(isAlwaysAllowed(change.vault, change.landing)).toBe(false)
        expect(takeOnce(change.vault, commandPrint(JOT))).toEqual([])
    })
})
