import { describe, expect, test } from 'bun:test'
import type { ChatSubagent } from '../../../core/src/chatSubagentTypes'
import type { ChatFrame } from '../../../core/src/chat/frames'
import {
    keepRunning,
    settleSubagents,
    subagentsFromHistory,
    upsertSubagent,
} from './chatSubagents'

const a = (id: string, status: ChatSubagent['status']): ChatSubagent => ({
    id,
    agentType: 'Explore',
    description: `job ${id}`,
    status,
})

describe('upsertSubagent', () => {
    test('appends a new id in dispatch order', () => {
        const list = upsertSubagent([a('1', 'running')], a('2', 'running'))
        expect(list.map(x => x.id)).toEqual(['1', '2'])
    })
    test('replaces an existing id in place', () => {
        const list = upsertSubagent(
            [a('1', 'running'), a('2', 'running')],
            a('1', 'done'),
        )
        expect(list.map(x => `${x.id}:${x.status}`)).toEqual([
            '1:done',
            '2:running',
        ])
    })
    test('does not mutate its input', () => {
        const before = [a('1', 'running')]
        upsertSubagent(before, a('1', 'done'))
        expect(before[0].status).toBe('running')
    })
})

describe('settleSubagents', () => {
    test('keeps the list while any row runs', () => {
        const list = [a('1', 'done'), a('2', 'running')]
        expect(settleSubagents(list)).toBe(list)
    })
    test('clears once every row is done or failed', () => {
        expect(settleSubagents([a('1', 'done'), a('2', 'failed')])).toEqual([])
    })
    test('a late done frame for a cleared row does not bring the faces back', () => {
        expect(settleSubagents(upsertSubagent([], a('1', 'done')))).toEqual([])
    })
})

describe('keepRunning', () => {
    test('keeps running rows and drops ended ones, in order', () => {
        const list = [a('1', 'done'), a('2', 'running'), a('3', 'failed'), a('4', 'running')]
        expect(keepRunning(list).map(x => x.id)).toEqual(['2', '4'])
    })
    test('a finish frame after the send updates the kept row once', () => {
        const kept = keepRunning([a('1', 'running')])
        const after = settleSubagents(upsertSubagent(kept, a('1', 'done')))
        expect(after).toEqual([])
    })
})

describe('subagentsFromHistory', () => {
    const sub = (id: string, status: ChatSubagent['status']) =>
        ({ type: 'subagent', ...a(id, status) }) as ChatFrame
    test('a reload redraws the subagents still running, at their latest status', () => {
        const frames = [
            { type: 'user-message', text: 'go' } as ChatFrame,
            sub('1', 'running'),
            sub('2', 'running'),
            sub('1', 'done'),
        ]
        expect(subagentsFromHistory(frames).map(x => [x.id, x.status])).toEqual([
            ['1', 'done'],
            ['2', 'running'],
        ])
    })
    test('a history whose subagents all ended draws no strip', () => {
        expect(subagentsFromHistory([sub('1', 'running'), sub('1', 'done')])).toEqual([])
    })
})
