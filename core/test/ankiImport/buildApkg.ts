// Builds Anki packages for tests, in the legacy (anki2, anki21: schema 11, JSON) and current
// (anki21b: schema 18, zstd, protobuf) forms. Raw cards and revlog rows use Anki's own column
// names and units, so the reader's conversions are what the tests exercise.
import { Database } from 'bun:sqlite'
import { zipSync } from 'fflate'
import type { AnkiNote, AnkiNotetype } from '../../src/ankiImport/types'

export type RawCard = {
    id: number
    nid: number
    did: number
    ord: number
    type: number
    queue: number
    due: number
    ivl: number
    factor: number
    odue?: number
    odid?: number
    data?: string
}

export type RawRevlog = {
    id: number
    cid: number
    ease: number
    ivl?: number
    lastIvl?: number
    factor?: number
    time?: number
    type: number
}

export type ApkgSpec = {
    format: 'anki2' | 'anki21' | 'anki21b'
    /** Collection creation, epoch seconds. */
    crt?: number
    rollover?: number
    /** The creation UTC offset in minutes west of UTC; omitted means local time. */
    creationOffset?: number
    /** Overrides the schema version written to `col.ver`. */
    ver?: number
    decks: { id: number; name: string; filtered?: boolean }[]
    notetypes: AnkiNotetype[]
    notes: AnkiNote[]
    cards: RawCard[]
    revlog?: RawRevlog[]
    media?: Record<string, Uint8Array>
}

// ── protobuf writer ──────────────────────────────────────────────────────────────────────────

export function varint(n: number | bigint): number[] {
    let v = BigInt.asUintN(64, BigInt(n))
    const out: number[] = []
    do {
        let b = Number(v & 0x7fn)
        v >>= 7n
        if (v) b |= 0x80
        out.push(b)
    } while (v)
    return out
}

export const pbVarint = (no: number, n: number | bigint) => [...varint(no * 8), ...varint(n)]
export const pbBytes = (no: number, b: Uint8Array | number[]) => [
    ...varint(no * 8 + 2),
    ...varint(b.length),
    ...b,
]
export const pbString = (no: number, s: string) => pbBytes(no, new TextEncoder().encode(s))

// ── sqlite ───────────────────────────────────────────────────────────────────────────────────

// SQLite will not create a column with a collation it does not know, so the tables are created
// with `nocase ` (same length, trailing space) and the file's bytes are patched to `unicase`.
// bun:sqlite cannot register the collation, which is the real obstacle the reader must survive.
const FAKE = new TextEncoder().encode('collate nocase ')
const REAL = new TextEncoder().encode('collate unicase')

function patchUnicase(bytes: Uint8Array): Uint8Array {
    const out = Uint8Array.from(bytes)
    for (let i = 0; i + FAKE.length <= out.length; i++) {
        let hit = true
        for (let j = 0; j < FAKE.length; j++) if (out[i + j] !== FAKE[j]) hit = false
        if (hit) out.set(REAL, i)
    }
    return out
}

const COMMON = `
create table notes (id integer primary key, guid text not null, mid integer not null, mod integer not null,
  usn integer not null, tags text not null, flds text not null, sfld integer not null, csum integer not null,
  flags integer not null, data text not null);
create table cards (id integer primary key, nid integer not null, did integer not null, ord integer not null,
  mod integer not null, usn integer not null, type integer not null, queue integer not null, due integer not null,
  ivl integer not null, factor integer not null, reps integer not null, lapses integer not null, left integer not null,
  odue integer not null, odid integer not null, flags integer not null, data text not null);
create table revlog (id integer primary key, cid integer not null, usn integer not null, ease integer not null,
  ivl integer not null, lastIvl integer not null, factor integer not null, time integer not null, type integer not null);
`

