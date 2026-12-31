import { expect, test } from 'bun:test'
import { memoryNotesIn, NOTE_USE_DAYS, noteUseFeatures, noteUseRank, USE_FEATURES } from '../src/usedNotes'
import model from '../src/usedNotesModel.json'

const DAY = 86_400_000
const NOW = Date.parse('2026-12-01T12:00:00Z')
const note = (name: string, updated = '2026-11-01') => ({ name, frontmatter: { updated } }) as never

test('a use counts once a chat, inside the window and never from later than now', () => {
    const use = (name: string, days: number, chat: string) => ({ name, at: NOW - days * DAY, chat })
    const of = noteUseFeatures([use('a', 1, 'x'), use('a', 2, 'x'), use('a', 3, 'y'), use('old', NOTE_USE_DAYS + 1, 'x'), use('later', -1, 'x')], NOW)
    expect(of(note('a')).chatsOpened).toBeCloseTo(Math.log1p(2))
    expect(of(note('a')).sinceOpened).toBeCloseTo(Math.log1p(1))
    for (const name of ['old', 'later', 'never']) expect(of(note(name))).toMatchObject({ chatsOpened: 0, sinceOpened: Math.log1p(NOTE_USE_DAYS) })
    expect(of(note('a', 'no date')).sinceWritten).toBeGreaterThan(of(note('a', '2026-01-01')).sinceWritten)
})

test('the shipped weights put a note written or opened lately, and opened in more chats, first', () => {
    expect(Object.keys(model.weights).sort()).toEqual([...USE_FEATURES].sort())
    const uses = [{ name: 'opened', at: NOW - DAY, chat: 'x' }, { name: 'twice', at: NOW - DAY, chat: 'x' }, { name: 'twice', at: NOW - DAY, chat: 'y' }]
    const rank = noteUseRank(uses, NOW)
    expect(rank(note('twice'))).toBeGreaterThan(rank(note('opened')))
    expect(rank(note('opened'))).toBeGreaterThan(rank(note('unused')))
    expect(rank(note('new', '2026-11-30'))).toBeGreaterThan(rank(note('unused')))
})

test('only a read inside the memory folder names notes', () => {
    expect(memoryNotesIn('Read', { file_path: '/v/.daemon/memory/a-b.md' })).toEqual(['a-b'])
    expect(memoryNotesIn('Read', { file_path: 'C:\\v\\.daemon\\memory\\a.md' })).toEqual(['a'])
    expect(memoryNotesIn('Bash', { command: 'cat "/my vault/.daemon/memory/a.md" ~/.daemon/memory/b.md' })).toEqual(['a', 'b'])
    expect(memoryNotesIn('Write', { file_path: '/v/.daemon/memory/a.md' })).toEqual([])
    expect(memoryNotesIn('Read', { file_path: '/v/notes/a.md' })).toEqual([])
})

test('a very long word beside the memory folder is read at once', () => {
    const started = performance.now()
    expect(memoryNotesIn('Bash', { command: `echo ${'A'.repeat(200_000)} > /v/.daemon/memory/x; cat a.md:12` })).toEqual(['a'])
    expect(performance.now() - started).toBeLessThan(500)
})
