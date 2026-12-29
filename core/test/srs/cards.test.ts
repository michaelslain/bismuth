import { tempDir } from '../helpers'
import { test, expect } from 'bun:test'
import { writeNote, readNote } from '../../src/files'
import {
    collectCards,
    collectDecks,
    dueCards,
    applyReview,
    noteCards,
} from '../../src/srs/cards'

async function vaultWith(files: Record<string, string>): Promise<string> {
    const dir = tempDir('bismuth-srs-')
    for (const [path, contents] of Object.entries(files)) {
        await writeNote(dir, path, contents)
    }
    return dir
}

const TODAY = '2026-05-27'

test('collectCards finds cards only in notes tagged #flashcards', async () => {
    const vault = await vaultWith({
        'math.md': '#flashcards/math\n\n2+2::4\n\ndog:::perro',
        'notes.md': 'no tag here\n\nshould::not appear',
    })
    const cards = await collectCards(vault)
    expect(cards.length).toBe(3)
    expect(cards.every(c => c.deck === 'math')).toBe(true)
    expect(cards.every(c => c.notePath === 'math.md')).toBe(true)
})

test('reversed sub-cards swap question/answer', async () => {
    const vault = await vaultWith({ 'a.md': '#flashcards\n\ndog:::perro' })
    const cards = await collectCards(vault)
    const fwd = cards.find(c => c.id.endsWith('::0'))!
    const rev = cards.find(c => c.id.endsWith('::1'))!
    expect(fwd.question).toBe('dog')
    expect(fwd.answer).toBe('perro')
    expect(rev.question).toBe('perro')
    expect(rev.answer).toBe('dog')
})

test('new cards are due; future cards are not', async () => {
    const vault = await vaultWith({
        'a.md': '#flashcards\n\nnew::card\n\nscheduled::later <!--SR:!2099-01-01,5,250-->',
    })
    const due = await dueCards(vault, TODAY)
    expect(due.length).toBe(1)
    expect(due[0].question).toBe('new')
})

test('collectDecks aggregates totals and due counts', async () => {
    const vault = await vaultWith({
        'm.md': '#flashcards/math\n\na::b\n\nc::d <!--SR:!2099-01-01,5,250-->',
        's.md': '#flashcards/spanish\n\ndog:::perro',
    })
    const decks = await collectDecks(vault, TODAY)
    const math = decks.find(d => d.name === 'math')!
    const spanish = decks.find(d => d.name === 'spanish')!
    expect(math.total).toBe(2)
    expect(math.due).toBe(1)
    expect(spanish.total).toBe(2)
    expect(spanish.due).toBe(2)
})

test('applyReview writes an inline SR comment to a single-line card', async () => {
    const vault = await vaultWith({ 'a.md': '#flashcards\n\n2+2::4' })
    const cards = await collectCards(vault)
    await applyReview(vault, cards[0].id, 'good', TODAY)
    const text = await readNote(vault, 'a.md')
    expect(text).toContain('2+2::4 <!--SR:!2026-05-29,2,250--><!--FSRS:2.3065,2.1181-->')
})

test('applyReview appends standalone SR comment to a multi-line card', async () => {
    const vault = await vaultWith({ 'a.md': '#flashcards\n\nQ\n?\nA' })
    const cards = await collectCards(vault)
    await applyReview(vault, cards[0].id, 'easy', TODAY)
    const text = await readNote(vault, 'a.md')
    expect(text).toContain('Q\n?\nA\n<!--SR:!2026-06-04,8,250--><!--FSRS:8.2956,1-->')
})

test('applyReview keeps text after the SR comment on a multi-line card', async () => {
    const vault = await vaultWith({
        'a.md': '#flashcards\n\nQ\n?\nA\n<!--SR:!2020-01-01,1,250--> ^block-id',
    })
    const cards = await collectCards(vault)
    await applyReview(vault, cards[0].id, 'good', TODAY)
    const text = await readNote(vault, 'a.md')
    expect(text).toContain(
        'Q\n?\nA\n<!--SR:!2026-06-10,14,250--><!--FSRS:14.4201,8.2029--> ^block-id',
    )
    expect((text.match(/<!--SR:/g) || []).length).toBe(1)
})

