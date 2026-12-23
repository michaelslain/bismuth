import { expect, it } from 'bun:test'
import { createAtRoot, newItemName, type CreateKind } from './blankDoc'

const run = async (
    kind: CreateKind,
    taken: string[],
    create: (p: string) => Promise<unknown> = async () => {},
    view?: string,
) => {
    const steps: string[] = []
    const errors: unknown[] = []
    await createAtRoot(kind, view, {
        entries: async () => taken.map(path => ({ path, kind: 'file' as const })),
        create: (p, k) => {
            steps.push(`create ${k} ${p}`)
            return create(p)
        },
        fill: async p => steps.push(`fill ${p}`),
        open: p => steps.push(`open ${p}`),
        failed: e => errors.push(e),
    })
    return { steps, errors }
}

it('creates, fills, then opens the item', async () => {
    expect((await run('sheet', ['Untitled.sheet'])).steps).toEqual([
        'create file Untitled 1.sheet',
        'fill Untitled 1.sheet',
        'open Untitled 1.sheet',
    ])
    expect((await run('dir', [])).steps[0]).toBe('create dir New Folder')
})

it('names every kind the way the file tree does', () => {
    const entries = ['Untitled.md', 'Trips/Untitled.md', 'Untitled Calendar.base.jsonl'].map(path => ({
        path,
        kind: 'file' as const,
    }))
    expect(newItemName('file', entries, '')).toBe('Untitled 1.md')
    expect(newItemName('file', entries, 'Trips')).toBe('Untitled 1.md')
    expect(newItemName('dir', entries, 'Trips')).toBe('New Folder')
    expect(newItemName('draw', entries, '')).toBe('Untitled.draw')
    expect(newItemName('base', entries, '')).toBe('Untitled Base.base.jsonl')
    expect(newItemName('base', entries, '', 'calendar')).toBe('Untitled Calendar 1.base.jsonl')
})

it('reports a failed create and opens nothing', async () => {
    const boom = new Error('disk full')
    const out = await run('sheet', [], () => Promise.reject(boom))
    expect(out).toEqual({ steps: ['create file Untitled.sheet'], errors: [boom] })
})
