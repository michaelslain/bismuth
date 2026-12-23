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

test('a blank line inside the answer\'s fence does not end the card', () => {
    const body = 'How?\n?\nLike this:\n```py\na = 1\n\n\nb = a ** 2 ** 3\nx::y\n?\n```\ndone\n\nQ :: A'
    for (const text of [body, body.replace(/\n/g, '\r\n')]) {
        const cards = parseCards(text)
        expect(cards.map(c => c.type)).toEqual(['multi-basic', 'single-basic'])
        expect(cards[0].back.replace(/\r/g, '')).toBe('Like this:\n```py\na = 1\n\n\nb = a ** 2 ** 3\nx::y\n?\n```\ndone')
        expect([cards[0].endLine, cards[0].scheduleLine, cards[1].startLine]).toEqual([11, -1, 13])
    }
})

test('an answer whose fence never closes still ends at the blank line', () => {
    const [card] = parseCards('Q\n?\n```\na\n\nb\n')
    expect(card.endLine).toBe(3)
})

test('a schedule written into the answer\'s fence is read, and is not part of the answer', () => {
    const [card] = parseCards('Q\n?\n```\na\n<!--SR:!2026-01-01,3,250-->\n\nb\n```\n')
    expect([card.scheduling.length, card.scheduleLine, card.endLine]).toEqual([1, 4, 7])
    expect(card.back).toBe('```\na\n\nb\n```')
})

test('text below the answer fence, bold included, is answer, and its schedule is the last line', () => {
    const [card, ...more] = parseCards('Q\n?\n```\na\n\nb\n```\nthis is **key**\n<!--SR:!2026-01-01,3,250-->')
    expect(more).toEqual([])
    expect([card.type, card.scheduling.length]).toEqual(['multi-basic', 1])
    expect(card.back).toContain('this is **key**')
})

test('a ? with no front above it swallows no card below its fence', () => {
    const cards = parseCards('?\n```\na\n\nb\n```\nX :: Y <!--SR:!2026-01-01,3,250-->')
    expect(cards.map(c => c.front)).toContain('X')
})

test('a fence left open does not run on into the next card', () => {
    const cards = parseCards('Q\n?\n```js\na\n\nQ2\n?\n```js\nb\n```\n<!--SR:!2026-01-01,3,250-->')
    expect(cards[0].front).toBe('Q')
    expect(cards[0].scheduling).toEqual([])
})

test('a line with :: in it below the answer fence is answer text, and the schedule under it is the card above\'s', () => {
    for (const line of ['The `String :: new` call', 'Uses std::vector internally', 'Note :: see above']) {
        const cards = parseCards(`Q\n?\n\`\`\`\na\n\nb\n\`\`\`\n${line}\n<!--SR:!2026-01-01,3,250-->`)
        expect(cards.map(c => c.scheduling.length)).toEqual([1])
        expect(cards[0].back).toContain(line)
    }
    expect(parseCards('Q\n?\n```\na\n\nb\n```\nUses std::vector internally')).toHaveLength(1)
    expect(parseCards('Q\n?\n```\na\n\nb\n```\nX :: Y').map(c => c.front)).toEqual(['Q', 'X'])
})

test('a fence that shows another fence opening stays one answer', () => {
    const cards = parseCards('Q\n?\n```md\na\n\n```js\n```\n<!--SR:!2026-01-01,3,250-->')
    expect(cards.map(c => c.scheduling.length)).toEqual([1])
})

test('code after a schedule inside the fence keeps its indentation', () => {
    const [card] = parseCards('Q\n?\n```\na\n<!--SR:!2026-01-01,3,250-->     return x\n\nb\n```')
    expect(card.back).toBe('```\na\n    return x\n\nb\n```')
})

const code = (...lines: string[]) => ['```', ...lines, '```'].join('\n')

test('a ? or ?? line inside a fence is code, not the card\'s separator', () => {
    const read = (md: string) => parseCards(md).map(c => [c.type, c.front, c.back])
    expect(read(`Q\n?\n${code('a', '??', 'b')}`)).toEqual([['multi-basic', 'Q', code('a', '??', 'b')]])
    expect(read(`Q\n??\n${code('a', '?', 'b')}`)).toEqual([['multi-reversed', 'Q', code('a', '?', 'b')]])
    expect(read(`${code('x', '?', 'y')}\n?\nA`)).toEqual([['multi-basic', code('x', '?', 'y'), 'A']])
    expect(read(`Q :: A\n${code('?')}`)).toEqual([['single-basic', 'Q', 'A']])
})

test('a ?? in the code below a schedule written into the fence stays code', () => {
    const [card] = parseCards('Q\n?\n```\na\n<!--SR:!2026-01-01,3,250-->\n\n??\nb\n```')
    expect([card.type, card.front, card.back]).toEqual(['multi-basic', 'Q', code('a', '', '??', 'b')])
    expect(card.scheduling).toHaveLength(1)
})

