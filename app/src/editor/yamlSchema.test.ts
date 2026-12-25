// app/src/editor/yamlSchema.test.ts
import { test, expect } from 'bun:test'
import type { CompletionContext } from '@codemirror/autocomplete'
import { EditorState, type Extension } from '@codemirror/state'
import { columnHostFacet, type ColumnHost } from './columnHost'
import { diagnosticsForFrontmatter, isInFrontmatter } from './yamlSchema'
import type { Schema } from '../../../core/src/schema/types'

const schema: Schema = {
    rating: { type: 'number' },
    status: { type: { kind: 'enum', values: ['todo', 'done'] } },
    tags: { type: { kind: 'list', item: 'string' } },
    source: { type: 'file' },
}

const resolveLink = (target: string) => target === 'Exists'

test('no diagnostics for a valid frontmatter block', () => {
    const doc = '---\nrating: 4\nstatus: done\ntags: a, b\n---\nbody'
    expect(diagnosticsForFrontmatter(doc, schema, resolveLink)).toEqual([])
})

test('empty array when the doc has no frontmatter', () => {
    expect(diagnosticsForFrontmatter('just body', schema, resolveLink)).toEqual(
        [],
    )
})

test('a note with no frontmatter under a schema that requires keys marks its first line', () => {
    const required: Schema = { author: { type: 'string', required: true } }
    const diags = diagnosticsForFrontmatter(
        'Dune\nbody',
        required,
        resolveLink,
    )
    expect(diags).toEqual([
        {
            from: 0,
            to: 4,
            severity: 'error',
            message: 'missing required property: author',
        },
    ])
})

test("type error maps to the offending key's line range", () => {
    const doc = '---\nrating: four\n---\nbody'
    const diags = diagnosticsForFrontmatter(doc, schema, resolveLink)
    expect(diags.length).toBe(1)
    expect(diags[0].severity).toBe('error')
    expect(diags[0].message).toContain('number')
    // line is "rating: four": offsets cover that line's text in the document
    expect(doc.slice(diags[0].from, diags[0].to)).toBe('rating: four')
})

test('unresolved file link is a warning, not an error', () => {
    const doc = '---\nsource: "[[Missing]]"\n---\nbody'
    const diags = diagnosticsForFrontmatter(doc, schema, resolveLink)
    expect(diags.length).toBe(1)
    expect(diags[0].severity).toBe('warning')
})

test('resolved file link produces no diagnostic', () => {
    const doc = '---\nsource: "[[Exists]]"\n---\nbody'
    expect(diagnosticsForFrontmatter(doc, schema, resolveLink)).toEqual([])
})

test('malformed YAML in the frontmatter does not throw (returns [])', () => {
    const doc = '---\nrating: : : oops\n---\nbody'
    expect(() =>
        diagnosticsForFrontmatter(doc, schema, resolveLink),
    ).not.toThrow()
})

test('the cursor between two `---` is in properties in a note, not in a column', () => {
    const at = (extensions: Extension) =>
        ({ state: EditorState.create({ doc: '---\na: 1\n---\n', extensions }), pos: 6 }) as unknown as CompletionContext
    expect(isInFrontmatter(at([]))).toBe(true)
    expect(isInFrontmatter(at(columnHostFacet.of({} as ColumnHost)))).toBe(false)
})
