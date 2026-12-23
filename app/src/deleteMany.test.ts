// app/src/deleteMany.test.ts
import { expect, it } from 'bun:test'
import { deleteMany } from './deleteMany'

it('keeps every successful delete when one fails, after all have settled', async () => {
    const settled: string[] = []
    const del = async (p: string) => {
        if (p === 'c.md') throw new Error('not found')
        await Bun.sleep(5)
        settled.push(p)
        return { trashPath: `.trash/${p}` }
    }
    const { entries, failures } = await deleteMany(['a.md', 'c.md', 'dir/b.md'], del)
    expect(settled).toEqual(['a.md', 'dir/b.md'])
    expect(entries).toEqual([
        { trashPath: '.trash/a.md', to: 'a.md', name: 'a.md' },
        { trashPath: '.trash/dir/b.md', to: 'dir/b.md', name: 'b.md' },
    ])
    expect(failures.map(f => f.path)).toEqual(['c.md'])
})
