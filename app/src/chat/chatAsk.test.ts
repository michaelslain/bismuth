import { expect, test } from 'bun:test'
import { commandOf, nextAsk, type ChatAskOf } from './chatAsk'

const ask = (chatId: string, id: string): ChatAskOf => ({
    chatId,
    ask: { id, command: id, change: { action: 'on', what: 'turn on a background process', name: id, definition: '' } },
})

test('the question that is shown stays until it is over, then the first that waits', () => {
    const [a, b] = [ask('1', 'a'), ask('2', 'b')]
    expect(nextAsk([])).toBeUndefined()
    expect(nextAsk([a, b])).toBe(a)
    expect(nextAsk([a, b], b)).toBe(b)
    expect(nextAsk([a], b)).toBe(a)
    expect(nextAsk([], b)).toBeUndefined()
})

test('the command of a question', () => {
    expect([{ command: 'x y' }, {}, null].map(commandOf)).toEqual(['x y', '', ''])
})
