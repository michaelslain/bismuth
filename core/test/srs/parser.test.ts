import { test, expect } from 'bun:test'
import { parseCards, deckPathsFromTags } from '../../src/srs/parser'

test('single-line basic card', () => {
    const cards = parseCards('Capital of France::Paris')
    expect(cards.length).toBe(1)
    expect(cards[0].type).toBe('single-basic')
    expect(cards[0].front).toBe('Capital of France')
    expect(cards[0].back).toBe('Paris')
    expect(cards[0].subCount).toBe(1)
    expect(cards[0].inlineSchedule).toBe(true)
})

test('single-line reversed card has 2 sub-cards', () => {
    const cards = parseCards('dog:::perro')
    expect(cards.length).toBe(1)
    expect(cards[0].type).toBe('single-reversed')
    expect(cards[0].subCount).toBe(2)
    expect(cards[0].front).toBe('dog')
    expect(cards[0].back).toBe('perro')
})

test('does not treat ::: as ::', () => {
    const cards = parseCards('dog:::perro')
    expect(cards[0].type).toBe('single-reversed')
})

test('multi-line basic card', () => {
    const md = 'What is the mitochondria?\n?\nThe powerhouse of the cell'
    const cards = parseCards(md)
    expect(cards.length).toBe(1)
    expect(cards[0].type).toBe('multi-basic')
    expect(cards[0].front).toBe('What is the mitochondria?')
    expect(cards[0].back).toBe('The powerhouse of the cell')
    expect(cards[0].inlineSchedule).toBe(false)
})

test('multi-line reversed card has 2 sub-cards', () => {
    const md = 'Front line\n??\nBack line'
    const cards = parseCards(md)
    expect(cards[0].type).toBe('multi-reversed')
    expect(cards[0].subCount).toBe(2)
})

test('cloze with highlight, curly, and bold counts deletions', () => {
    const cards = parseCards('The ==sun== is a {{star}} and very **hot**')
    expect(cards.length).toBe(1)
    expect(cards[0].type).toBe('cloze')
    expect(cards[0].subCount).toBe(3)
})

test('blocks separated by blank lines parse independently', () => {
    const md = 'a::b\n\nc::d'
    const cards = parseCards(md)
    expect(cards.length).toBe(2)
})

test('non-card blocks are ignored', () => {
    const md = '# Just a heading\n\nSome prose with no card markers.'
    expect(parseCards(md).length).toBe(0)
})

test('parses existing inline SR comment', () => {
    const cards = parseCards('a::b <!--SR:!2026-06-01,4,270-->')
    expect(cards[0].scheduling).toEqual([
        { due: '2026-06-01', interval: 4, ease: 270 },
    ])
    expect(cards[0].front).toBe('a')
    expect(cards[0].back).toBe('b')
})

test('parses standalone SR comment after multi-line card', () => {
    const md = 'Q\n?\nA\n<!--SR:!2026-06-01,4,270-->'
    const cards = parseCards(md)
    expect(cards[0].scheduling).toEqual([
        { due: '2026-06-01', interval: 4, ease: 270 },
    ])
    expect(cards[0].back).toBe('A')
    expect(cards[0].scheduleLine).toBe(3)
})

test('deckPathsFromTags strips base tag and yields sub-deck path', () => {
    expect(deckPathsFromTags(['flashcards/math/algebra'])).toEqual([
        'math/algebra',
    ])
    expect(deckPathsFromTags(['flashcards'])).toEqual([''])
    expect(deckPathsFromTags(['other', 'flashcards/spanish'])).toEqual([
        'spanish',
    ])
})

test('note without any flashcards tag yields no deck paths', () => {
    expect(deckPathsFromTags(['projects', 'todo'])).toEqual([])
})

test('multi-line basic with no answer is not a card', () => {
    expect(parseCards('Question\n?').length).toBe(0)
})

test('a block that is only an SR comment is not a card', () => {
    expect(parseCards('<!--SR:!2026-06-01,4,270-->').length).toBe(0)
})

