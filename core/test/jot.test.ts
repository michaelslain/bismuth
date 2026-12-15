import { describe, expect, test } from 'bun:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { appendJot, jotBullet, jotNotePath, resolveJotNote } from '../src/jot'
import { makeVault } from './helpers'

const read = (vault: string, rel: string) => readFileSync(join(vault, rel), 'utf8')

describe('jotNotePath', () => {
    test('a name, a wikilink and a path all resolve against the vault', () => {
        const ids = ['notes/Inbox', 'other/Note']
        expect(jotNotePath('Inbox', ids)).toBe('notes/Inbox.md')
        expect(jotNotePath('[[Inbox]]', ids)).toBe('notes/Inbox.md')
        expect(jotNotePath('notes/Inbox.md', ids)).toBe('notes/Inbox.md')
    })

    test('an empty ref means Inbox, and a missing note is named at the root', () => {
        expect(jotNotePath('', [])).toBe('Inbox.md')
        expect(jotNotePath('Ideas', ['a'])).toBe('Ideas.md')
    })

    test('a note whose name differs only in case is used, not doubled', () => {
        expect(jotNotePath('Inbox', ['inbox'])).toBe('inbox.md')
        expect(jotNotePath('Inbox', ['notes/INBOX'])).toBe('notes/INBOX.md')
        expect(jotNotePath('Inbox', ['inbox', 'deep/Inbox'])).toBe('deep/Inbox.md')
    })
})

test('a thought of several lines stays one bullet', () => {
    expect(jotBullet('  one \ntwo\r\n\nthree ')).toBe('- one\n  two\n\n  three\n')
})

describe('appendJot', () => {
    test('creates the note and its folders', () => {
        const vault = makeVault({})
        appendJot(vault, 'a/b/Inbox.md', 'first')
        expect(read(vault, 'a/b/Inbox.md')).toBe('- first\n')
    })

    test('keeps every byte already there, with or without a trailing newline', () => {
        for (const before of ['---\ntags: [x]\n---\n# Inbox\n\n- old\n', 'ends mid line', 'naïve 🐢']) {
            const vault = makeVault({ 'Inbox.md': before })
            appendJot(vault, 'Inbox.md', 'new 🪲')
            const sep = before.endsWith('\n') ? '' : '\n'
            expect(read(vault, 'Inbox.md')).toBe(`${before}${sep}- new 🪲\n`)
        }
    })

    test('a note with CRLF line ends gets a CRLF bullet', () => {
        const vault = makeVault({ 'Inbox.md': '# Inbox\r\n- old\r\n' })
        appendJot(vault, 'Inbox.md', 'one\ntwo')
        expect(read(vault, 'Inbox.md')).toBe('# Inbox\r\n- old\r\n- one\r\n  two\r\n')
    })

    test('text written by someone else between resolving and appending survives', async () => {
        const vault = makeVault({ 'Inbox.md': '- old\n' })
        const rel = await resolveJotNote(vault, 'Inbox')
        writeFileSync(join(vault, rel), '- old\n- typed in the editor meanwhile\n')
        appendJot(vault, rel, 'jotted')
        expect(read(vault, rel)).toBe('- old\n- typed in the editor meanwhile\n- jotted\n')
    })

    test('empty text and a path outside the vault are refused, writing nothing', () => {
        const vault = makeVault({ 'Inbox.md': '- old\n' })
        expect(() => appendJot(vault, 'Inbox.md', '  \n ')).toThrow('nothing to jot')
        expect(() => appendJot(vault, '../Inbox.md', 'x')).toThrow()
        expect(read(vault, 'Inbox.md')).toBe('- old\n')
    })
})
