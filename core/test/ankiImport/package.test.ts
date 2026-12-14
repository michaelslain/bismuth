import { describe, expect, test } from 'bun:test'
import { unzipSync, zipSync } from 'fflate'
import { AppError } from '../../src/error'
import { readAnkiPackage } from '../../src/ankiImport/package'
import type { AnkiNotetype } from '../../src/ankiImport/types'
import { buildApkg, buildCollection, declaresUnicase, type ApkgSpec } from './buildApkg'

const basic: AnkiNotetype = {
    id: 10,
    name: 'Basic',
    kind: 'standard',
    fields: ['Front', 'Back'],
    templates: [{ name: 'Card 1', front: '{{Front}}', back: '{{FrontSide}}<hr id=answer>{{Back}}' }],
}
const cloze: AnkiNotetype = {
    id: 11,
    name: 'Cloze',
    kind: 'cloze',
    fields: ['Text', 'Extra'],
    templates: [{ name: 'Cloze', front: '{{cloze:Text}}', back: '{{cloze:Text}}{{Extra}}' }],
}

// 2020-09-13 12:26:40 UTC; with a 4-hour rollover and no offset its Anki day is 2020-09-13.
const CRT = 1_600_000_000
const DAY = 86400
const card = (id: number, over: Record<string, number | string> = {}) => ({
    id, nid: 100, did: 1, ord: 0, type: 2, queue: 2, due: 0, ivl: 10, factor: 2500, ...over,
})

function spec(format: ApkgSpec['format'], over: Partial<ApkgSpec> = {}): ApkgSpec {
    return {
        format,
        crt: CRT,
        rollover: 4,
        creationOffset: 0,
        decks: [{ id: 1, name: 'Default' }, { id: 2, name: 'Lang::French::Verbs' }, { id: 9, name: 'Cram', filtered: true }],
        notetypes: [basic, cloze],
        notes: [
            { id: 100, notetypeId: 10, fields: ['hello', 'bonjour'], tags: ['a', 'b'] },
            { id: 101, notetypeId: 11, fields: ['{{c1::x}} {{c2::y}}', ''], tags: [] },
        ],
        cards: [card(1000)],
        ...over,
    }
}

const formats: [ApkgSpec['format']][] = [['anki2'], ['anki21'], ['anki21b']]

function refused(bytes: Uint8Array): AppError {
    try {
        readAnkiPackage(bytes)
    } catch (e) {
        expect(e).toBeInstanceOf(AppError)
        return e as AppError
    }
    throw new Error('expected readAnkiPackage to throw')
}

