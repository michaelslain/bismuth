import { describe, expect, test } from 'bun:test'
import { providerPersona } from './chatProvider'
import { personaLabel } from './chatPersona'

describe('personaLabel', () => {
    test('the daemon name wins', () => {
        expect(personaLabel('Ada', 'codex')).toBe('Ada')
    })
    test('no daemon name falls back to the provider, never the literal Claude', () => {
        expect(personaLabel(undefined, 'codex')).not.toBe('Claude')
        expect(personaLabel(null, 'codex')).toBe(providerPersona('codex'))
    })
    test('claude provider is called Claude', () => {
        expect(personaLabel(undefined, 'claude')).toBe('Claude')
    })
})
