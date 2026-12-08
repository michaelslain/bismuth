import { describe, expect, test } from 'bun:test'
import { STOP_NOTICE, planStop } from '../src/chatSoftStop'
import { makeInputQueue } from '../src/chat/registry'
import { makeUserMessage } from '../src/chat/frames'
import { translateSdkMessage } from '../src/chat/translate'

describe('planStop', () => {
    test('no running subagent: interrupt', () => {
        expect(planStop([])).toEqual({ kind: 'interrupt' })
    })
    test('running subagents: soft, naming every row id in order', () => {
        expect(planStop([{ id: 'a' }, { id: 'b' }])).toEqual({
            kind: 'soft',
            background: ['a', 'b'],
        })
    })
})

describe('STOP_NOTICE', () => {
    test('asks the model to end the reply and leave subagents alone', () => {
        expect(STOP_NOTICE).toMatch(/no more tool calls/i)
        expect(STOP_NOTICE).toMatch(/subagents/i)
    })
    test('is not replayed as a user bubble', () => {
        const msg = {
            type: 'user',
            message: { role: 'user', content: STOP_NOTICE },
            parent_tool_use_id: null,
        } as never
        expect(translateSdkMessage(msg, { live: false })).toEqual([])
    })
})

describe('report-back replay', () => {
    test('a task-notification input is no user bubble; it opens its own reply', () => {
        const msg = {
            type: 'user',
            message: {
                role: 'user',
                content: '<task-notification>\n<task-id>x</task-id>\n</task-notification>',
            },
            parent_tool_use_id: null,
        } as never
        expect(translateSdkMessage(msg, { live: false })).toEqual([
            { type: 'result', isError: false, numTurns: 1, costUsd: null },
        ])
    })
})

describe('priority', () => {
    test('makeUserMessage writes priority only when given', () => {
        expect(makeUserMessage('x')).not.toHaveProperty('priority')
        expect(
            makeUserMessage('x', undefined, undefined, { priority: 'now' }),
        ).toMatchObject({ priority: 'now' })
    })
    test('InputQueue.push carries it to the consumer', async () => {
        const q = makeInputQueue()
        q.push('hi', undefined, undefined, { priority: 'now' })
        const it = q[Symbol.asyncIterator]()
        const r = await it.next()
        expect(r.value).toMatchObject({ priority: 'now' })
    })
})
