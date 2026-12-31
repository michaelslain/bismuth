import { afterEach, expect, test } from 'bun:test'
import { disconnectGcal } from './gcalDisconnect'
import { dismissToast, toasts } from './ui/toastStore'

afterEach(() => {
    for (const t of toasts()) dismissToast(t.id)
})

const shown = () => toasts().map(t => t.message)
const WAITING = 'Disconnecting from Google Calendar…'

test('a toast stays up while the disconnect waits, then says it is done', async () => {
    const wait = Promise.withResolvers<void>()
    const done = disconnectGcal(() => wait.promise)
    expect(toasts()).toMatchObject([{ message: WAITING, persistent: true }])
    wait.resolve()
    await done
    expect(shown()).toEqual(['Disconnected from Google Calendar'])
})

test('a disconnect that fails says why, also when its toast was closed meanwhile', async () => {
    const wait = Promise.withResolvers<void>()
    const done = disconnectGcal(() => wait.promise)
    dismissToast(toasts()[0]!.id)
    wait.reject(new Error('a Google Calendar sync is already in progress'))
    await done
    expect(shown()).toEqual(['Disconnect failed: a Google Calendar sync is already in progress'])
})