function fillCommon(db: Database, spec: ApkgSpec) {
    for (const n of spec.notes) {
        db.query('insert into notes values (?, ?, ?, 0, 0, ?, ?, 0, 0, 0, "")').run(
            n.id,
            `g${n.id}`,
            n.notetypeId,
            n.tags.length ? ` ${n.tags.join(' ')} ` : '',
            n.fields.join('\x1f'),
        )
    }
    for (const c of spec.cards) {
        db.query('insert into cards values (?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, 0, 0, 0, ?, ?, 0, ?)').run(
            c.id, c.nid, c.did, c.ord, c.type, c.queue, c.due, c.ivl, c.factor,
            c.odue ?? 0, c.odid ?? 0, c.data ?? '',
        )
    }
    for (const r of spec.revlog ?? []) {
        db.query('insert into revlog values (?, ?, 0, ?, ?, ?, ?, ?, ?)').run(
            r.id, r.cid, r.ease, r.ivl ?? 0, r.lastIvl ?? 0, r.factor ?? 0, r.time ?? 1000, r.type,
        )
    }
}

function legacyCollection(spec: ApkgSpec): Uint8Array {
    const db = new Database(':memory:')
    db.run(`create table col (id integer primary key, crt integer not null, mod integer not null, scm integer not null,
      ver integer not null, dty integer not null, usn integer not null, ls integer not null, conf text not null,
      models text not null, decks text not null, dconf text not null, tags text not null);`)
    db.run(COMMON)
    const models: Record<string, unknown> = {}
    for (const m of spec.notetypes) {
        models[m.id] = {
            id: m.id,
            name: m.name,
            type: m.kind === 'cloze' ? 1 : 0,
            flds: m.fields.map((name, ord) => ({ name, ord })),
            tmpls: m.templates.map((t, ord) => ({ name: t.name, ord, qfmt: t.front, afmt: t.back })),
        }
    }
    const decks: Record<string, unknown> = {}
    for (const d of spec.decks) decks[d.id] = { id: d.id, name: d.name, dyn: d.filtered ? 1 : 0 }
    const conf: Record<string, unknown> = { rollover: spec.rollover ?? 4 }
    if (spec.rollover === undefined) delete conf.rollover
    if (spec.creationOffset !== undefined) conf.creationOffset = spec.creationOffset
    db.query('insert into col values (1, ?, 0, 0, ?, 0, 0, 0, ?, ?, ?, "{}", "{}")').run(
        spec.crt ?? 1_600_000_000,
        spec.ver ?? 11,
        JSON.stringify(conf),
        JSON.stringify(models),
        JSON.stringify(decks),
    )
    fillCommon(db, spec)
    const out = db.serialize()
    db.close()
    return out
}

