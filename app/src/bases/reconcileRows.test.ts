import { test, expect, describe } from 'bun:test'
import {
    mountKeys,
    rowKey,
    rowsEqual,
    reconcileRows,
    reconcileViewResult,
} from './reconcileRows'
import type {
    Row,
    ViewResult,
    ResultGroup,
} from '../../../core/src/bases/types'

function fm(path: string, extra: Record<string, unknown> = {}) {
    const slash = path.lastIndexOf('/')
    const name = (slash >= 0 ? path.slice(slash + 1) : path).replace(
        /\.md$/,
        '',
    )
    return {
        name,
        basename: name,
        path,
        folder: '',
        ext: 'md',
        size: 0,
        ctime: 0,
        mtime: 0,
        tags: [],
        links: [],
        ...extra,
    }
}

// A task row: note carries line + status + raw (what isTaskRow / taskToRow produce). The
// description defaults to "x"; pass one to build distinct (or deliberately colliding) tasks.
function taskRow(
    path: string,
    line: number,
    status: string,
    statusChar = ' ',
    description = 'x',
): Row {
    return {
        file: fm(path),
        note: {
            line,
            status,
            statusChar,
            raw: `- [${statusChar}] ${description}`,
            description,
        },
        formula: {},
    }
}
// A note row: keyed by path.
function noteRow(path: string, note: Record<string, unknown> = {}): Row {
    return { file: fm(path), note, formula: {} }
}
// An inline base row: one of several rows stored in ONE base file's own table. Every such row
// shares the base's single synthetic file path (see core/src/bases/types.ts syntheticBaseFile),
// so rowKey collapses them all into ONE bucket — position + content is the only thing that
// distinguishes them, exactly like tasks sharing a note.
function baseRow(
    path: string,
    index: number,
    note: Record<string, unknown>,
): Row {
    return { file: fm(path), note, formula: {}, index }
}

function group(key: string, rows: Row[]): ResultGroup {
    return { key, rows }
}
function result(groups: ResultGroup[]): ViewResult {
    return {
        view: { type: 'list', name: 'List' } as ViewResult['view'],
        columns: ['file.name'],
        groups,
        summaries: {},
    }
}

describe('rowKey', () => {
    test('task rows key by path+description (line-independent), note rows by path', () => {
        // A task's line is volatile (completing one renumbers its siblings), so the key must NOT
        // include it — same description at different lines yields the SAME key.
        expect(rowKey(taskRow('a.md', 3, 'todo', ' ', 'Clean fridge'))).toBe(
            'a.md Clean fridge',
        )
        expect(rowKey(taskRow('a.md', 9, 'todo', ' ', 'Clean fridge'))).toBe(
            'a.md Clean fridge',
        )
        expect(rowKey(noteRow('a.md'))).toBe('a.md')
    })
})

describe('rowsEqual', () => {
    test('identical rows are equal; a flipped status char is not', () => {
        expect(
            rowsEqual(
                taskRow('a.md', 1, 'todo', ' '),
                taskRow('a.md', 1, 'todo', ' '),
            ),
        ).toBe(true)
        expect(
            rowsEqual(
                taskRow('a.md', 1, 'todo', ' '),
                taskRow('a.md', 1, 'done', 'x'),
            ),
        ).toBe(false)
    })
    test('a line-only change does NOT break equality (line is volatile — sinking a done task renumbers siblings)', () => {
        // "Clean fridge" shifting from line 3 to line 2 (because the task above it was completed
        // and sunk) is the SAME task — it must keep its identity, not remount.
        expect(
            rowsEqual(
                taskRow('a.md', 3, 'todo', ' ', 'Clean fridge'),
                taskRow('a.md', 2, 'todo', ' ', 'Clean fridge'),
            ),
        ).toBe(true)
    })
    test('an mtime-only change does NOT break equality (volatile stat; body freshness is separate)', () => {
        // A body edit bumps mtime but the card keeps identity + updates in place via BodyCard's
        // SSE self-refresh — so a task toggle inside a card doesn't remount/flicker the card.
        expect(
            rowsEqual(noteRow('a.md'), {
                file: fm('a.md', { mtime: 5, size: 9 }),
                note: {},
                formula: {},
            }),
        ).toBe(true)
    })
    test('a tag/link/frontmatter/formula change DOES break equality', () => {
        expect(
            rowsEqual(noteRow('a.md'), {
                file: fm('a.md', { tags: ['x'] }),
                note: {},
                formula: {},
            }),
        ).toBe(false)
        expect(
            rowsEqual(
                noteRow('a.md', { status: 'todo' }),
                noteRow('a.md', { status: 'done' }),
            ),
        ).toBe(false)
        expect(
            rowsEqual(
                { file: fm('a.md'), note: {}, formula: { score: 1 } },
                { file: fm('a.md'), note: {}, formula: { score: 2 } },
            ),
        ).toBe(false)
    })
})

