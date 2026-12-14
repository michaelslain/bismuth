import { afterEach, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseFrontmatter } from '../../src/frontmatter'
import { loadSchemaSet, resolveNoteSchema } from '../../src/schema/namedSchemas'
import { saveClip, saveClipDeps } from '../../src/webClip/saveClip'
import { makeVault } from '../helpers'

const real = { ...saveClipDeps }
afterEach(() => Object.assign(saveClipDeps, real))

test('a saved page has no unknown property', async () => {
    saveClipDeps.fetchPage = async url => ({ html: '<p>x</p>', url })
    saveClipDeps.pageToNote = async () => ({
        title: 'Sage',
        author: 'Ada Fern',
        site: 'Kitchen Garden',
        published: '2026-01-02',
        markdown: 'Text.',
        words: 1,
    })
    const vault = makeVault({})
    const saved = await saveClip(vault, { url: 'https://garden.example/sage' })
    const data = parseFrontmatter(readFileSync(join(vault, saved.path), 'utf8')).data
    const schema = resolveNoteSchema(loadSchemaSet(null), saved.path, data)
    expect(Object.keys(data)).toContain('published')
    expect(Object.keys(data).filter(k => !schema[k])).toEqual([])
})

test('any other note keeps its own author and source, and a declared property wins', () => {
    const set = loadSchemaSet(null)
    expect(resolveNoteSchema(set, 'a.md', { author: ['a', 'b'], source: 'a book' }).author).toBeUndefined()
    const other = { source: 'https://x.example', saved: true }
    expect(resolveNoteSchema(set, 'a.md', other).saved).toBeUndefined()
    const own = loadSchemaSet({ properties: { author: { list: 'string' } } })
    const clip = { source: 'https://x.example', saved: '2026-12-14' }
    expect(resolveNoteSchema(own, 'a.md', clip).author?.type).toEqual({ kind: 'list', item: 'string' })
})
