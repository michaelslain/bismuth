import { describe, expect, test } from 'bun:test'
import { cleanName, convertAnkiPackage, nameKey, serializeConvertedBase } from '../../src/ankiImport/convert'
import { replayReviews } from '../../src/srs/reviewLog'
import { round4 } from '../../src/srs/scheduler'
import type { AnkiCard, AnkiNotetype, AnkiPackage } from '../../src/ankiImport/types'

const basic: AnkiNotetype = {
    id: 1,
    name: 'Basic',
    kind: 'standard',
    fields: ['Front', 'Back'],
    templates: [{ name: 'Card 1', front: '{{Front}}', back: '{{FrontSide}}<hr id=answer>{{Back}}' }],
}

let nextId = 1
function build(decks: Record<number, string>, cards: Partial<AnkiCard>[], fields: string[][] = []): AnkiPackage {
    const pkg: AnkiPackage = {
        decks: new Map(Object.entries(decks).map(([id, n]) => [Number(id), n])),
        notetypes: new Map([[1, basic]]),
        notes: new Map(),
        cards: [],
        media: new Map(),
    }
    cards.forEach((c, i) => {
        const id = nextId++
        const f = fields[i] ?? [`front ${id}`, `back ${id}`]
        pkg.notes.set(id, { id, notetypeId: 1, fields: f, tags: [] })
        pkg.cards.push({
            id,
            noteId: id,
            deckId: 1,
            ord: 0,
            state: 'new',
            suspended: false,
            due: null,
            interval: 0,
            ease: null,
            memory: null,
            reviews: [],
            ...c,
        })
    })
    return pkg
}
const noMedia = { mediaPath: () => null }

describe('convertAnkiPackage', () => {
    test('one base per deck with cards, levels as folders, suspended cards in a sibling', () => {
        const pkg = build({ 1: 'Default', 2: 'Spanish::Verbs', 3: 'Spanish', 4: 'Empty' }, [
            { deckId: 2 },
            { deckId: 2, suspended: true },
            { deckId: 3 },
        ])
        const r = convertAnkiPackage(pkg, noMedia)
        expect(r.bases.map(b => b.path)).toEqual([
            'Spanish/Verbs.base.jsonl',
            'Spanish/Verbs (suspended).base.jsonl',
            'Spanish.base.jsonl',
        ])
        expect(r.bases.map(b => b.rows.length)).toEqual([1, 1, 1])
        expect(r.cards).toBe(3)
        expect(serializeConvertedBase(r.bases[0]).split('\n')[0]).toBe('{"type":"base","view":"flashcards"}')
    })

    test('a new card carries no schedule columns; a reviewed one carries its schedule, memory and log', () => {
        const log = [
            { day: '2026-01-01', grade: 'good' as const },
            { day: '2026-01-03', grade: 'again' as const },
        ]
        const pkg = build({ 1: 'D' }, [
            { state: 'new' },
            { state: 'review', due: '2026-02-01', interval: 9, ease: 230, memory: { stability: 4.5, difficulty: 6 }, reviews: log },
            { state: 'review', due: '2026-02-02', interval: 3, ease: null, reviews: log },
            { state: 'review', due: '2026-02-03', interval: 4, ease: null },
        ])
        const [a, b, c, d] = convertAnkiPackage(pkg, noMedia).bases[0].rows
        expect(Object.keys(a)).toEqual(['front', 'back'])
        expect(b).toMatchObject({
            due: '2026-02-01',
            interval: 9,
            ease: 230,
            dueStability: 4.5,
            dueDifficulty: 6,
            dueReviews: '2026-01-01:good 2026-01-03:again',
        })
        const replay = replayReviews(log)!
        expect(c).toMatchObject({ ease: 250, dueStability: round4(replay.stability), dueDifficulty: round4(replay.difficulty) })
        expect('dueStability' in d).toBe(false)
        expect('dueReviews' in d).toBe(false)
    })

    test('tags ride along, and cards keep the package order', () => {
        const pkg = build({ 1: 'D' }, [{}, {}, {}], [['one', ''], ['two', ''], ['three', '']])
        pkg.notes.get(pkg.cards[1].noteId)!.tags = ['x', 'y']
        const rows = convertAnkiPackage(pkg, noMedia).bases[0].rows
        expect(rows.map(r => r.front)).toEqual(['one', 'two', 'three'])
        expect(rows[1].tags).toEqual(['x', 'y'])
        expect('tags' in rows[0]).toBe(false)
    })

    test('names from the file cannot leave the folder or collide', () => {
        const names = [
            '../../etc/passwd',
            '/abs/olute',
            'a\\b::c/d',
            '.hidden::..',
            'tab\there\nnewline',
            'Same',
            'same',
            'sa/me',
            'sa:me',
            'x'.repeat(400),
            'é'.repeat(200),
            '..',
        ]
        const decks = Object.fromEntries(names.map((n, i) => [i + 1, n]))
        const pkg = build(decks, names.map((_, i) => ({ deckId: i + 1 })))
        const paths = convertAnkiPackage(pkg, noMedia).bases.map(b => b.path)
        expect(paths).toHaveLength(names.length)
        expect(new Set(paths.map(p => p.toLowerCase())).size).toBe(paths.length)
        for (const p of paths) {
            expect(p.startsWith('/')).toBe(false)
            expect(p).not.toMatch(/[\\\u0000-\u001f]/)
            for (const seg of p.split('/')) {
                expect(seg).not.toBe('..')
                expect(seg.startsWith('.')).toBe(false)
                expect(new TextEncoder().encode(seg).length).toBeLessThanOrEqual(255)
            }
            expect(p.endsWith('.base.jsonl')).toBe(true)
        }
    })

    test('decks that differ only in case share one folder spelling', () => {
        const pkg = build({ 1: 'Lang::A', 2: 'lang::B' }, [{ deckId: 1 }, { deckId: 2 }])
        const paths = convertAnkiPackage(pkg, noMedia).bases.map(b => b.path)
        expect(paths).toEqual(['Lang/A.base.jsonl', 'Lang/B.base.jsonl'])
    })

    test('a deck named like a suspended sibling does not take its file', () => {
        const pkg = build({ 1: 'D', 2: 'D (suspended)' }, [{ deckId: 1, suspended: true }, { deckId: 2 }])
        const paths = convertAnkiPackage(pkg, noMedia).bases.map(b => b.path)
        expect(new Set(paths.map(p => p.toLowerCase())).size).toBe(2)
    })

    test('media is looked up only for cards that are written; missing files are named', () => {
        const pkg = build(
            { 1: 'D' },
            [{}, {}, {}],
            [
                ['<img src="a.png"> q', '[sound:b.mp3]'],
                ['{{c1::image-occlusion:rect:left=1}}', '<img src="only-skipped.png">'],
                ['gone <img src="gone.png">', 'x'],
            ],
        )
        pkg.notes.get(pkg.cards[1].noteId)!.fields = ['{{c1::image-occlusion:rect:left=1}}', '<img src="only-skipped.png">']
        const asked: string[] = []
        const r = convertAnkiPackage(pkg, {
            mediaPath: n => {
                asked.push(n)
                return n === 'gone.png' ? null : `attachments/${n}`
            },
        })
        expect(asked).not.toContain('only-skipped.png')
        expect(r.mediaUsed.sort()).toEqual(['a.png', 'b.mp3'])
        expect(r.mediaMissing).toEqual(['gone.png'])
        expect(r.bases[0].rows[0]).toMatchObject({ front: '![[attachments/a.png]] q', back: '![[attachments/b.mp3]]' })
    })

    test('cards that cannot be text are counted by reason, not written', () => {
        const pkg = build({ 1: 'D' }, [{}, {}, { deckId: 99 }], [['', 'back only'], ['ok', 'fine'], ['x', 'y']])
        const r = convertAnkiPackage(pkg, noMedia)
        expect(r.cards).toBe(1)
        expect(r.skipped).toEqual({ 'empty front': 1, 'card without its note or deck': 1 })
    })

    test('counts the reviews of written cards', () => {
        const log = [{ day: '2026-01-01', grade: 'good' as const }]
        const pkg = build({ 1: 'D' }, [{ state: 'review', due: '2026-02-01', interval: 5, reviews: log }, { state: 'review', due: '2026-02-01', interval: 5, reviews: [...log, ...log] }])
        expect(convertAnkiPackage(pkg, noMedia).reviews).toBe(3)
    })
})

