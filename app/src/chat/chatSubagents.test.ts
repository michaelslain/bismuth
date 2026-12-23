import { describe, expect, test } from 'bun:test'
import type { ChatSubagent } from '../../../core/src/chatSubagentTypes'
import type { ChatFrame } from '../../../core/src/chat/frames'
import { applySubagentFrame, subagentsFromHistory } from './chatSubagents'

const a = (id: string, status: ChatSubagent['status']): ChatSubagent => ({
    id,
    agentType: 'Explore',
    description: `job ${id}`,
    status,
})

const fold = (frames: ChatSubagent[], from: ChatSubagent[] = []) =>
    frames.reduce(applySubagentFrame, from)

const ids = (list: ChatSubagent[]) => list.map(x => x.id)

describe('applySubagentFrame', () => {
    test('a running frame appends a new id in dispatch order', () => {
        expect(ids(fold([a('1', 'running'), a('2', 'running')]))).toEqual(['1', '2'])
    })
    test('a running frame for a known id replaces it in place', () => {
        const list = fold([a('1', 'running'), a('2', 'running')])
        const next = applySubagentFrame(list, { ...a('1', 'running'), description: 'renamed' })
        expect(next.map(x => `${x.id}:${x.description}`)).toEqual(['1:renamed', '2:job 2'])
    })
    test('a done frame removes only its own crystal while siblings still run', () => {
        const list = fold([a('1', 'running'), a('2', 'running'), a('3', 'running'), a('1', 'done')])
        expect(ids(list)).toEqual(['2', '3'])
    })
    test('a failed frame removes its crystal too', () => {
        expect(ids(fold([a('1', 'running'), a('2', 'running'), a('2', 'failed')]))).toEqual(['1'])
    })
    test('the list empties once the last agent ends', () => {
        expect(fold([a('1', 'running'), a('1', 'done')])).toEqual([])
    })
    test('a late end frame for an unknown id changes nothing', () => {
        const list = fold([a('1', 'running')])
        expect(applySubagentFrame(list, a('9', 'done'))).toBe(list)
        expect(fold([a('9', 'failed')])).toEqual([])
    })
    test('four agents dispatched across two turns each leave on their own end', () => {
        let list = fold([a('1', 'running'), a('2', 'running')])
        list = fold([a('3', 'running'), a('4', 'running')], list)
        expect(ids(list)).toEqual(['1', '2', '3', '4'])
        list = fold([a('2', 'done'), a('4', 'failed')], list)
        expect(ids(list)).toEqual(['1', '3'])
    })
    test('does not mutate its input', () => {
        const before = [a('1', 'running')]
        applySubagentFrame(before, a('1', 'done'))
        expect(before).toEqual([a('1', 'running')])
    })
})

describe('subagentsFromHistory', () => {
    const sub = (id: string, status: ChatSubagent['status']) =>
        ({ type: 'subagent', ...a(id, status) }) as ChatFrame
    test('a reload redraws only the subagents still running', () => {
        const frames = [
            { type: 'user-message', text: 'go' } as ChatFrame,
            sub('1', 'running'),
            sub('2', 'running'),
            sub('1', 'done'),
        ]
        expect(subagentsFromHistory(frames).map(x => [x.id, x.status])).toEqual([
            ['2', 'running'],
        ])
    })
    test('a history whose subagents all ended draws no strip', () => {
        expect(subagentsFromHistory([sub('1', 'running'), sub('1', 'done')])).toEqual([])
    })
})