describe.each(formats)('readAnkiPackage (%s)', (format: ApkgSpec['format']) => {
    test('reads decks, notetypes, notes and a card', () => {
        const pkg = readAnkiPackage(buildApkg(spec(format)))
        expect(pkg.decks.get(2)).toBe('Lang::French::Verbs')
        expect(pkg.decks.has(9)).toBe(false) // a filtered deck holds no home cards
        expect(pkg.notetypes.get(10)).toEqual(basic)
        expect(pkg.notetypes.get(11)!.kind).toBe('cloze')
        expect(pkg.notes.get(100)).toEqual({ id: 100, notetypeId: 10, fields: ['hello', 'bonjour'], tags: ['a', 'b'] })
        expect(pkg.cards).toHaveLength(1)
        expect(pkg.cards[0]).toMatchObject({ id: 1000, noteId: 100, deckId: 1, ord: 0, state: 'review', suspended: false })
    })

    test('a newer collection beside an anki2 stub returns the real cards, not the stub', () => {
        if (format === 'anki2') return
        const pkg = readAnkiPackage(buildApkg(spec(format)))
        expect([...pkg.notes.values()].some(n => n.fields[0].startsWith('Please update'))).toBe(false)
        expect(pkg.cards.map(c => c.id)).toEqual([1000])
    })

    test('due: review cards are creation day plus the due number, learning cards from epoch seconds', () => {
        const pkg = readAnkiPackage(
            buildApkg(spec(format, {
                cards: [
                    card(1, { due: 5 }),
                    card(2, { type: 1, queue: 1, due: CRT + 3 * DAY, ivl: 0 }),
                    card(3, { type: 3, queue: 3, due: 7, ivl: 4 }),
                    card(4, { type: 0, queue: 0, due: 1, ivl: 0, factor: 0 }),
                ],
            })),
        )
        const by = Object.fromEntries(pkg.cards.map(c => [c.id, c]))
        expect(by[1].due).toBe('2020-09-18')
        expect(by[2].due).toBe('2020-09-16')
        expect(by[2].state).toBe('learning')
        expect(by[3].due).toBe('2020-09-20')
        expect(by[3].state).toBe('relearning')
        expect(by[4].due).toBeNull()
        expect(by[4].state).toBe('new')
    })

    test('the rollover hour and the creation offset move the day boundary', () => {
        // 2020-09-13 03:30 UTC is still the 12th when the day starts at 04:00.
        const early = 1_599_967_800
        const pkg = readAnkiPackage(buildApkg(spec(format, { crt: early, cards: [card(1, { due: 0 })] })))
        // Due days count from the creation date; the rollover is not taken off it.
        expect(pkg.cards[0].due).toBe('2020-09-13')
        // 7 hours west of UTC (offset 420): 03:30 UTC is 20:30 the day before.
        const west = readAnkiPackage(buildApkg(spec(format, { crt: early, creationOffset: 420, cards: [card(1, { due: 0 })] })))
        expect(west.cards[0].due).toBe('2020-09-12')
        const rollover0 = readAnkiPackage(buildApkg(spec(format, { crt: early, rollover: 0, cards: [card(1, { due: 0 })] })))
        expect(rollover0.cards[0].due).toBe('2020-09-13')
        // Anki stamps creation at 04:00: a later rollover must not pull the creation day back.
        const six = readAnkiPackage(buildApkg(spec(format, { crt: 1_599_969_600, rollover: 6, cards: [card(1, { due: 5 })] })))
        expect(six.cards[0].due).toBe('2020-09-18')
    })

    test('without a stored offset the day is local time', () => {
        const noOffset = { ...spec(format, { cards: [card(1, { due: 2 })] }) }
        delete noOffset.creationOffset
        const d = new Date((CRT - 4 * 3600) * 1000)
        d.setDate(d.getDate() + 2)
        const pad = (n: number) => String(n).padStart(2, '0')
        const want = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
        expect(readAnkiPackage(buildApkg(noOffset)).cards[0].due).toBe(want)
    })

    test('suspended and buried cards keep the due date their type implies; only -1 suspends', () => {
        const pkg = readAnkiPackage(
            buildApkg(spec(format, {
                cards: [
                    card(1, { queue: -1, due: 3 }),
                    card(2, { queue: -2, due: 3 }),
                    card(3, { queue: -3, due: 3 }),
                    card(4, { type: 1, queue: -1, due: CRT + DAY, ivl: 0 }),
                ],
            })),
        )
        const by = Object.fromEntries(pkg.cards.map(c => [c.id, c]))
        expect(by[1].suspended).toBe(true)
        expect(by[2].suspended).toBe(false)
        expect(by[3].suspended).toBe(false)
        expect(by[1].due).toBe('2020-09-16')
        expect(by[2].due).toBe('2020-09-16')
        expect(by[4].due).toBe('2020-09-14')
    })

    test('a card in a filtered deck takes its home deck and original due date', () => {
        const pkg = readAnkiPackage(
            buildApkg(spec(format, { cards: [card(1, { did: 9, odid: 2, due: 4, odue: 6 })] })),
        )
        expect(pkg.cards[0].deckId).toBe(2)
        expect(pkg.cards[0].due).toBe('2020-09-19')
    })

    test('interval, ease and memory state', () => {
        const pkg = readAnkiPackage(
            buildApkg(spec(format, {
                cards: [
                    card(1, { ivl: 0, type: 1, queue: 1, due: CRT, factor: 0 }),
                    card(2, { ivl: -172800 }),
                    card(3, { data: '{"s":12.5,"d":4.2,"dr":0.9}' }),
                    card(4, { data: '{"s":-1,"d":4}' }),
                    card(5, { data: '{"s":3,"d":99}' }),
                    card(6, { data: 'not json' }),
                    card(7, { data: '' }),
                    card(8, { type: 0, queue: 0, ivl: 0, factor: 0 }),
                ],
            })),
        )
        const by = Object.fromEntries(pkg.cards.map(c => [c.id, c]))
        expect(by[1].interval).toBe(1)
        expect(by[1].ease).toBeNull()
        expect(by[2].interval).toBe(2)
        expect(by[3].ease).toBe(250)
        expect(by[3].memory).toEqual({ stability: 12.5, difficulty: 4.2 })
        for (const id of [4, 5, 6, 7, 8]) expect(by[id].memory).toBeNull()
        expect(by[8].interval).toBe(0)
    })

    test('new cards come first in study order, then the rest by id', () => {
        const pkg = readAnkiPackage(
            buildApkg(spec(format, {
                cards: [
                    card(5),
                    card(9, { type: 0, queue: 0, due: 2, ivl: 0, factor: 0 }),
                    card(3, { type: 0, queue: 0, due: 7, ivl: 0, factor: 0 }),
                    card(1),
                ],
            })),
        )
        expect(pkg.cards.map(c => c.id)).toEqual([9, 3, 1, 5])
    })

    test('reviews: oldest first, buttons mapped, cram and manual dropped, forget is reset', () => {
        const t = (days: number, hour = 12) => (CRT + days * DAY + (hour - 12) * 3600) * 1000
        const pkg = readAnkiPackage(
            buildApkg(spec(format, {
                cards: [card(1000)],
                revlog: [
                    { id: t(3), cid: 1000, ease: 3, type: 1 },
                    { id: t(1), cid: 1000, ease: 1, type: 0 },
                    { id: t(2), cid: 1000, ease: 4, type: 2 },
                    { id: t(2) + 1, cid: 1000, ease: 2, type: 1 },
                    { id: t(4), cid: 1000, ease: 3, type: 3, factor: 0 }, // cram
                    { id: t(4) + 1, cid: 1000, ease: 3, type: 3, factor: 2500 }, // review done in a filtered deck
                    { id: t(5), cid: 1000, ease: 0, type: 4, factor: 0 }, // forget
                    { id: t(6), cid: 1000, ease: 0, type: 4, factor: 2500 }, // manual date change
                    { id: t(7), cid: 1000, ease: 0, type: 5, factor: 0 }, // rescheduled
                    { id: t(8), cid: 555, ease: 3, type: 1 }, // not in the package
                    // 02:00 belongs to the previous Anki day (rollover 4).
                    { id: t(9, 2), cid: 1000, ease: 3, type: 1 },
                ],
            })),
        )
        expect(pkg.cards[0].reviews).toEqual([
            { day: '2020-09-14', grade: 'again' },
            { day: '2020-09-15', grade: 'easy' },
            { day: '2020-09-15', grade: 'hard' },
            { day: '2020-09-16', grade: 'good' },
            { day: '2020-09-17', grade: 'good' },
            { day: '2020-09-18', grade: 'reset' },
            { day: '2020-09-21', grade: 'good' },
        ])
    })

    test('media is decoded only when asked for, and a listed file missing from the zip is absent', () => {
        const media = { 'a.png': new Uint8Array([1, 2, 3]), 'b.mp3': new Uint8Array([9, 8, 7, 6]), 'ghost.jpg': new Uint8Array([5]) }
        const bytes = buildApkg(spec(format, { media }))
        const entries = unzipSync(bytes)
        delete entries['2'] // ghost.jpg
        const pkg = readAnkiPackage(zipSync(entries, { level: 0 }))
        expect([...pkg.media.keys()].sort()).toEqual(['a.png', 'b.mp3'])
        expect([...pkg.media.get('a.png')!()]).toEqual([1, 2, 3])
        expect([...pkg.media.get('b.mp3')!()]).toEqual([9, 8, 7, 6])
    })

    test('a package with no media reads with an empty map', () => {
        expect(readAnkiPackage(buildApkg(spec(format))).media.size).toBe(0)
    })
})

