// app/src/editor/titleHeading.test.ts
import { test, expect } from 'bun:test'
import { firstHeading, headingRepeatingTitle, showsTitle } from './titleHeading'

const firstHeadingText = (doc: string) => firstHeading(doc)?.text ?? null
const headingRepeatsTitle = (doc: string, title: string) => !!headingRepeatingTitle(doc, title)

test('a first line `# <title>` repeats the title', () => {
    expect(headingRepeatsTitle('# Groceries\n\n- milk', 'Groceries')).toBe(true)
})

test('case, spacing and a closing hash run are ignored', () => {
    expect(headingRepeatsTitle('#   groceries  ##\nx', 'Groceries')).toBe(true)
    expect(headingRepeatsTitle('# Week  12 plan', 'week 12 plan')).toBe(true)
})

test('frontmatter and blank lines before the heading are skipped', () => {
    const doc = '---\ntags: [a]\n---\n\n\n# Groceries\nbody'
    expect(firstHeadingText(doc)).toBe('Groceries')
    expect(headingRepeatsTitle(doc, 'Groceries')).toBe(true)
})

test('a different heading, a lower level or prose first does not repeat it', () => {
    expect(headingRepeatsTitle('# Shopping\n', 'Groceries')).toBe(false)
    expect(headingRepeatsTitle('## Groceries\n', 'Groceries')).toBe(false)
    expect(headingRepeatsTitle('milk\n# Groceries\n', 'Groceries')).toBe(false)
    expect(headingRepeatsTitle('#Groceries\n', 'Groceries')).toBe(false)
})

test('an empty note or an unclosed frontmatter has no heading', () => {
    expect(firstHeadingText('')).toBeNull()
    expect(firstHeadingText('---\ntags: a\n# Groceries')).toBeNull()
})

test('it says where the heading stands, and whether properties are above it', () => {
    const doc = '---\ntags: [a]\n---\n\n# Groceries #\nbody'
    const h = firstHeading(doc)!
    expect(doc.slice(h.from, h.to)).toBe('# Groceries #')
    expect(h.underProperties).toBe(true)
    expect(firstHeading('\n# Groceries')).toMatchObject({ from: 1, to: 12, underProperties: false })
})

test('the title is drawn unless a note with no properties opens with it', () => {
    expect(showsTitle(headingRepeatingTitle('# Groceries\n- milk\n', 'Groceries'))).toBe(false)
    expect(showsTitle(headingRepeatingTitle('---\ntags: [food]\n---\n# Groceries\n', 'Groceries'))).toBe(true)
    expect(showsTitle(headingRepeatingTitle('- milk\n', 'Groceries'))).toBe(true)
})
