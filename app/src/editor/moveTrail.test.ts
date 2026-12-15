import { afterEach, expect, test } from 'bun:test'
import { followMoves, moveMark, recordMove, resetMoveTrail } from './moveTrail'

afterEach(resetMoveTrail)

test('follows a note through renames made after the mark, in order', () => {
    recordMove('old.md', 'gone.md') // before the mark: another note's move
    const mark = moveMark()
    recordMove('a.md', 'b.md')
    recordMove('b.md', 'dir/c.md')
    expect(followMoves('a.md', mark)).toBe('dir/c.md')
    expect(followMoves('old.md', mark)).toBe('old.md')
})

test('a folder move carries the notes under it, and only those', () => {
    const mark = moveMark()
    recordMove('notes', 'archive/notes')
    expect(followMoves('notes/a.md', mark)).toBe('archive/notes/a.md')
    expect(followMoves('notes-2/a.md', mark)).toBe('notes-2/a.md')
})

test('a move that is put back returns the note to its path', () => {
    const mark = moveMark()
    recordMove('a.md', 'b.md')
    recordMove('b.md', 'a.md')
    expect(followMoves('a.md', mark)).toBe('a.md')
})