test('applyReview updates only the reviewed sub-card of a reversed card', async () => {
    const vault = await vaultWith({ 'a.md': '#flashcards\n\ndog:::perro' })
    const cards = await collectCards(vault)
    const fwd = cards.find(c => c.id.endsWith('::0'))!
    await applyReview(vault, fwd.id, 'good', TODAY)
    const text = await readNote(vault, 'a.md')
    expect(text).toMatch(/<!--SR:!2026-05-29,2,250!/)
})

test('applyReview re-review updates existing comment in place (no duplication)', async () => {
    const vault = await vaultWith({
        'a.md': '#flashcards\n\n2+2::4 <!--SR:!2020-01-01,1,250-->',
    })
    const cards = await collectCards(vault)
    await applyReview(vault, cards[0].id, 'good', TODAY)
    const text = await readNote(vault, 'a.md')
    const matches = text.match(/<!--SR:/g) || []
    expect(matches.length).toBe(1)
    // a 1-day card last seen on 2020-01-01, reviewed 'good' on a late day: FSRS gives 14 days
    expect(text).toContain('<!--SR:!2026-06-10,14,250--><!--FSRS:14.4201,8.2029-->')
})

test('cloze sub-cards hide one deletion each', async () => {
    const vault = await vaultWith({
        'a.md': '#flashcards\n\nThe ==sun== is a {{star}}',
    })
    const cards = await collectCards(vault)
    expect(cards.length).toBe(2)
    const c0 = cards.find(c => c.id.endsWith('::0'))!
    const c1 = cards.find(c => c.id.endsWith('::1'))!
    expect(c0.question).toBe('The [...] is a star')
    expect(c0.answer).toBe('The sun is a star')
    expect(c1.question).toBe('The sun is a [...]')
    expect(c1.answer).toBe('The sun is a star')
})

test('applyReview throws when the expected question no longer matches', async () => {
    const vault = await vaultWith({ 'a.md': '#flashcards\n\n2+2::4' })
    const cards = await collectCards(vault)
    await expect(
        applyReview(
            vault,
            cards[0].id,
            'good',
            TODAY,
            'totally different question',
        ),
    ).rejects.toThrow(/content changed/)
})

test('applyReview succeeds when the expected question matches', async () => {
    const vault = await vaultWith({ 'a.md': '#flashcards\n\n2+2::4' })
    const cards = await collectCards(vault)
    await applyReview(vault, cards[0].id, 'good', TODAY, cards[0].question)
    const text = await readNote(vault, 'a.md')
    expect(text).toContain('<!--SR:!2026-05-29,2,250-->')
})

test('applyReview throws CARD_NOT_FOUND for an out-of-range subIndex', async () => {
    const vault = await vaultWith({ 'a.md': '#flashcards\n\n2+2::4' })
    const cards = await collectCards(vault)
    // Single (non-reversed) card has subCount 1, so subIndex 1 is out of range.
    const badId = cards[0].id.replace(/::0$/, '::1')
    await expect(applyReview(vault, badId, 'good', TODAY)).rejects.toThrow(
        /sub-card not found/,
    )
})

test("applyReview round-trips a notePath containing '::'", async () => {
    const vault = await vaultWith({ 'a::b.md': '#flashcards\n\n2+2::4' })
    const cards = await collectCards(vault)
    expect(cards[0].notePath).toBe('a::b.md')
    // Should not throw CARD_FORMAT_ERROR despite the "::" in the path.
    await applyReview(vault, cards[0].id, 'good', TODAY)
    const text = await readNote(vault, 'a::b.md')
    expect(text).toContain('2+2::4 <!--SR:!2026-05-29,2,250-->')
})

