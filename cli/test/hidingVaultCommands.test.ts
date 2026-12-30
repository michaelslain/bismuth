import { describe, expect, test } from 'bun:test'
import { commandTier, decideCliGate } from '../../core/src/visibilityCliGate'
import { registry } from '../src/registry'

const HIDDEN = [{ rel: 'Private/secret.md', abs: '/vault/Private/secret.md' }]

describe('a hidden note switches no command off', () => {
    test.each(Object.keys(registry))('`%s` runs in a vault that hides a note', key => {
        expect(commandTier(key.split(' '))).not.toBe('refuse-when-restricted')
        expect(decideCliGate(key.split(' '), HIDDEN, { vaultRoot: '/vault', folderRulesRestrict: true })).toEqual({ allowed: true })
    })

    test('a command that nobody has classified does not', () => {
        expect(decideCliGate(['newfangled'], HIDDEN, { vaultRoot: '/vault' }).allowed).toBe(false)
        expect(decideCliGate(['newfangled'], [], { vaultRoot: '/vault' }).allowed).toBe(true)
    })
})
