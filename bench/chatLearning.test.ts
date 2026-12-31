import { expect, test } from 'bun:test'
import { chatHours, costOf, cutLog, parseHeld, pointerUse } from './chatLearningCases'

const at = (h: number, m = 0) => new Date(Date.UTC(2026, 10, 6, h, m)).toISOString()
let n = 0
const line = (type: string, text: string, timestamp: string, extra: object = {}) =>
    JSON.stringify({ type, uuid: `u${++n}`, timestamp, cwd: '/real', message: { role: type, content: [{ type: 'text', text }] }, ...extra })

test('the hours with chat text inside the span, across chats', () => {
    const chats = [[line('user', 'abc', at(9, 5)), line('assistant', 'de', at(9, 59))], [line('user', 'f', at(9, 10)), line('user', 'late', at(12))]]
    expect(chatHours(chats, Date.parse(at(9)), Date.parse(at(12)))).toEqual([{ end: Date.parse(at(10)), chars: 6 }])
})

test('a log is cut at a time and moved to another folder', () => {
    const cut = cutLog([JSON.stringify({ type: 'mode' }), line('user', 'one', at(9)), line('user', 'two', at(11))], Date.parse(at(10)), '/test')
    expect(cut.lines).toHaveLength(2)
    expect(cut.last).toBe(Date.parse(at(9)))
    expect(JSON.parse(cut.lines[1]!).cwd).toBe('/test')
    expect(cutLog([line('user', 'two', at(11))], Date.parse(at(10)), '/test').lines).toEqual([])
})

test('a reply that a log holds in several lines is counted once', () => {
    const usage = { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 5 }
    const l = JSON.stringify({ type: 'assistant', message: { id: 'm', usage } })
    expect(costOf([l, l])).toMatchObject({ calls: 1, fresh: 110, cached: 1000, out: 5 })
})

test('verdicts are read by number', () => {
    expect([...parseHeld('1 yes\n2. Part\nnonsense\n3: no')]).toEqual([[1, 'yes'], [2, 'part'], [3, 'no']])
})

test('a past chat counts as opened when a later call names it', () => {
    const id = 'aaaaaaaa-1111-4111-8111-111111111111'
    const note = { type: 'attachment', attachment: { content: `(open: \`bismuth history show ${id}\`)` } }
    const call = { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', input: { command: `bismuth history show ${id}` } }] } }
    expect(pointerUse([line('user', 'q', at(9)), JSON.stringify(note), JSON.stringify(call), JSON.stringify(call)])).toEqual({ prompts: 1, given: 1, pointers: 1, opened: 1 })
    expect(pointerUse([line('user', 'q', at(9)), JSON.stringify(call)]).opened).toBe(0)
})
