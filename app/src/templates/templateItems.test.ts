import { expect, test } from 'bun:test'
import { groupTemplates, matchTemplates, stepTemplate, type TemplateItem } from './templateItems'

const item = (id: string, group: string, over: Partial<TemplateItem> = {}): TemplateItem => ({
    id,
    name: id,
    group,
    does: '',
    uses: [],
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

test('groups follow the given order, drop empty ones and keep an unnamed one last', () => {
    const out = groupTemplates(ITEMS, ['study', 'tidy up', 'look back'])
    expect(out.map(g => g.group)).toEqual(['study', 'look back', 'elsewhere'])
})

test('stepping stops at both ends and starts at the first when the picked one is gone', () => {
    expect(stepTemplate(ITEMS, 'weekly review', 1)).toBe('exam prep')
    expect(stepTemplate(ITEMS, 'weekly review', -1)).toBe('weekly review')
    expect(stepTemplate(ITEMS, 'loose', 1)).toBe('loose')
    expect(stepTemplate(ITEMS, 'gone', 1)).toBe('weekly review')
    expect(stepTemplate([], 'gone', 1)).toBeUndefined()
})
