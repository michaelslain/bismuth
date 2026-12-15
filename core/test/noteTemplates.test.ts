import { describe, expect, test } from 'bun:test'
import {
    findNoteTemplate,
    missingNoteTemplates,
    NOTE_TEMPLATE_GROUPS,
    NOTE_TEMPLATES,
} from '../src/noteTemplates'
import { expandTemplate } from '../src/templates'
import { parseFrontmatter } from '../src/frontmatter'

const now = new Date(2026, 11, 14, 10, 0)

describe('ready-made note templates', () => {
    test('ids and names are unique, and names are safe file names', () => {
        expect(new Set(NOTE_TEMPLATES.map(t => t.id)).size).toBe(NOTE_TEMPLATES.length)
        expect(new Set(NOTE_TEMPLATES.map(t => t.name)).size).toBe(NOTE_TEMPLATES.length)
        for (const t of NOTE_TEMPLATES) expect(t.name).toMatch(/^[A-Z][a-z ]+$/)
    })

    for (const t of NOTE_TEMPLATES)
        test(`${t.name} expands fully and places the caret`, () => {
            expect(t.body.split('{{cursor}}').length).toBe(2)
            const { text, cursorOffset } = expandTemplate(t.body, { now, title: 'x' })
            expect(text).not.toContain('{{')
            expect(cursorOffset).toBeGreaterThan(0)
            expect(cursorOffset).toBeLessThan(text.length)
        })

    test('each says what it is for, under a known heading, with an example that has the same sections', () => {
        for (const t of NOTE_TEMPLATES) {
            expect(NOTE_TEMPLATE_GROUPS).toContain(t.group)
            expect(t.uses.length).toBe(3)
            const sections = (md: string) => md.match(/^## .+$/gm) ?? []
            expect(sections(t.body)).toEqual(expect.arrayContaining(sections(t.example)))
            expect(t.example).not.toContain('{{')
        }
    })

    // The editor underlines any property a vault has not declared, so a new note would open marked.
    test('frontmatter holds only tags', () => {
        for (const t of NOTE_TEMPLATES) {
            const { text } = expandTemplate(t.body, { now, title: 'x' })
            const keys = Object.keys(parseFrontmatter(text).data)
            expect(keys.filter(k => k !== 'tags')).toEqual([])
        }
    })
})

describe('names', () => {
    test('found by id, by name in any case, and with a trailing "template"', () => {
        for (const n of ['weekly-review', 'WEEKLY REVIEW', 'Weekly review template'])
            expect(findNoteTemplate(n)?.id).toBe('weekly-review')
        expect(findNoteTemplate('nope')).toBeUndefined()
    })

    test('a vault that has its own Book is not offered another', () => {
        const left = missingNoteTemplates([{ name: 'Book Template' }]).map(t => t.id)
        expect(left).not.toContain('book')
        expect(left.length).toBe(NOTE_TEMPLATES.length - 1)
    })
})
