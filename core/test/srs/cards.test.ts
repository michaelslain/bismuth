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
import { DEFAULT_SRS } from '../../src/srs/scheduler'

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
    expect(text).toContain('2+2::4 <!--SR:!2026-05-28,1,250-->')
})

test('applyReview appends standalone SR comment to a multi-line card', async () => {
    const vault = await vaultWith({ 'a.md': '#flashcards\n\nQ\n?\nA' })
    const cards = await collectCards(vault)
    await applyReview(vault, cards[0].id, 'easy', TODAY)
    const text = await readNote(vault, 'a.md')
    expect(text).toContain('Q\n?\nA\n<!--SR:!2026-05-31,4,270-->')
})

test('applyReview keeps text after the SR comment on a multi-line card', async () => {
    const vault = await vaultWith({
        'a.md': '#flashcards\n\nQ\n?\nA\n<!--SR:!2020-01-01,1,250--> ^block-id',
    })
    const cards = await collectCards(vault)
    await applyReview(vault, cards[0].id, 'good', TODAY)
    const text = await readNote(vault, 'a.md')
    expect(text).toContain('Q\n?\nA\n<!--SR:!2026-05-30,3,250--> ^block-id')
    expect((text.match(/<!--SR:/g) || []).length).toBe(1)
})

test('applyReview updates only the reviewed sub-card of a reversed card', async () => {
    const vault = await vaultWith({ 'a.md': '#flashcards\n\ndog:::perro' })
    const cards = await collectCards(vault)
    const fwd = cards.find(c => c.id.endsWith('::0'))!
    await applyReview(vault, fwd.id, 'good', TODAY)
    const text = await readNote(vault, 'a.md')
    expect(text).toMatch(/<!--SR:!2026-05-28,1,250!/)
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
    // good review of a 1-day card: interval = round(1 * 250/100) = 3, due = today + 3 = 2026-05-30
    expect(text).toContain('<!--SR:!2026-05-30,3,250-->')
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
    expect(text).toContain('<!--SR:!2026-05-28,1,250-->')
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
    expect(text).toContain('2+2::4 <!--SR:!2026-05-28,1,250-->')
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

test('applyReview under fsrs writes and re-reads the memory pair in the comment', async () => {
    const vault = await vaultWith({ 'm.md': '#flashcards\n\n2+2::4' })
    const fsrs = { ...DEFAULT_SRS, scheduler: 'fsrs' as const }
    const [card] = await dueCards(vault, TODAY)
    await applyReview(vault, card.id, 'good', TODAY, undefined, fsrs)
    const first = await readNote(vault, 'm.md')
    expect(first).toContain('<!--SR:!2026-05-29,2,250--><!--FSRS:2.3065,2.1181-->')
    await applyReview(vault, card.id, 'again', '2026-05-29', undefined, fsrs)
    const second = await readNote(vault, 'm.md')
    expect(second.match(/<!--SR:/g)?.length).toBe(1)
    expect(second.match(/<!--FSRS:/g)?.length).toBe(1)
    expect(second).toMatch(/<!--SR:!\d{4}-\d{2}-\d{2},1,250--><!--FSRS:[\d.]+,[\d.]+-->/)
    const [again] = await collectCards(vault)
    expect(again.question + again.answer).toBe('2+24')
})

test('the default scheduler writes no FSRS comment', async () => {
    const vault = await vaultWith({ 'm.md': '#flashcards\n\n2+2::4' })
    const [card] = await dueCards(vault, TODAY)
    await applyReview(vault, card.id, 'good', TODAY)
    expect(await readNote(vault, 'm.md')).not.toContain('FSRS')
})

test('a card an older app rewrote (FSRS comment before the SR one) reads clean and keeps its schedule', async () => {
    const vault = await vaultWith({
        'm.md': '#flashcards\n\nq::a <!--FSRS:8.2956,1--> <!--SR:!2026-06-16,20,250-->',
        'n.md': '#flashcards\n\nq\n?\na\n<!--SR:!2026-05-09,8,250--><!--FSRS:8.2956,1-->',
    })
    const cards = await collectCards(vault)
    expect(cards.map(c => [c.question, c.answer, c.due, c.interval])).toEqual([
        ['q', 'a', '2026-06-16', 20],
        ['q', 'a', '2026-05-09', 8],
    ])
})

test('a card with a plain SR comment still parses and is due on its date', async () => {
    const vault = await vaultWith({
        'm.md': '#flashcards\n\nc::d <!--SR:!2026-05-27,5,250-->',
    })
    expect((await dueCards(vault, TODAY)).length).toBe(1)
})
