import { describe, expect, test } from 'bun:test'
import { jotBullet } from '../../../core/src/jotText'
import { PRESS_FROM, endOfNote, notesAround, pressRoom } from './savedJot'

const at = new Date(2026, 11, 26, 22, 17)

describe('endOfNote', () => {
    test('splits the new bullet from the lines above it', () => {
        const note = `# Inbox\n\n- one\n- two\n- three\n${jotBullet('ask Sam', at)}`
        expect(endOfNote(note, 2)).toEqual({ before: '- two\n- three', jot: '- 2026-12-26 22:17 ask Sam' })
    })
    test('keeps every line of a jot, nested bullets included', () => {
        const { jot } = endOfNote(`- old\n${jotBullet('buy\n- milk\n\n- eggs')}`)!
        expect(jot).toBe('- buy\n  - milk\n\n  - eggs')
    })
    test('leaves the properties out', () => {
        expect(endOfNote('---\ntags:\n- a\n---\n- jot\n')).toEqual({ before: '', jot: '- jot' })
    })
    test('leaves the headings out', () => {
        expect(endOfNote('# Inbox\n\n- one\n- jot\n')?.before).toBe('- one')
    })
    test('a note without a bullet shows nothing', () => {
        expect(endOfNote('words\n')).toBeUndefined()
    })
})

describe('notesAround', () => {
    const file = (path: string) => ({ path, kind: 'file' as const })
    const jots = ['a', 'b', 'c', 'd', 'e', 'f'].map(n => file(`Jots/${n}.md`))
    const names = (path: string, entries = jots) => notesAround(entries, path).map(n => n.name)

    test('keeps the new note in sight wherever it sorts', () => {
        expect(names('Jots/a.md')).toEqual(['a', 'b', 'c', 'd'])
        expect(names('Jots/d.md')).toEqual(['b', 'c', 'd', 'e'])
        expect(names('Jots/f.md')).toEqual(['c', 'd', 'e', 'f'])
    })
    test('adds a note the list does not hold yet, and only notes of that folder', () => {
        const entries = [file('Jots/b.md'), file('Jots/sub/x.md'), file('Jots/pic.png'), file('Other/y.md')]
        expect(names('Jots/a.md', entries)).toEqual(['a', 'b'])
    })
})

test('pressRoom holds the sheet at its largest', () => {
    for (const length of [320, 171, 253]) expect(length + 2 * pressRoom(length)).toBeGreaterThanOrEqual(length * PRESS_FROM)
})