describe('linkFix rows', () => {
    const lf = (extra: Record<string, unknown> = {}): Row =>
        ({
            file: fm('a.md'),
            note: {},
            formula: {},
            linkFix: { id: 'x', problem: 'broken link', target: 'K', ...extra },
        }) as unknown as Row
    test('rowsEqual sees a changed linkFix flag', () => {
        expect(rowsEqual(lf(), lf({ tried: true }))).toBe(false)
        expect(rowsEqual(lf({ noAi: true }), lf())).toBe(false)
        expect(rowsEqual(lf({ tried: true }), lf({ tried: true }))).toBe(true)
    })
    test('reconcileRows returns the new row when only tried changed', () => {
        const prev = [lf()]
        const next = [lf({ tried: true })]
        expect(reconcileRows(prev, next)[0]).toBe(next[0])
    })
})

describe('reconcileRows', () => {
    test('unchanged list returns the SAME array reference', () => {
        const prev = [taskRow('a.md', 1, 'todo'), taskRow('b.md', 2, 'todo')]
        const next = [taskRow('a.md', 1, 'todo'), taskRow('b.md', 2, 'todo')]
        expect(reconcileRows(prev, next)).toBe(prev)
    })

    test("a single changed row reuses every OTHER row's identity", () => {
        const a = taskRow('a.md', 1, 'todo', ' ')
        const b = taskRow('b.md', 2, 'todo', ' ')
        const prev = [a, b]
        const next = [
            taskRow('a.md', 1, 'todo', ' '),
            taskRow('b.md', 2, 'done', 'x'),
        ]
        const out = reconcileRows(prev, next)
        expect(out).not.toBe(prev) // changed → new array
        expect(out[0]).toBe(a) // unchanged row keeps its reference (no remount)
        expect(out[1]).toBe(next[1]) // changed row takes the fresh reference
    })

    test('a removed row drops out, survivors keep identity', () => {
        const a = taskRow('a.md', 1, 'todo')
        const b = taskRow('b.md', 2, 'todo')
        const out = reconcileRows([a, b], [taskRow('a.md', 1, 'todo')])
        expect(out.length).toBe(1)
        expect(out[0]).toBe(a)
    })

    test('no previous rows → returns next verbatim', () => {
        const next = [taskRow('a.md', 1, 'todo')]
        expect(reconcileRows(undefined, next)).toBe(next)
        expect(reconcileRows([], next)).toBe(next)
    })

    test('completing+sinking a task renumbers survivors but they KEEP identity (the reload-on-check bug)', () => {
        // Before: three not-done tasks at lines 2,3,4. Checking line 2 sinks it to the bottom and
        // renumbers the survivors up to 2,3 — and it leaves a `not done` list entirely. With a
        // `path:line` key + line-sensitive equality the survivors would all remount (the flash);
        // with description keys + line-independent equality they keep their references.
        const clean = taskRow('B.md', 3, 'todo', ' ', 'Clean fridge')
        const santaroga = taskRow('B.md', 4, 'todo', ' ', 'Santaroga')
        const prev = [
            taskRow('B.md', 2, 'todo', ' ', 'Time block'),
            clean,
            santaroga,
        ]
        const next = [
            taskRow('B.md', 2, 'todo', ' ', 'Clean fridge'),
            taskRow('B.md', 3, 'todo', ' ', 'Santaroga'),
        ]
        const out = reconcileRows(prev, next)
        expect(out.length).toBe(2)
        expect(out[0]).toBe(clean) // survived line 3→2 without remounting
        expect(out[1]).toBe(santaroga) // survived line 4→3 without remounting
        // …and the reused objects carry the FRESH line, so a follow-up toggle hits the right source
        // row (reusing the reference must not leave a stale line behind).
        expect((out[0].note as { line: number }).line).toBe(2)
        expect((out[1].note as { line: number }).line).toBe(3)
    })

    test('a removed inline-base row does not leave survivors carrying a STALE index (write-back corruption)', () => {
        // Three rows of ONE inline base's own table, all sharing the same synthetic file path —
        // so rowKey buckets them together and reconcileRows matches by content + position, not
        // by any per-row unique key (mirrors how tasks in one note collide on rowKey). Deleting
        // the first (A) shifts B and C up by one; B and C are otherwise byte-identical to their
        // prior selves, so rowsEqual reuses their old object references — and those reused
        // objects must not keep carrying their OLD index, or a write-back after this reconcile
        // (rowUpdate/rowDelete addresses a row by index) lands on the wrong row.
        const a = baseRow('Board.md', 0, { a: 'A' })
        const b = baseRow('Board.md', 1, { a: 'B' })
        const c = baseRow('Board.md', 2, { a: 'C' })
        const prev = [a, b, c]
        const next = [
            baseRow('Board.md', 0, { a: 'B' }), // B shifted from index 1 -> 0
            baseRow('Board.md', 1, { a: 'C' }), // C shifted from index 2 -> 1
        ]
        const out = reconcileRows(prev, next)
        expect(out.length).toBe(2)
        expect(out[0]).toBe(b) // reused reference (no remount)
        expect(out[1]).toBe(c)
        // …and the reused objects carry the FRESH index, so a follow-up write-back
        // (rowUpdate/rowDelete by index) targets the row that's actually at that position now.
        expect(out[0].index).toBe(0)
        expect(out[1].index).toBe(1)
    })

    test('a reused row carries the FRESH derived record, not a stale one (write-back corruption)', () => {
        // Same category as the stale-index case above, one handle over. `Row.derived` says which
        // note.* keys normalizeStoredTaskRow FILLED IN, and a write strips exactly those — so a
        // stale record makes the write strip a column the user actually stores.
        //
        // The reachable shape: a stored column whose value EQUALS the fill it would otherwise
        // receive. A user's own `priority: none` normalizes to the same note as no priority
        // column at all, so rowsEqual (file + note-minus-line + formula) says equal and the prior
        // object is reused — while the two records differ, because one filled `priority` and the
        // other read it. Measured end to end before this refresh existed: writing from the
        // reconciled row emitted {description, status, statusChar, done} and writing from the
        // fresh row emitted the same plus `priority: none`, i.e. the user's column silently gone.
        const note = () => ({
            description: 'x',
            status: 'todo',
            statusChar: ' ',
            priority: 'none',
            tags: [],
            resolved: false,
            recurring: false,
        })
        const prevRow: Row = {
            file: fm('Board.md'),
            note: note(),
            formula: {},
            index: 0,
            // the pass that ran before the user typed `priority: none` FILLED it
            derived: ['priority', 'tags', 'resolved', 'placed', 'recurring'],
        }
        const nextRow: Row = {
            file: fm('Board.md'),
            note: note(),
            formula: {},
            index: 0,
            // the fresh pass READ it, so it is not the normalizer's to strip
            derived: ['tags', 'resolved', 'placed', 'recurring'],
        }
        expect(rowsEqual(prevRow, nextRow)).toBe(true) // the precondition for reuse
        const out = reconcileRows([prevRow], [nextRow])
        expect(out[0]).toBe(prevRow) // reused reference — no remount, which is the point
        expect(out[0].derived).toEqual(nextRow.derived!)
    })

    test('the derived record is NOT part of row identity', () => {
        // Adding it to rowsEqual would give the row a fresh identity and remount it — exactly
        // the flicker rowsEqual exists to prevent. It is a volatile handle, refreshed in place.
        const a: Row = {
            file: fm('Board.md'),
            note: { description: 'x' },
            formula: {},
            index: 0,
            derived: ['statusChar'],
        }
        const b: Row = { ...a, derived: ['statusChar', 'priority'] }
        expect(rowsEqual(a, b)).toBe(true)
    })

    test('duplicate descriptions in one note map to DISTINCT prior objects (no shared identity)', () => {
        // Two tasks with the same text collide on key; bucket matching must hand each a distinct
        // prior reference rather than collapsing both onto one (which would drop a row in <For>).
        const a1 = taskRow('a.md', 1, 'todo', ' ', 'dup')
        const a2 = taskRow('a.md', 2, 'todo', ' ', 'dup')
        const changed = taskRow('a.md', 3, 'todo', ' ', 'other')
        const prev = [a1, a2, changed]
        // `changed` edited → forces the mapped (non-fast-path) branch so we exercise bucket matching.
        const next = [
            taskRow('a.md', 1, 'todo', ' ', 'dup'),
            taskRow('a.md', 2, 'todo', ' ', 'dup'),
            taskRow('a.md', 3, 'todo', ' ', 'other!'),
        ]
        const out = reconcileRows(prev, next)
        expect(out[0]).toBe(a1)
        expect(out[1]).toBe(a2)
        expect(out[0]).not.toBe(out[1]) // not collapsed onto a single shared reference
        expect(out[2]).toBe(next[2]) // genuinely changed row takes the fresh reference
    })
})

