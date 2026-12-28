import { describe, expect, test } from 'bun:test'
import { AUTO_CATEGORY_TOKENS } from './categoryColor'
import {
    taskCategoryColors,
    taskCategoryName,
    taskCategoryNames,
} from './taskCategory'
import { EMPTY_FILE, type Row } from '../../../core/src/bases/types'

function row(
    note: Record<string, unknown>,
    fileName = 'tasks',
): Row {
    return {
        file: { ...EMPTY_FILE, name: fileName, basename: fileName, path: `${fileName}.md` },
        note,
        formula: {},
    }
}

describe('taskCategoryName', () => {
    test('an explicit categoryField wins when it is a non-empty string', () => {
        const r = row({ line: 3, category: 'ignored', urgency: 'work' })
        expect(taskCategoryName(r, 'urgency')).toBe('work')
    })

    test('categoryField set but blank falls through to the scanned-row rule', () => {
        const r = row({ line: 3, urgency: '   ' }, 'inbox')
        expect(taskCategoryName(r, 'urgency')).toBe('inbox')
    })

    test('categoryField set but absent falls through to the scanned-row rule', () => {
        const r = row({ line: 3 }, 'inbox')
        expect(taskCategoryName(r, 'urgency')).toBe('inbox')
    })

    test('no categoryField, a scanned row (numeric note.line) uses the source note basename', () => {
        const r = row({ line: 7, category: 'ignored-too' }, 'groceries')
        expect(taskCategoryName(r)).toBe('groceries')
    })

    test('no categoryField, not scanned, falls back to note.category', () => {
        const r = row({ category: 'billing' })
        expect(taskCategoryName(r)).toBe('billing')
    })

    test('no categoryField, not scanned, blank note.category yields undefined', () => {
        const r = row({ category: '' })
        expect(taskCategoryName(r)).toBeUndefined()
    })

    test('nothing resolves → undefined', () => {
        const r = row({})
        expect(taskCategoryName(r)).toBeUndefined()
    })

    test('a self-owned row (no note.line) never falls back to file.name', () => {
        // No `line` at all → not scanned. Only note.category can supply a name.
        const r = row({}, 'should-not-appear')
        expect(taskCategoryName(r)).toBeUndefined()
    })
})

describe('taskCategoryNames', () => {
    test('distinct names in first-seen order, deduped', () => {
        const rows = [
            row({ line: 1 }, 'b'),
            row({ line: 2 }, 'a'),
            row({ line: 3 }, 'b'),
            row({ category: 'c' }),
        ]
        expect(taskCategoryNames(rows)).toEqual(['b', 'a', 'c'])
    })

    test('rows that resolve to no category are skipped, not inserted as undefined', () => {
        const rows = [row({}), row({ line: 1 }, 'x')]
        expect(taskCategoryNames(rows)).toEqual(['x'])
    })

    test('an explicit categoryField is honoured for every row', () => {
        const rows = [
            row({ line: 1, urgency: 'work' }, 'a'),
            row({ line: 2, urgency: 'home' }, 'b'),
        ]
        expect(taskCategoryNames(rows, 'urgency')).toEqual(['work', 'home'])
    })
})

describe('taskCategoryColors', () => {
    test('a declared colour wins over the auto-assigned one', () => {
        const colors = taskCategoryColors(['work'], [{ name: 'work', color: 'rose' }])
        expect(colors.get('work')).toBe('var(--rose)')
    })

    test('a declared colour tolerates a raw CSS value, not just a token', () => {
        const colors = taskCategoryColors(['work'], [{ name: 'work', color: '#e5484d' }])
        expect(colors.get('work')).toBe('#e5484d')
    })

    test('a name absent from declared still gets a colour', () => {
        const colors = taskCategoryColors(['home'], [{ name: 'work', color: 'rose' }])
        expect(colors.get('home')).toBe('var(--blue)')
        expect(colors.has('home')).toBe(true)
    })

    test('undefined declared list still colours everything via auto-assignment', () => {
        const colors = taskCategoryColors(['a', 'b'], undefined)
        expect(colors.get('a')).toBe('var(--blue)')
        expect(colors.get('b')).toBe('var(--violet)')
    })

    test('a declared teal paints green, and no auto category is given green beside it', () => {
        const colors = taskCategoryColors(['t', 'a', 'b', 'c', 'd'], [{ name: 't', color: 'teal' }])
        expect(colors.get('t')).toBe('var(--green)')
        expect(new Set(colors.values()).size).toBe(5)
    })

    test('every requested name is present in the map', () => {
        const names = ['a', 'b', 'c']
        const colors = taskCategoryColors(names, [{ name: 'b', color: 'teal' }])
        for (const n of names) expect(colors.has(n)).toBe(true)
    })

    // The user's actual request ("sources should show up as categories, so they should have
    // different colors") failed in production because a plain hash collides freely — nothing
    // enforced "the first N get N distinct swatches". `colors.size > 1` would NOT have caught
    // that: six categories landing on three colours still has size > 1. This asserts the
    // stronger, real property.
    test('N distinct undeclared names, for N up to the auto-token count, get N DISTINCT '
        + 'colours — not just more than one', () => {
        for (let n = 1; n <= AUTO_CATEGORY_TOKENS.length; n++) {
            const names = Array.from({ length: n }, (_, i) => `category-${i}`)
            const colors = taskCategoryColors(names, undefined)
            expect(colors.size).toBe(n)
            expect(new Set(colors.values()).size).toBe(n)
        }
    })

    test('specific real-world case from the design finding: six category names get all five '
        + 'hues, not three', () => {
        const names = ['Work', 'Personal', 'Health', 'Errands', 'Reading', 'Ideas']
        const colors = taskCategoryColors(names, undefined)
        expect(new Set(colors.values()).size).toBe(AUTO_CATEGORY_TOKENS.length)
    })

    test('beyond the auto-token count, duplicates are unavoidable but every earlier name '
        + 'keeps its own distinct colour', () => {
        const names = Array.from(
            { length: AUTO_CATEGORY_TOKENS.length + 2 },
            (_, i) => `category-${i}`,
        )
        const colors = taskCategoryColors(names, undefined)
        const firstBatch = names.slice(0, AUTO_CATEGORY_TOKENS.length)
        const firstColors = firstBatch.map(n => colors.get(n))
        expect(new Set(firstColors).size).toBe(AUTO_CATEGORY_TOKENS.length)
    })

    test('a declared colour never collides with an auto-assigned sibling — auto names probe '
        + 'around the declared set too', () => {
        // The real-world shape: the user pins ONE category in the settings modal. Every other
        // name must still get a colour of its own, INCLUDING against the pinned one.
        const names = ['Work', 'Personal', 'Health', 'Errands', 'Reading', 'Ideas']
        const colors = taskCategoryColors(names, [{ name: 'Work', color: 'gold' }])
        expect(new Set(colors.values()).size).toBe(AUTO_CATEGORY_TOKENS.length)
        expect(colors.get('Work')).toBe('var(--gold)')
    })

    test('stability: the same name, with the same set of names around it, resolves to the '
        + 'same token across separate calls', () => {
        const names = ['Work', 'Personal', 'Health', 'Errands', 'Reading', 'Ideas']
        const first = taskCategoryColors(names, undefined)
        const second = taskCategoryColors(names, undefined)
        for (const n of names) expect(first.get(n)).toBe(second.get(n))
    })
})
