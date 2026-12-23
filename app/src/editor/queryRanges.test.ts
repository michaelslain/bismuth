import { describe, expect, test } from 'bun:test'
import { EditorState } from '@codemirror/state'
import { fenceRanges, queryRanges } from './queryRanges'

const stateOf = (doc: string) => EditorState.create({ doc })

describe('fenceRanges', () => {
    test('a fence nested in a longer or different fence stays literal', () => {
        for (const mark of ['````markdown', '~~~']) {
            const end = mark.startsWith('~') ? '~~~' : '````'
            const doc = [mark, '```query', 'view: list', '```', end].join('\n')
            expect(queryRanges(stateOf(doc))).toEqual([])
        }
    })

    test('a real fence after an example is found, with its body', () => {
        const real = '```query\nview: list\n```'
        const doc = `\`\`\`\`\n${real}\n\`\`\`\`\n\n${real}`
        const found = queryRanges(stateOf(doc))
        expect(found).toHaveLength(1)
        expect(found[0]!.from).toBe(doc.lastIndexOf(real))
        expect(doc.slice(found[0]!.from, found[0]!.to)).toBe(real)
        expect(found[0]!.body).toBe('view: list')
        expect(doc.slice(found[0]!.bodyFrom)).toStartWith('view: list')
    })

    test('unclosed fences and fences with no body line are not blocks', () => {
        expect(fenceRanges(stateOf('```graph\na -> b'), 'graph')).toEqual([])
        expect(fenceRanges(stateOf('```graph\n```'), 'graph')).toEqual([])
        expect(fenceRanges(stateOf('```graph\n\n```'), 'graph')).toHaveLength(1)
    })
})