function currentCollection(spec: ApkgSpec): Uint8Array {
    const db = new Database(':memory:')
    db.run(`create table col (id integer primary key, crt integer not null, mod integer not null, scm integer not null,
      ver integer not null, dty integer not null, usn integer not null, ls integer not null, conf text not null,
      models text not null, decks text not null, dconf text not null, tags text not null);
    create table config (KEY text not null primary key, usn integer not null, mtime_secs integer not null, val blob not null) without rowid;
    create table notetypes (id integer not null primary key, name text not null collate nocase , mtime_secs integer not null,
      usn integer not null, config blob not null);
    create table fields (ntid integer not null, ord integer not null, name text not null collate nocase , config blob not null,
      primary key (ntid, ord)) without rowid;
    create table templates (ntid integer not null, ord integer not null, name text not null collate nocase , mtime_secs integer not null,
      usn integer not null, config blob not null, primary key (ntid, ord)) without rowid;
    create table decks (id integer primary key not null, name text not null collate nocase , mtime_secs integer not null,
      usn integer not null, common blob not null, kind blob not null);
    create unique index idx_decks_name on decks (name);
    create index idx_notetypes_name on notetypes (name);`)
    db.run(COMMON)
    db.query('insert into col values (1, ?, 0, 0, ?, 0, 0, 0, "", "", "", "", "")').run(
        spec.crt ?? 1_600_000_000,
        spec.ver ?? 18,
    )
    const cfg = (key: string, value: unknown) =>
        db.query('insert into config values (?, 0, 0, ?)').run(key, new TextEncoder().encode(JSON.stringify(value)))
    if (spec.rollover !== undefined) cfg('rollover', spec.rollover)
    if (spec.creationOffset !== undefined) cfg('creationOffset', spec.creationOffset)
    for (const m of spec.notetypes) {
        db.query('insert into notetypes values (?, ?, 0, 0, ?)').run(
            m.id, m.name, new Uint8Array(pbVarint(1, m.kind === 'cloze' ? 1 : 0)),
        )
        m.fields.forEach((name, ord) =>
            db.query('insert into fields values (?, ?, ?, ?)').run(m.id, ord, name, new Uint8Array(0)),
        )
        m.templates.forEach((t, ord) =>
            db.query('insert into templates values (?, ?, ?, 0, 0, ?)').run(
                m.id, ord, t.name, new Uint8Array([...pbString(1, t.front), ...pbString(2, t.back)]),
            ),
        )
    }
    for (const d of spec.decks) {
        const kind = d.filtered ? pbBytes(2, []) : pbBytes(1, [])
        db.query('insert into decks values (?, ?, 0, 0, ?, ?)').run(
            d.id, d.name.split('::').join('\x1f'), new Uint8Array(0), new Uint8Array(kind),
        )
    }
    fillCommon(db, spec)
    const out = patchUnicase(db.serialize())
    db.close()
    // Anki keeps its collection in WAL mode, and a database in memory cannot be one, so the header's
    // read and write versions (bytes 18, 19) are set to 2 by hand, as a real file has them.
    out[18] = 2
    out[19] = 2
    return out
}

/** True when the bytes declare a `collate unicase` column, as a real current collection does. */
export function declaresUnicase(collection: Uint8Array): boolean {
    return new TextDecoder('latin1').decode(collection).includes('collate unicase')
}

/** The bare collection database a spec describes, before any zip or zstd wrapping. */
export function buildCollection(spec: ApkgSpec): Uint8Array {
    return spec.format === 'anki21b' ? currentCollection(spec) : legacyCollection(spec)
}

// What a newer Anki writes beside the real collection: one note asking the user to update.
function stubCollection(): Uint8Array {
    return legacyCollection({
        format: 'anki2',
        decks: [{ id: 1, name: 'Default' }],
        notetypes: [{ id: 1, name: 'Basic', kind: 'standard', fields: ['Front', 'Back'], templates: [{ name: 'Card 1', front: '{{Front}}', back: '{{Back}}' }] }],
        notes: [{ id: 1, notetypeId: 1, fields: ['Please update to the latest Anki version', ''], tags: [] }],
        cards: [{ id: 1, nid: 1, did: 1, ord: 0, type: 0, queue: 0, due: 1, ivl: 0, factor: 0 }],
    })
}

export function buildApkg(spec: ApkgSpec): Uint8Array {
    const zstd = (b: Uint8Array) => new Uint8Array(Bun.zstdCompressSync(b))
    const files: Record<string, Uint8Array> = {}
    const media = Object.entries(spec.media ?? {})
    if (spec.format === 'anki21b') {
        files.meta = new Uint8Array(pbVarint(1, 3))
        files['collection.anki21b'] = zstd(currentCollection(spec))
        files['collection.anki2'] = stubCollection()
        const entries = media.flatMap(([name, b]) => pbBytes(1, [...pbString(1, name), ...pbVarint(2, b.length)]))
        files.media = zstd(new Uint8Array(entries))
        media.forEach(([, b], i) => (files[String(i)] = zstd(b)))
    } else {
        if (spec.format === 'anki21') {
            files['collection.anki21'] = legacyCollection(spec)
            files['collection.anki2'] = stubCollection()
        } else files['collection.anki2'] = legacyCollection(spec)
        files.media = new TextEncoder().encode(JSON.stringify(Object.fromEntries(media.map(([n], i) => [String(i), n]))))
        media.forEach(([, b], i) => (files[String(i)] = b))
    }
    return zipSync(files, { level: 0 })
}
