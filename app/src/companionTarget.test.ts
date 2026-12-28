// A companion note opens as its file, by `bismuth app open` and `bismuth app split` alike.
import { test, expect } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { companionTarget } from './companionTarget'

const tree = [
    { kind: 'file', path: 'a/photo.png' },
    { kind: 'file', path: 'doc.pdf' },
    { kind: 'file', path: 'notes.md' },
]

test('a companion opens its file; a plain note and an orphan companion stay', () => {
    expect(companionTarget('a/photo.png.md', tree)).toBe('a/photo.png')
    expect(companionTarget('doc.pdf.md', tree)).toBe('doc.pdf')
    expect(companionTarget('notes.md', tree)).toBe('notes.md')
    expect(companionTarget('gone.png.md', tree)).toBe('gone.png.md')
})

// The handlers live inside <App>, so their wiring is read from the source.
test('the app-control open and split handlers both use and report the resolved file', () => {
    const src = readFileSync(join(import.meta.dir, 'App.tsx'), 'utf8')
    const open = src.slice(src.indexOf('openTab: ({ content'), src.indexOf('closeTab: ({ tabId'))
    const split = src.slice(src.indexOf('splitPane: ({ content'))
    expect(open).toContain('resolveCompanionTarget(id)')
    expect(open).not.toContain('opened: id')
    expect(split).toContain('const id = resolveCompanionTarget(legacyContentId(content))')
})