describe('reconcileViewResult', () => {
    test("a status change in one group preserves the other group's object + rows", () => {
        const g1rows = [taskRow('a.md', 1, 'todo')]
        const g2a = taskRow('b.md', 2, 'todo', ' ')
        const prev = result([group('🔥', g1rows), group('🌊', [g2a])])

        const next = result([
            group('🔥', [taskRow('a.md', 1, 'todo')]), // unchanged
            group('🌊', [taskRow('b.md', 2, 'done', 'x')]), // changed
        ])
        const out = reconcileViewResult(prev, next)

        expect(out.groups[0]).toBe(prev.groups[0]) // untouched group reused wholesale
        expect(out.groups[1]).not.toBe(prev.groups[1]) // changed group is fresh
    })

    test('no previous result → returns next verbatim', () => {
        const next = result([group('', [taskRow('a.md', 1, 'todo')])])
        expect(reconcileViewResult(undefined, next)).toBe(next)
    })
})

describe('mountKeys', () => {
    const stored = (index: number, tags: string[]): Row => ({
        file: fm('boards/b.md') as Row['file'],
        note: { tags },
        formula: {},
        index,
    })
    test('stored rows in one base body get distinct keys from their own index', () => {
        const keys = mountKeys([stored(0, ['a']), stored(1, ['b'])])
        expect(new Set(keys).size).toBe(2)
    })
    test('an edited row keeps its key, so its cells are not remounted', () => {
        const before = mountKeys([stored(0, ['a']), stored(1, ['b'])])
        const after = mountKeys([stored(0, ['a', 'c']), stored(1, ['b'])])
        expect(after).toEqual(before)
    })
    test('a re-sort moves each key with its row', () => {
        const [k0, k1] = mountKeys([stored(0, ['a']), stored(1, ['b'])])
        expect(mountKeys([stored(1, ['b']), stored(0, ['a'])])).toEqual([
            k1,
            k0,
        ])
    })
    test('rows sharing a key get an occurrence suffix instead of a duplicate', () => {
        const note = {
            file: fm('n.md') as Row['file'],
            note: {},
            formula: {},
        } as Row
        const keys = mountKeys([note, { ...note }])
        expect(keys[0]).not.toBe(keys[1])
    })
})
