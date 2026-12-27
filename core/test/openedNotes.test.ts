import { expect, test } from 'bun:test'
import type { MemoryNote, TranscriptEntry } from '@bismuth/memory'
import { openedNotes } from '../src/openedNotes'

const DIR = '/v/.daemon/memory'
const note = (name: string, content: string) => ({ name, content }) as unknown as MemoryNote
const A = 'Tax is due in april.\n\nPay it online.'
const notes = [note('a', A), note('b', 'Rent is monthly.'), note('people/c', 'Climbs on weekends.'), note('empty', '')]
let id = 0
const call = (input: object, result: unknown = '', extra: object = {}): TranscriptEntry[] => {
    const tool_use_id = `t${id++}`
    return [
        { type: 'assistant', message: { content: [{ type: 'tool_use', id: tool_use_id, input }] }, ...extra },
        { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id, content: result }] }, ...extra },
    ] as unknown as TranscriptEntry[]
}
const opened = (...entries: TranscriptEntry[][]) => [...openedNotes(entries.flat(), DIR, notes)].sort()
const file = (body: string) => `---\ntype: fact\n---\n${body}\n`
const numbered = (text: string) => text.split('\n').map((l, i) => `${String(i + 1).padStart(6)}\t${l}`).join('\n')

test('a whole read, a write and a printed file count', () => {
    expect(opened(call({ file_path: `${DIR}/a.md` }, numbered(file(A))))).toEqual(['a'])
    expect(opened(call({ file_path: `${DIR}/a.md` }, [{ type: 'text', text: numbered(file(A)) }]))).toEqual(['a'])
    expect(opened(call({ file_path: `${DIR}/b.md`, content: file('Rent is monthly.') }, 'File created'))).toEqual(['b'])
    expect(opened(call({ command: `cat ${DIR}/a.md ${DIR}/people/c.md` }, file(A) + file('Climbs on weekends.')))).toEqual(['a', 'people/c'])
})

test('a note seen in part, not at all, or changed since is not opened', () => {
    expect(opened(call({ file_path: `${DIR}/a.md`, limit: 5 }, numbered(file('Tax is due in april.'))))).toEqual([])
    expect(opened(call({ file_path: `${DIR}/a.md` }, 'File does not exist.'))).toEqual([])
    expect(opened(call({ command: `cat ${DIR}/a.md | head -4` }, file('Tax is due in april.')))).toEqual([])
    expect(opened(call({ command: `git commit -m "add more notes" ${DIR}/b.md` }, '1 file changed'))).toEqual([])
    expect(opened(call({ file_path: `${DIR}/a.md` }, numbered(file('Tax is due in march.\n\nPay it online.'))))).toEqual([])
})

test('a call outside the memory folder and a subagent reading a note do not count', () => {
    expect(opened(call({ command: 'cat other.md' }, A))).toEqual([])
    expect(opened(call({ file_path: `${DIR}/a.md` }, file(A), { isSidechain: true }))).toEqual([])
})

test('a compaction drops what was read before it', () => {
    const boundary = [{ type: 'system', subtype: 'compact_boundary' }] as unknown as TranscriptEntry[]
    expect(opened(call({ file_path: `${DIR}/a.md` }, file(A)), boundary, call({ file_path: `${DIR}/b.md` }, file('Rent is monthly.')))).toEqual(['b'])
})
