// The real chat session over a fake socket: what a reconnect, an ended session and a late response
// leave on screen and on the wire.
import { beforeAll, describe, expect, test } from 'bun:test'
import { join } from 'node:path'

let got: Record<string, any>

beforeAll(async () => {
    const run = Bun.spawn(
        [process.execPath, '--conditions=browser', join(import.meta.dir, '_chatSessionFlow.ts')],
        { cwd: join(import.meta.dir, '..', '..'), stdout: 'pipe', stderr: 'pipe' },
    )
    const [stdout, stderr] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text()])
    const line = stdout.split('\n').find(l => l.startsWith('RESULT '))
    if (!line) throw new Error(stderr)
    got = JSON.parse(line.slice(7))
}, 60_000)

describe('a held message over a reconnect', () => {
    test('keeps its bubble and goes out when the turn ends', () => {
        expect(got.heldWhileRunning).toEqual({
            during: ['one', 'two (queued)'],
            sent: ['two'],
            after: ['one', 'two'],
        })
    })
    test('goes out at once when no turn is running', () => {
        expect(got.heldWhileIdle).toEqual({ sent: ['two'], after: ['one', 'two'] })
    })
    test('is not wiped by the history that follows an idle done', () => {
        expect(got.idleDoneBeforeHistory).toEqual({ sent: ['two'], after: ['one', 'two'] })
    })
})

describe('the picked mode holds for the next session', () => {
    test('the message that starts it carries Plan, and its first manifest is told so', () => {
        expect(got.planAfterEnd).toEqual({ sent: ['user:plan'], told: ['set_permission_mode:plan'], mode: 'plan' })
    })
    test('open and resume carry it too', () => {
        expect(got.openMode).toEqual(['open:bypassPermissions'])
        expect(got.planResume).toEqual(['resume:plan'])
    })
    test('a private chat stays private in the session after an ended one', () => {
        expect(got.privateAfterEnd).toBe(true)
    })
    test('made private while the socket is down, the server is told at the reconnect, with the conversation', () => {
        expect(got.privateAfterReconnect).toEqual({ type: 'set_private', private: true, sessionId: 'kept-1' })
    })
})

describe('a message written into a dead socket', () => {
    test('goes out again when the history lacks it, shown once', () => {
        expect(got.lost).toEqual({ sent: ['hello'], bubbles: ['hello'], draft: '' })
        expect(got.lostBehindOther).toEqual({ sent: ['hello'], bubbles: ['something older', 'hello'], draft: '' })
    })
    test('comes back to the composer when it is lost a second time', () => {
        expect(got.lostTwice).toEqual({ sent: [], bubbles: [], draft: 'hello' })
    })
    test('is left alone when the history holds it, preamble and all', () => {
        expect(got.held).toEqual({ sent: [], bubbles: ['hello'], draft: '' })
    })
    test('is told apart from the same words said before', () => {
        expect(got.saidTwice).toEqual({ sent: ['continue'], bubbles: ['continue', 'continue'], draft: '' })
    })
    test('is not repeated once a reply showed it arrived', () => {
        expect(got.answered).toEqual([])
    })
    test('is not sent by itself after Stop', () => {
        expect(got.lostThenStopped).toEqual({ sent: [], bubbles: [], draft: 'hello' })
    })
    for (const name of ['private', 'firstTurn']) {
        test(`${name}: with no history to ask for, stays put until the server says`, () => {
            expect(got[`${name}Held`].waiting).toEqual({ sent: [], bubbles: ['secret'], draft: '' })
        })
        test(`${name}: a live session that has it keeps the bubble, and the answer lands under it`, () => {
            const { sent, lines, draft } = got[`${name}Held`]
            expect({ sent, lines, draft }).toEqual({ sent: [], lines: ['secret', 'reply'], draft: '' })
        })
        test(`${name}: comes back to the composer when a live session never got it`, () => {
            expect(got[`${name}Lost`]).toEqual({ sent: [], bubbles: [], draft: 'secret', streaming: false })
        })
        test(`${name}: comes back to the composer when the session is gone`, () => {
            expect(got[`${name}Gone`]).toEqual({ sent: [], bubbles: [], draft: 'secret' })
        })
    }
    test('goes out again while the earlier turn still runs, on a backend that reads mid-turn', () => {
        expect(got.lostMidTurn).toEqual({ sent: ['two'], bubbles: ['one', 'two'], draft: '' })
    })
})

describe('late history responses', () => {
    test('an older search never replaces the newer query’s hits', () => {
        expect(got.lateSearch).toEqual({ asked: ['de', 'deploy'], hits: ['deploy'], loading: false })
    })
    test('an older scope never replaces the newer scope’s rows', () => {
        expect(got.lateScope).toEqual({ rows: ['daemon-chat'], loading: false })
    })
})

test('the history list opens on the rows last read, and never waits for a backend to start', () => {
    expect(got.list).toEqual({
        opened: { rows: ['user-chat'], loading: false },
        askedQuick: false,
        refreshed: { rows: ['newer', 'user-chat'], loading: false },
        unknown: { rows: [], loading: true },
        quick: { rows: ['from-file'], loading: false },
        full: { rows: ['from-server', 'from-file'], loading: false },
    })
})

test('a deleted chat leaves the list at once and no older listing brings it back', () => {
    expect(got.listEdit).toEqual({
        ids: ['user-chat'],
        gone: { rows: ['newer'], loading: false },
        askedQuick: false,
        after: { rows: ['newer'], loading: false },
        held: [0, 0],
    })
})

test("resuming another backend's chat leaves the setup screen", () => {
    expect(got.resumeOtherBackend).toEqual({ provider: 'codex', setupError: null })
})

test('a question on a background process waits until it is closed, answered or its turn is over', () => {
    expect(got.processAsks).toEqual({
        opened: ['a', 'b'],
        closed: { waiting: ['b'], cards: ['a', 'b', 'write'], sent: false },
        back: ['b'],
        answered: [],
        order: ['permission_response', 'resume'],
        again: [],
        next: ['d'],
        turnOver: [],
        before: ['a'],
        stopped: [],
    })
})