test('noteCards returns all cards in a note regardless of tag or due date', async () => {
    const vault = await vaultWith({
        'untagged.md':
            'Capital::Paris\n\ndone::card <!--SR:!2099-01-01,5,250-->',
    })
    const cards = await noteCards(vault, 'untagged.md')
    expect(cards.length).toBe(2) // both returned: untagged note + one far-future card
    expect(cards.map(c => c.question).sort()).toEqual(['Capital', 'done'])
})

test('noteCards on a note with no card syntax returns empty', async () => {
    const vault = await vaultWith({
        'prose.md': '# Heading\n\nJust some prose.',
    })
    expect(await noteCards(vault, 'prose.md')).toEqual([])
})

test('applyReview writes and re-reads the memory pair in the comment', async () => {
    const vault = await vaultWith({ 'm.md': '#flashcards\n\n2+2::4' })
    const [card] = await dueCards(vault, TODAY)
    await applyReview(vault, card.id, 'good', TODAY)
    const first = await readNote(vault, 'm.md')
    expect(first).toContain('<!--SR:!2026-05-29,2,250--><!--FSRS:2.3065,2.1181-->')
    await applyReview(vault, card.id, 'again', '2026-05-29')
    const second = await readNote(vault, 'm.md')
    expect(second.match(/<!--SR:/g)?.length).toBe(1)
    expect(second.match(/<!--FSRS:/g)?.length).toBe(1)
    expect(second).toMatch(/<!--SR:!\d{4}-\d{2}-\d{2},1,250--><!--FSRS:[\d.]+,[\d.]+-->/)
    const [again] = await collectCards(vault)
    expect(again.question + again.answer).toBe('2+24')
})

test('a card an older app rewrote (FSRS comment before the SR one) reads clean and keeps its schedule', async () => {
    const vault = await vaultWith({
        'm.md': '#flashcards\n\nq::a <!--FSRS:8.2956,1--> <!--SR:!2026-06-16,20,250-->',
        'n.md': '#flashcards\n\nq\n?\na\n<!--SR:!2026-05-09,8,250--><!--FSRS:8.2956,1-->',
    })
    // by due date: the disk lists the two notes in an order of its own
    const cards = (await collectCards(vault)).sort((a, b) => a.due!.localeCompare(b.due!))
    expect(cards.map(c => [c.question, c.answer, c.due, c.interval])).toEqual([
        ['q', 'a', '2026-05-09', 8],
        ['q', 'a', '2026-06-16', 20],
    ])
})

test('a card with only an SR comment keeps its due date until reviewed, then is seeded from its interval', async () => {
    const text = '#flashcards\n\nc::d <!--SR:!2026-06-20,20,250-->'
    const vault = await vaultWith({ 'm.md': text })
    const [card] = await collectCards(vault)
    expect([card.due, card.interval]).toEqual(['2026-06-20', 20])
    expect(await dueCards(vault, TODAY)).toEqual([]) // not due yet
    expect(await readNote(vault, 'm.md')).toBe(text) // reading never rewrites it
    await applyReview(vault, card.id, 'good', '2026-06-20')
    const after = await readNote(vault, 'm.md')
    const stability = Number(/<!--FSRS:([\d.]+),/.exec(after)?.[1])
    expect(stability).toBeGreaterThan(20) // a new card's first review would be 2.3065
})

test('a card with a plain SR comment still parses and is due on its date', async () => {
    const vault = await vaultWith({
        'm.md': '#flashcards\n\nc::d <!--SR:!2026-05-27,5,250-->',
    })
    expect((await dueCards(vault, TODAY)).length).toBe(1)
})

test('applyReview finds a card followed straight by a bullet', async () => {
    const vault = await vaultWith({ 'a.md': '#flashcards\n\n2+2::4\n- carry nothing' })
    const cards = await collectCards(vault)
    expect(cards.length).toBe(1)
    await applyReview(vault, cards[0].id, 'good', TODAY)
    const text = await readNote(vault, 'a.md')
    expect(text).toContain('2+2::4 <!--SR:')
    expect(text).toContain('\n- carry nothing')
})

