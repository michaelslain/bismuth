import { expect, test } from 'bun:test'
import { vaultRootReader } from './vaultRoot'

test('a failed or empty answer is asked again, a good one is kept without its slash', async () => {
    const answers = [
        () => Promise.reject(new Error('down')),
        () => Promise.resolve({ vault: '' }),
        () => Promise.resolve({ vault: '/v/' }),
    ]
    let calls = 0
    const root = vaultRootReader(() => answers[calls++]())
    expect(await root()).toBe('')
    expect(await root()).toBe('')
    expect(await root()).toBe('/v')
    expect(await root()).toBe('/v')
    expect(calls).toBe(3)
})