describe('names that one file system treats as one', () => {
    const decks = (a: string, b: string) => {
        const pkg = build({ 1: a, 2: b }, [{ deckId: 1 }, { deckId: 2 }])
        return convertAnkiPackage(pkg, noMedia).bases.map(x => x.path)
    }
    test.each([
        ['Caf\u00e9', 'Cafe\u0301'],
        ['stra\u00dfe', 'STRASSE'],
    ])('decks %j and %j get two files', (a, b) => {
        const paths = decks(a, b)
        expect(paths).toHaveLength(2)
        expect(new Set(paths.map(nameKey)).size).toBe(2)
    })
    test('a deck folder spelled two ways is one folder', () => {
        const pkg = build({ 1: 'Caf\u00e9::a', 2: 'Cafe\u0301::b' }, [{ deckId: 1 }, { deckId: 2 }])
        const dirs = convertAnkiPackage(pkg, noMedia).bases.map(x => x.path.split('/')[0])
        expect(dirs[0]).toBe(dirs[1])
    })
    test('a base never takes a path the caller reserved for media', () => {
        const pkg = build({ 1: 'D' }, [{ deckId: 1 }])
        const out = convertAnkiPackage(pkg, { ...noMedia, reserve: p => p !== 'D.base.jsonl' })
        expect(out.bases[0]!.path).toBe('D 2.base.jsonl')
    })
    test('cleanName returns NFC', () => {
        expect(cleanName('Cafe\u0301')).toBe('Caf\u00e9')
    })
    test('a card that throws is skipped and counted, the rest is written', () => {
        const pkg = build({ 1: 'D' }, [{}, {}], [['<img src="bad.png">', 'x'], ['ok', 'fine']])
        const out = convertAnkiPackage(pkg, {
            mediaPath: n => {
                if (n === 'bad.png') throw new Error('boom')
                return null
            },
        })
        expect(out.cards).toBe(1)
        expect(out.skipped).toEqual({ 'could not be converted': 1 })
    })
})

describe('cleanName', () => {
    test.each([
        ['a/b', 'a_b'],
        ['..', '_'],
        ['.hidden', 'hidden'],
        ['x]|#y.png', 'x___y.png'],
        ['line\nbreak', 'line break'],
        ['', '_'],
    ])('%j -> %j', (input, want) => expect(cleanName(input)).toBe(want))

    test('cuts a long name but keeps the extension', () => {
        const out = cleanName(`${'é'.repeat(300)}.png`)
        expect(out.endsWith('.png')).toBe(true)
        expect(new TextEncoder().encode(out).length).toBeLessThanOrEqual(100)
    })
})
