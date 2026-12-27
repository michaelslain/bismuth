import { afterEach, beforeEach, expect, test } from 'bun:test'
import { api, type ChatSessionInfo } from '../api'
import { fetchChats, forgetHeldChats, heldChats, primeChats } from './chatList'

const row = (sessionId: string) => ({ sessionId }) as ChatSessionInfo
const real = api.chatSessions
const asks: {
    quick: boolean
    answer: (rows: ChatSessionInfo[]) => void
    fail: () => void
}[] = []

beforeEach(() => {
    forgetHeldChats()
    asks.length = 0
    api.chatSessions = (_scope, quick = false) =>
        new Promise((resolve, reject) =>
            asks.push({
                quick,
                answer: resolve,
                fail: () => reject(new Error('down')),
            }),
        )
})
afterEach(() => {
    api.chatSessions = real
})
const settled = () => new Promise(r => setTimeout(r, 0))

test('a failed prime leaves the rows a newer read keeps', async () => {
    primeChats()
    const full = fetchChats('user')
    asks[0].fail()
    await settled()
    asks[1].answer([row('a')])
    await full
    expect(heldChats('user')).toEqual([row('a')])
})

test('after a failed read the list is primed again, and only once while one runs', async () => {
    const full = fetchChats('user')
    asks[0].fail()
    await expect(full).rejects.toThrow('down')
    primeChats()
    primeChats()
    expect(asks.map(a => a.quick)).toEqual([false, true])
})

test('an answer asked for before an edit is not kept', async () => {
    const full = fetchChats('user')
    forgetHeldChats()
    asks[0].answer([row('deleted')])
    await full
    expect(heldChats('user')).toBeUndefined()
})