test('cloze card exposes clozeText', () => {
    const cards = parseCards('The ==sun== is a star')
    expect(cards[0].clozeText).toBe('The ==sun== is a star')
})

test('a card followed straight by a bullet is still a card', () => {
    const cards = parseCards('Capital of Peru::Lima\n- look up the altitude')
    expect(cards.length).toBe(1)
    expect(cards[0].type).toBe('single-basic')
    expect(cards[0].front).toBe('Capital of Peru')
    expect(cards[0].back).toBe('Lima')
    expect(cards[0].startLine).toBe(0)
})

test('consecutive :: lines in one block are each a card', () => {
    const cards = parseCards('a::1\nb::2\n- note')
    expect(cards.map(c => c.front)).toEqual(['a', 'b'])
    expect(cards.map(c => c.startLine)).toEqual([0, 1])
})

test('a multi-line card keeps its bullet answer', () => {
    const cards = parseCards('Name two primes\n?\n- 2\n- 3')
    expect(cards.length).toBe(1)
    expect(cards[0].type).toBe('multi-basic')
    expect(cards[0].back).toContain('- 3')
})

test('a block opening on anything but a card keeps its old reading', () => {
    expect(parseCards('```cpp\nstd::vector<int> v;\nstd::cout << v[0];\n```')).toEqual([])
    expect(parseCards('Some prose about it\nsee also:: respiration')).toEqual([])
})

test('a multi-line cloze with a :: line and its schedule stays one cloze card', () => {
    const md = 'The ==mitochondria== makes ATP\nsee also:: respiration\n<!--SR:!2026-12-20,4,250-->'
    const cards = parseCards(md)
    expect(cards.length).toBe(1)
    expect(cards[0].type).toBe('cloze')
})

test('a card with bold in it, or a bold bullet under it, stays a basic card', () => {
    const a = parseCards('Capital of France :: **Paris**\n- a bullet note')
    expect(a.length).toBe(1)
    expect(a[0].type).toBe('single-basic')
    const b = parseCards('Q :: A\n- some **bold** note')
    expect(b.map(c => c.type)).toEqual(['single-basic'])
})

const FENCE = ['```cpp', 'int a;', '', 'std::vector<int> v;', 'x = a ** 2 ** b;', '```'].join('\n')

test('a marker inside a fence opened in an earlier block is not a card', () => {
    expect(parseCards(FENCE)).toEqual([])
    expect(parseCards(FENCE.replace(/\n/g, '\r\n'))).toEqual([])
    expect(parseCards('~~~\ncode\n\na::b\n\n==c==\n~~~\n')).toEqual([])
    expect(parseCards('```\ncode\n\nstd::x\n?\nmore\n```\n')).toEqual([])
})

test('a :: line inside a fence under a card is not a card of its own', () => {
    const cards = parseCards('Q :: A\n```\nstd::cout\n```\n')
    expect(cards.map(c => [c.front, c.back])).toEqual([['Q', 'A']])
})

test('text after a carried fence closes is still read, at its own line', () => {
    const cards = parseCards(`${FENCE}\nQ :: A`)
    expect(cards.map(c => [c.front, c.back, c.startLine])).toEqual([['Q', 'A', 6]])
    const [cloze] = parseCards(`${FENCE}\nthe answer is ==42==`)
    expect([cloze.clozeText, cloze.subCount, cloze.startLine]).toEqual(['the answer is ==42==', 1, 6])
})

test('a multi-line card whose front is a fence with a blank line stays a card', () => {
    const [card] = parseCards('```\na::b\n\nc\n```\n?\nanswer\n')
    expect([card.type, card.front, card.back]).toEqual(['multi-basic', 'c\n```', 'answer'])
})

test('a standalone schedule under a carried fence is still read', () => {
    const [card] = parseCards('```\na\n\nb\n```\n==c==\n<!--SR:!2026-01-01,3,250-->\n')
    expect(card.scheduling.length).toBe(1)
    expect(card.inlineSchedule).toBe(false)
})
