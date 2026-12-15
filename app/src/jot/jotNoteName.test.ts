import { expect, test } from 'bun:test'
import { jotNoteName } from './jotNoteName'

test('a jot note reads as its bare name however the setting spells it', () => {
    expect(jotNoteName('Inbox')).toBe('Inbox')
    expect(jotNoteName('[[Ideas]]')).toBe('Ideas')
    expect(jotNoteName('[[notes/Ideas|my ideas]]')).toBe('Ideas')
    expect(jotNoteName('notes/Ideas.md')).toBe('Ideas')
    expect(jotNoteName(' ')).toBe('Inbox')
})
