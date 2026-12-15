import { expect, test } from 'bun:test'
import { NOTE_TEMPLATE_GROUPS, NOTE_TEMPLATES } from '../../../core/src/noteTemplates'
import { groupTemplates } from './templateItems'
import { createFreeNote, isTaken, NOTE_TEMPLATE_ITEMS, notePathCandidates } from './noteTemplateItems'

test('every ready-made note template is listed under one of the note headings', () => {
    expect(NOTE_TEMPLATE_ITEMS.map(t => t.id)).toEqual(NOTE_TEMPLATES.map(t => t.id))
    const grouped = groupTemplates(NOTE_TEMPLATE_ITEMS, NOTE_TEMPLATE_GROUPS)
    expect(grouped.map(g => g.group)).toEqual([...NOTE_TEMPLATE_GROUPS])
    expect(NOTE_TEMPLATE_ITEMS.every(t => t.examplePage && t.example && t.uses.length)).toBe(true)
})

test('a new note takes the next free name and never an existing one', () => {
    expect(notePathCandidates('Book', 3)).toEqual(['Book.md', 'Book 2.md', 'Book 3.md'])
})

test('only a taken name counts as taken; a refusal for any other reason does not', () => {
    expect(isTaken(new Error('already exists: Book.md'))).toBe(true)
    expect(isTaken(new Error('forbidden'))).toBe(false)
    expect(isTaken(new Error('not supported on this device'))).toBe(false)
})

test('createFreeNote skips taken names and stops at any other refusal', async () => {
    const taken = new Set(['Book.md', 'Book 2.md'])
    const tried: string[] = []
    const create = async (p: string) => {
        tried.push(p)
        if (taken.has(p)) throw new Error(`already exists: ${p}`)
    }
    expect(await createFreeNote('Book', create)).toBe('Book 3.md')
    expect(tried).toEqual(['Book.md', 'Book 2.md', 'Book 3.md'])

    let calls = 0
    const refuse = async () => {
        calls++
        throw new Error('forbidden')
    }
    await expect(createFreeNote('Book', refuse)).rejects.toThrow('forbidden')
    expect(calls).toBe(1)
})
