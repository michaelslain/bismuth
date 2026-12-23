import { expect, test } from 'bun:test'
import { readVaultList, vaultListKey, writeVaultList } from './vaultList'

const memory = () => {
    const kept = new Map<string, string>()
    return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }
}

test('a list is kept per name and per vault, and null before the first write', () => {
    const store = memory()
    expect(readVaultList('inbox.seen', '/a', store)).toBeNull()
    expect(writeVaultList('inbox.seen', '/a', ['x'], store)).toBe(true)
    expect(readVaultList('inbox.seen', '/a', store)).toEqual(['x'])
    expect(readVaultList('inbox.closed', '/a', store)).toBeNull()
    expect(readVaultList('inbox.seen', '/b', store)).toBeNull()
})

test('a damaged list reads as none, and a full store says so', () => {
    const store = memory()
    store.setItem(vaultListKey('inbox.seen', '/a'), '{"no":')
    expect(readVaultList('inbox.seen', '/a', store)).toBeNull()
    const full = { getItem: () => null, setItem: () => { throw new Error('quota') } }
    expect(writeVaultList('inbox.seen', '/a', [], full)).toBe(false)
})
