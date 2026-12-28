// The sort order Anki declares on its name columns, taken out of a collection's bytes.
import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { forgetUnicase } from '../../src/ankiImport/forgetUnicase'

const TEXT = 'a card about collate unicase, COLLATE unicase and nothing else'

/** A database of `tables` tables like Anki's, their columns declared as `order` says, with a card in each. */
function collection(tables: number, order = 'nocase '): Uint8Array {
    const db = new Database(':memory:')
    for (let i = 0; i < tables; i++) {
        db.run(`create table t${i} (ntid integer not null, ord integer not null, name text not null collate ${order}, primary key (ntid, ord)) without rowid`)
        db.run(`create unique index i${i} on t${i} (name, ntid)`)
        db.query(`insert into t${i} values (1, 2, ?)`).run(`${TEXT} ${i}`)
    }
    const bytes = Uint8Array.from(db.serialize())
    db.close()
    // SQLite makes no column in an order it does not know, so the word is written into the bytes
    const text = Buffer.from(bytes).toString('latin1')
    for (const m of text.matchAll(/collate nocase ,/g)) bytes.set(Buffer.from('collate unicase'), m.index)
    return bytes
}

for (const [name, tables] of [['on one page', 2], ['over many pages', 400]] as const)
    test(`every table is read, and the text of a card stays as it was, with the tables declared ${name}`, () => {
        const bytes = collection(tables)
        expect(Buffer.from(bytes).toString('latin1').match(/collate unicase,/g)!.length).toBeGreaterThanOrEqual(tables)
        const length = bytes.length
        forgetUnicase(bytes)
        expect(bytes.length).toBe(length)
        const db = Database.deserialize(bytes, true)
        for (let i = 0; i < tables; i++) {
            expect(db.query(`select ntid, ord, name from t${i}`).all()).toEqual([{ ntid: 1, ord: 2, name: `${TEXT} ${i}` }])
        }
        expect(db.query('pragma integrity_check').all()).toEqual([{ integrity_check: 'ok' }])
        db.close()
    })

test('a collection without that order is left byte for byte', () => {
    const bytes = collection(0)
    const before = Uint8Array.from(bytes)
    forgetUnicase(bytes)
    expect(bytes).toEqual(before)
})

test('bytes that are cut short, damaged or no database at all are left for the reader to refuse', () => {
    const whole = collection(400)
    for (const n of [0, 19, 99, 100, 105, 4096, 5000, 9000]) forgetUnicase(whole.slice(0, n))
    // a schema page that points at itself and past the end
    const loop = whole.slice()
    new DataView(loop.buffer).setUint32(108, 1)
    forgetUnicase(loop)
    new DataView(loop.buffer).setUint32(108, 0xffffffff)
    forgetUnicase(loop)
    const noise = Uint8Array.from({ length: 20_000 }, (_, i) => (i * 7919) % 251)
    forgetUnicase(noise)
})

test('pages that each name the next one thousands of times are walked once each', () => {
    const size = 65536
    const count = 512
    const bytes = new Uint8Array(size * count)
    const view = new DataView(bytes.buffer)
    view.setUint16(16, 1)
    for (let page = 1; page <= count; page++) {
        const start = (page - 1) * size
        const head = page === 1 ? 100 : start
        bytes[head] = 0x05
        view.setUint16(head + 3, 0xffff)
        view.setUint32(head + 8, page + 1)
        // every cell is the four bytes that name the next page
        for (let at = head + 12; at + 2 <= start + size; at += 2) view.setUint16(at, head + 8 - start)
    }
    const push = Array.prototype.push
    let pushed = 0
    Array.prototype.push = function (...items) {
        pushed += items.length
        return push.apply(this, items)
    }
    try {
        forgetUnicase(bytes)
    } finally {
        Array.prototype.push = push
    }
    expect(pushed).toBe(count)
})