test('a card whose front leaves a fence open keeps its answer', () => {
    const [card] = parseCards('Q\n```\na\n?\nA')
    expect([card.type, card.back]).toEqual(['multi-basic', 'A'])
})

test('a one-line card straight under an answer\'s fence is a card of its own', () => {
    const answer = `Q\n?\n${code('a')}`
    for (const sr of ['', '\n<!--SR:!2026-01-01,3,250-->']) {
        const cards = parseCards(`${answer}${sr}\nX :: Y`)
        expect(cards.map(c => [c.front, c.back])).toEqual([['Q', code('a')], ['X', 'Y']])
        expect(cards.map(c => c.scheduling.length)).toEqual([sr ? 1 : 0, 0])
        expect(cards[1].startLine).toBe(sr ? 6 : 5)
    }
    expect(parseCards(`${answer}\nX::Y <!--SR:!2026-01-01,3,250-->`).map(c => c.front)).toEqual(['Q', 'X'])
})

test('a reviewed card keeps its schedule and the text under its fence', () => {
    const answer = `Q\n?\n${code('a')}`
    for (const below of ['Note :: see above', 'Uses std::vector', 'R\n?\nS']) {
        const cards = parseCards(`${answer}\n${below}\n<!--SR:!2026-01-01,3,250-->`)
        expect(cards.map(c => [c.front, c.scheduling.length])).toEqual([['Q', 1]])
        expect(cards[0].back).toContain(below)
    }
})

const SR = '<!--SR:!2026-01-01,3,250-->'
const LATER = '<!--SR:!2026-09-09,3,250-->'
const dues = (md: string) => parseCards(md).map(c => [c.front, c.scheduling.map(s => s.due).join()])

test('an answer that goes on below its fence keeps every line and its schedule', () => {
    const a = `Q\n?\n${code('a')}`
    for (const below of [
        `Note :: see\n${code('b', '', 'c')}`,
        `X :: Y ${SR}`,
        `${SR}\nmore text`,
        `R\n?\n${code('b')}\nX::Y`,
    ])
        expect(dues(`${a}\n${below}\n${LATER}`)).toEqual([['Q', '2026-09-09']])
    const [card, ...rest] = parseCards(`${a}\nOutput :: below\n${code('b')}`)
    expect(rest).toEqual([])
    expect(card.back).toContain('Output :: below')
})

test('a review of the card under a second fence leaves the first card whole', () => {
    const md = `Q\n?\n${code('a')}\nR\n?\n${code('b')}\n${SR}\nX :: Y`
    expect(dues(md)).toEqual([['Q', '2026-01-01'], ['X', '']])
    expect(dues(`${md} ${LATER}`)).toEqual([['Q', '2026-01-01'], ['X', '2026-09-09']])
})

test('many answers with code and no blank line between them parse in linear steps', () => {
    const cards = parseCards(Array(200).fill(`R\n?\n${code('x')}`).join('\n'))
    expect(cards).toHaveLength(1)
})

test('a fence left open in the front, and code again in the answer, stays a card', () => {
    expect(dues(`Q\n\`\`\`js\na\n?\n\`\`\`js\nb\n\`\`\`\n${SR}`)).toEqual([['Q\n```js\na', '2026-01-01']])
})

test('a one-line card with a ? in the code below it stays a card with a schedule under the code', () => {
    expect(dues(`Q :: A\n${code('x', '?', 'y')}\n${SR}`)).toEqual([['Q', '']])
})

test('text added under reviewed cards leaves them and their schedules apart', () => {
    const a = `Q\n?\n${code('a')}`
    for (const added of ['Z::W', 'm **b** n', 'plain']) {
        const both = dues(`${a}\n${SR}\nX :: Y ${LATER}\n${added}`)
        expect(both.slice(0, 2)).toEqual([['Q', '2026-01-01'], ['X', '2026-09-09']])
        expect(dues(`${a}\nX :: Y ${LATER}\n${added}`).slice(0, 2)).toEqual([['Q', ''], ['X', '2026-09-09']])
        expect(dues(`${a}\n${SR}\nX :: Y\n${added}`).slice(0, 2)).toEqual([['Q', '2026-01-01'], ['X', '']])
    }
})

test('a card with its separator after more code keeps its schedule under a reviewed line', () => {
    const md = `Q\n?\n${code('a')}\nX::Y ${SR}\n${code('b', '', 'c')}\n?\nA\n${LATER}`
    expect(dues(md)).toEqual([['Q', '2026-09-09']])
    expect(dues(`Q\n?\n${code('a')}\nX::Y ${SR}\n${code('b', '', 'c')}`)).toEqual([['Q', ''], ['X', '2026-01-01']])
})
