// app/src/blankDoc.test.ts
import { expect, it } from 'bun:test'
import { createBlankDoc } from './blankDoc'

const run = async (taken: string[], create: (p: string) => Promise<unknown>) => {
    const opened: string[] = []
    const errors: unknown[] = []
    await createBlankDoc('sheet', {
        entries: async () => taken.map(path => ({ path, kind: 'file' as const })),
        create,
        open: p => opened.push(p),
        failed: e => errors.push(e),
    })
    return { opened, errors }
}

it('names a new sheet as the file tree does and opens it', async () => {
    expect((await run([], async () => {})).opened).toEqual(['Untitled.sheet'])
    expect((await run(['Untitled.sheet'], async () => {})).opened).toEqual(['Untitled 1.sheet'])
})

it('reports a failed create and opens nothing', async () => {
    const boom = new Error('disk full')
    const out = await run([], () => Promise.reject(boom))
    expect(out).toEqual({ opened: [], errors: [boom] })
})
