import { expect, test } from 'bun:test'
import { realpathSync } from 'node:fs'
import { realVault } from './realVault'

test('the flag wins over BISMUTH_VAULT, and neither means none', () => {
    const here = realpathSync(import.meta.dir)
    expect(realVault(import.meta.dir, { BISMUTH_VAULT: '/nowhere' })).toBe(here)
    expect(realVault(undefined, { BISMUTH_VAULT: import.meta.dir })).toBe(here)
    expect(realVault(undefined, {})).toBeNull()
})

test('a folder that does not exist is refused', () => {
    expect(() => realVault('/no/such/vault', {})).toThrow()
})
