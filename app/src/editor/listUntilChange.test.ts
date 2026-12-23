import { expect, test } from 'bun:test'
import { listUntilChange } from './listUntilChange'

const settle = () => new Promise(resolve => setTimeout(resolve, 0))

test('fetches once, again after a change, and again after a failure', async () => {
    const answers: (string[] | Error)[] = [new Error('offline'), ['a'], ['a', 'b']]
    let asked = 0
    let change = () => {}
    const list = listUntilChange(
        async () => {
            const answer = answers[asked++]!
            if (answer instanceof Error) throw answer
            return answer
        },
        cb => (change = cb),
    )
    expect(list()).toEqual([])
    await settle()
    expect(list()).toEqual([])
    await settle()
    expect(list()).toEqual(['a'])
    expect(asked).toBe(2)
    change()
    expect(list()).toEqual(['a']) // the last list stands while the next is in flight
    await settle()
    expect(list()).toEqual(['a', 'b'])
    expect(asked).toBe(3)
})

test('a slow earlier fetch does not replace a later answer', async () => {
    const pending: ((v: string[]) => void)[] = []
    let change = () => {}
    const list = listUntilChange(
        () => new Promise<string[]>(resolve => pending.push(resolve)),
        cb => (change = cb),
    )
    list()
    change()
    list()
    pending[1]!(['new'])
    pending[0]!(['old'])
    await settle()
    expect(list()).toEqual(['new'])
})