describe('current form', () => {
    test('the fixture really declares collate unicase and is a WAL file bun cannot sort by it', () => {
        const db = buildCollection(spec('anki21b'))
        expect(declaresUnicase(db)).toBe(true)
        expect(db[18]).toBe(2)
        expect(db[19]).toBe(2)
        const { Database } = require('bun:sqlite')
        const patched = Uint8Array.from(db)
        patched[18] = 1
        patched[19] = 1
        const open = Database.deserialize(patched, true)
        expect(() => open.query('select name from decks order by name').all()).toThrow()
        expect(open.query('select name from decks').all().length).toBeGreaterThan(0)
        open.close()
    })

    test('deck names are stored joined by a unit separator and come back joined by ::', () => {
        const pkg = readAnkiPackage(buildApkg(spec('anki21b')))
        expect([...pkg.decks.values()].sort()).toEqual(['Default', 'Lang::French::Verbs'])
    })
})

describe('refused files', () => {
    test('not a zip', () => {
        expect(refused(new TextEncoder().encode('hello there')).message).toContain('not a zip')
    })

    test('a zip with no collection', () => {
        const e = refused(zipSync({ 'readme.txt': new Uint8Array([1]) }))
        expect(e.message).toContain('no collection')
    })

    test('a collection newer than the reader knows', () => {
        const e = refused(buildApkg(spec('anki21b', { ver: 99 })))
        expect(e.message).toContain('newer')
        const meta = unzipSync(buildApkg(spec('anki21b')))
        meta.meta = new Uint8Array([0x08, 0x09])
        expect(refused(zipSync(meta, { level: 0 })).message).toContain('newer')
    })

    test('a damaged database', () => {
        const garbage = new Uint8Array(4096).fill(7)
        expect(refused(zipSync({ 'collection.anki2': garbage })).message).toContain('damaged')
        const truncated = buildCollection(spec('anki2')).slice(0, 5000)
        expect(refused(zipSync({ 'collection.anki2': truncated })).message).toContain('damaged')
        const badZstd = zipSync({ 'collection.anki21b': new Uint8Array([1, 2, 3, 4]) })
        expect(refused(badZstd).message).toContain('damaged')
    })

    test('a real zip with a corrupted entry says it is damaged, not that it is not a zip', () => {
        const zip = zipSync({ 'collection.anki2': new Uint8Array(100).fill(0xff) }, { level: 0 })
        const v = new DataView(zip.buffer)
        for (let i = 0; i + 12 < zip.length; i++) {
            const sig = v.getUint32(i, true)
            if (sig === 0x04034b50) v.setUint16(i + 8, 8, true) // local header method: deflate
            if (sig === 0x02014b50) v.setUint16(i + 10, 8, true) // central directory method
        }
        const e = refused(zip)
        expect(e.message).toContain('damaged')
        expect(e.message).not.toContain('not a zip')
    })

    test('a small package that expands past the cap is refused, not inflated', () => {
        const zeros = new Uint8Array(1 << 20)
        const cap = { collection: 1 << 16 }
        const stored = (bytes: Uint8Array) => {
            try {
                readAnkiPackage(bytes, cap)
            } catch (e) {
                return e as AppError
            }
            throw new Error('expected a refusal')
        }
        const zipped = zipSync({ 'collection.anki2': zeros }, { level: 9 })
        expect(zipped.length).toBeLessThan(10_000)
        expect(stored(zipped).message).toContain('too large')
        const zstd = zipSync({ 'collection.anki21b': Bun.zstdCompressSync(zeros) }, { level: 0 })
        expect(zstd.length).toBeLessThan(10_000)
        expect(stored(zstd).message).toContain('too large')
    })

    test('a media file past the media cap is refused when asked for', () => {
        const media = { 'a.png': new Uint8Array(5000).fill(1), 'b.png': new Uint8Array([1, 2]) }
        const pkg = readAnkiPackage(buildApkg(spec('anki2', { media })), { media: 1000 })
        expect(() => pkg.media.get('a.png')!()).toThrow('too large')
        expect([...pkg.media.get('b.png')!()]).toEqual([1, 2])
    })

    test('a media entry whose header declares a small size is bounded while inflating', () => {
        const media = { 'a.png': new Uint8Array(1 << 20) }
        const bytes = buildApkg(spec('anki2', { media }))
        const entries = unzipSync(bytes)
        const deflated = zipSync({ ...entries, '0': [media['a.png'], { level: 9 }] })
        expect(deflated.length).toBeLessThan(20_000)
        // Patch the declared uncompressed size of entry "0" (central directory and local header) to 100.
        const v = new DataView(deflated.buffer, deflated.byteOffset, deflated.byteLength)
        let patched = 0
        for (let i = 0; i + 46 < deflated.length; i++) {
            if (v.getUint32(i, true) === 0x02014b50 && v.getUint16(i + 28, true) === 1 && deflated[i + 46] === 0x30) {
                expect(v.getUint16(i + 10, true)).toBe(8)
                v.setUint32(i + 24, 100, true)
                v.setUint32(v.getUint32(i + 42, true) + 22, 100, true)
                patched++
            }
        }
        expect(patched).toBe(1)
        const pkg = readAnkiPackage(deflated, { media: 1 << 16 })
        expect(() => pkg.media.get('a.png')!()).toThrow('too large')
    })

    test('a stored or zstd media entry past the cap is refused by its real length', () => {
        const big = new Uint8Array(1 << 20)
        const stored = zipSync({ ...unzipSync(buildApkg(spec('anki2', { media: { 'a.png': big } }))) }, { level: 0 })
        expect(() => readAnkiPackage(stored, { media: 1 << 16 }).media.get('a.png')!()).toThrow('too large')
        const zstdPkg = zipSync(
            { ...unzipSync(buildApkg(spec('anki21b', { media: { 'a.png': new Uint8Array([1]) } }))), '0': Bun.zstdCompressSync(big) },
            { level: 0 },
        )
        expect(zstdPkg.length).toBeLessThan(40_000)
        expect(() => readAnkiPackage(zstdPkg, { media: 1 << 16 }).media.get('a.png')!()).toThrow('too large')
    })
})
