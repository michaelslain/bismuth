import { expect, test } from 'bun:test'
import { matchTemplates, orderTemplates, type TemplateItem } from './templateItems'

const item = (id: string, group: string, over: Partial<TemplateItem> = {}): TemplateItem => ({
    id,
    name: id,
    group,
    does: '',
    uses: [],
    example: '',
    ...over,
})
const ITEMS = [
    item('weekly review', 'look back', { does: 'Reads your week.', uses: ['plan monday'] }),
    item('exam prep', 'study', { uses: ['read before a midterm'] }),
    item('loose', 'elsewhere'),
]
const ids = (list: readonly TemplateItem[]) => list.map(t => t.id)

test('a search looks at the name, the heading, the sentence and the uses, for every word', () => {
    expect(ids(matchTemplates(ITEMS, ''))).toEqual(ids(ITEMS))
    expect(ids(matchTemplates(ITEMS, '  EXAM '))).toEqual(['exam prep'])
    expect(ids(matchTemplates(ITEMS, 'study'))).toEqual(['exam prep'])
    expect(ids(matchTemplates(ITEMS, 'monday reads'))).toEqual(['weekly review'])
    expect(ids(matchTemplates(ITEMS, 'monday midterm'))).toEqual([])
})

test('the order follows the given groups, with an unnamed one last and each group in its own order', () => {
    const out = orderTemplates([item('b', 'elsewhere'), ...ITEMS, item('a', 'study')], ['study', 'look back'])
    expect(ids(out)).toEqual(['exam prep', 'a', 'weekly review', 'b', 'loose'])
})