test('a review writes the schedule after the answer\'s fence, and moves one written inside it', async () => {
    const SR = /<!--SR:[^>]*-->/
    const card = 'Q\n?\n```js\nlet a\n\nlet b\n```'
    const old = card.replace('let a\n', 'let a\n<!--SR:!2026-05-20,3,250-->\n')
    for (const text of [card, old, card.replace('?', '??')]) {
        const vault = await vaultWith({ 'a.md': `#flashcards\n\n${text}\n\nafter\n` })
        for (let i = 0; i < 2; i++) {
            const [c] = await collectCards(vault)
            await applyReview(vault, c.id, 'good', TODAY)
            const note = await readNote(vault, 'a.md')
            const want = text.replace(/<!--SR.*-->\n/, '')
            expect(note.replace(SR, 'SCHEDULE').replace(/<!--FSRS:[^>]*-->/, '').replace(/ +$/gm, '')).toBe(`#flashcards\n\n${want}\nSCHEDULE\n\nafter\n`)
        }
        expect((await collectCards(vault))[0].answer).not.toContain('SR:')
    }
})

test('a review keeps the code that shares a line with a schedule written inside the fence', async () => {
    const vault = await vaultWith({ 'a.md': '#flashcards\n\nQ\n?\n```\na\n<!--SR:!2026-01-01,3,250--> let b\n\nc\n```\n' })
    const [c] = await collectCards(vault)
    expect(c.answer).toBe('```\na\nlet b\n\nc\n```')
    await applyReview(vault, c.id, 'good', TODAY)
    const note = await readNote(vault, 'a.md')
    expect(note).toContain('a\nlet b\n\nc\n```\n<!--SR:')
    expect(note.match(/<!--SR:/g)).toHaveLength(1)
})

test('cards directly below an answer fence keep their own schedules through every review', async () => {
    const fence = '```\na\n<!--SR:!2026-01-01,3,250-->\n\nb\n```'
    for (const below of [
        'X :: Y <!--SR:!2026-02-02,9,250-->\nZ :: W <!--SR:!2026-02-02,9,250-->',
        'The ==x== is <!--SR:!2026-02-02,9,250-->',
        'Q2\n?\nA2\n<!--SR:!2026-02-02,9,250-->',
        'A **bold** card\nin two lines\n<!--SR:!2026-02-02,9,250-->',
    ]) {
        const vault = await vaultWith({ 'a.md': `#flashcards\n\nQ\n?\n${fence}\n${below}\n` })
        const count = (await collectCards(vault)).length
        expect(count).toBe(below.startsWith('X') ? 3 : 2)
        for (let i = 0; i < 2; i++) {
            const [c] = await collectCards(vault)
            expect(c.question).toBe('Q')
            await applyReview(vault, c.id, 'good', TODAY)
            const note = await readNote(vault, 'a.md')
            expect(note).toContain(`\n${below}\n`)
            expect(note).toContain('```\na\n\nb\n```\n<!--SR:')
            expect((await collectCards(vault)).length).toBe(count)
        }
    }
})

test('a comment is no part of a card', async () => {
    const vault = await vaultWith({
        'a.md': '#flashcards\n\nsome ==words==%%is this right?%%\n\nQ %%hm%%:: ==A==%%sure? a::b%%\n\n%%old :: card%%\n\nreal ==cloze== here %%c%%\n',
    })
    expect((await collectCards(vault)).map(c => [c.type, c.question, c.answer])).toEqual([
        ['single-basic', 'Q', 'A'],
        ['cloze', 'real [...] here', 'real cloze here'],
    ])
})

