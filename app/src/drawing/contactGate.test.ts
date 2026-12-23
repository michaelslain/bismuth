import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { createContactGate } from './contactGate'
import { runCases } from './_runCases'

test('one contact holds the gate until it lets go or its surface is gone', () => {
    const gate = createContactGate()
    const surface = { isConnected: true }
    expect(gate.claim(1, surface)).toBe(true)
    expect(gate.claim(2, surface)).toBe(false)
    expect(gate.owns(2)).toBe(false)
    // the same pointer coming down again lost its pointerup
    expect(gate.claim(1, surface)).toBe(true)
    surface.isConnected = false
    expect(gate.claim(2, { isConnected: true })).toBe(true)
    gate.release()
    expect(gate.owns(2)).toBe(false)
})

test('the drawing page and preview ink ignore a second contact', async () => {
    await runCases(join(import.meta.dir, '_contactCases.ts'))
}, 90_000)