test('a review writes past a comment and leaves it as it was', async () => {
    const vault = await vaultWith({
        'a.md': '#flashcards\n\nQ :: A %%over\ntwo lines%%\n\n%%alone%%\nfront\n?\nback ==w==%%x%%\nend %%y\nz%%\n\nB :: C%%d%%\n',
    })
    const review = async (i: number) => {
        const card = (await collectCards(vault))[i]
        await applyReview(vault, card.id, 'good', TODAY, card.question)
    }
    for (const i of [0, 1, 2]) await review(i)
    const once = await readNote(vault, 'a.md')
    expect(once.replace(/ ?<!--SR:.*?-->(<!--FSRS:.*?-->)?/g, '§')).toBe(
        '#flashcards\n\nQ :: A %%over\ntwo lines%%§\n\n%%alone%%\nfront\n?\nback ==w==%%x%%\nend %%y\nz%%\n§\n\nB :: C%%d%%§\n',
    )
    // each schedule is read back, and a second review replaces it
    expect((await collectCards(vault)).every(c => c.due !== null)).toBe(true)
    for (const i of [0, 1, 2]) await review(i)
    const twice = await readNote(vault, 'a.md')
    expect(twice.match(/<!--SR:/g)).toHaveLength(3)
    expect(twice.split('\n')).toHaveLength(once.split('\n').length)
})

test('a schedule written before a comment that runs over lines is moved, never doubled', async () => {
    const vault = await vaultWith({
        'a.md': '#flashcards\n\nQ :: A <!--SR:!2026-05-01,3,250--> %%over\ntwo%%\n',
    })
    const [card] = await collectCards(vault)
    expect(card.due).toBe('2026-05-01')
    await applyReview(vault, card.id, 'good', TODAY)
    expect((await readNote(vault, 'a.md')).match(/<!--SR:/g)).toHaveLength(1)
    expect((await collectCards(vault))[0].due! > TODAY).toBe(true)
})

test('a review leaves every schedule but its own card alone', async () => {
    const review = async (md: string, i: number) => {
        const vault = await vaultWith({ 'a.md': `#flashcards\n\n${md}\n` })
        const card = (await collectCards(vault))[i]
        await applyReview(vault, card.id, 'good', TODAY, card.question)
        return (await readNote(vault, 'a.md')).slice('#flashcards\n\n'.length)
    }
    // two stray %% in cards of their own, blocks apart
    const first = 'what does %%time do :: times <!--SR:!2027-01-01,30,250-->\n\ncapital :: Paris <!--SR:!2027-04-01,30,250-->\n\n'
    const strays = await review(`${first}what does %%bash do :: runs bash <!--SR:!2026-01-01,3,250-->`, 2)
    expect(strays.startsWith(first)).toBe(true)
    expect(strays.match(/<!--SR:/g)).toHaveLength(3)
    // schedules a comment quotes
    const quoted = 'Q :: A %%old:\nQ :: B <!--SR:!2027-01-01,30,250-->\nend%%'
    expect((await review(quoted, 0)).startsWith(`${quoted} <!--SR:`)).toBe(true)
    const multi = 'Q\n?\nA\n<!--SR:!2026-01-01,3,250--> %%was <!--SR:!2027-01-01,30,250-->\nok%%'
    expect(await review(multi, 0)).toMatch(/^Q\n\?\nA\n<!--SR:[^>]*--><!--FSRS:[^>]*--> %%was <!--SR:!2027-01-01,30,250-->\nok%%\n$/)
    // a comment that ends on the schedule's line
    const tail = await review('Q\n?\nA\n%%a\nb%% <!--SR:!2026-05-01,27,250-->', 0)
    expect(tail).toMatch(/^Q\n\?\nA\n<!--SR:[^>]*--><!--FSRS:[^>]*--> %%a\nb%%\n$/)
    // the words of one comment run over both cards, and onto the schedule's own line
    const both = 'Q %%[%%one\n?\nA\n<!--SR:!2026-01-01,3,250-->\n\nR\n?\nB\n<!--SR:!2027-01-01,30,250--> z%%]why%%'
    const reviewed = await review(both, 0)
    expect(reviewed).toContain('<!--SR:!2027-01-01,30,250--> z%%]why%%')
    expect(reviewed.startsWith('Q %%[%%one\n?\nA\n')).toBe(true)
    expect(reviewed.match(/<!--SR:/g)).toHaveLength(2)
    const second = await review(both, 1)
    expect(second.startsWith(both.slice(0, both.indexOf('R\n?')))).toBe(true)
    expect(second.trim().endsWith('z%%]why%%')).toBe(true)
})
