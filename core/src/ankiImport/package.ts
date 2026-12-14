// Reads an Anki package (.apkg or .colpkg) into the plain shape in types.ts. A package is a zip
// holding a SQLite collection (JSON-bearing schema 11 in the legacy files, protobuf-bearing schema
// 18 and zstd in `collection.anki21b`) and a media map. Runs in the backend only: it opens the
// database with bun:sqlite, which the app never bundles.
import { Database } from 'bun:sqlite'
import { inflateRawSync, zstdDecompressSync } from 'node:zlib'
import { unzipSync, type UnzipFileInfo } from 'fflate'
import { AppError } from '../error'
import { allBytesOf, bytesOf, readFields, stringOf, varintOf } from './protobuf'
import type { AnkiCard, AnkiNote, AnkiNotetype, AnkiPackage, AnkiReview } from './types'

const LATEST_SCHEMA = 18
const LATEST_META_VERSION = 3
const DEFAULT_ROLLOVER = 4
const SEP = '\x1f'
const MAX_COLLECTION = 2 ** 30
const MAX_MEDIA = 2 ** 28

/** Largest decompressed sizes the reader accepts; a test passes small ones. */
export type ReadLimits = { collection?: number; media?: number }

function bad(message: string, code = 'ANKI_PACKAGE'): never {
    throw new AppError(code, message, 400)
}

type Timing = {
    /** Hours after midnight at which an Anki day starts. */
    rollover: number
    /** The creation UTC offset in minutes west of UTC, when the collection stores one. */
    offsetWest: number | null
}

/** The Anki day an instant belongs to, as a local `YYYY-MM-DD`. */
function dayOf(epochSec: number, t: Timing): string {
    const shifted = new Date((epochSec - t.rollover * 3600 - (t.offsetWest ?? 0) * 60) * 1000)
    const pad = (n: number) => String(n).padStart(2, '0')
    return t.offsetWest === null
        ? `${shifted.getFullYear()}-${pad(shifted.getMonth() + 1)}-${pad(shifted.getDate())}`
        : `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`
}

function addDays(day: string, days: number): string {
    const [y, m, d] = day.split('-').map(Number)
    return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}

function parseJson(text: unknown): any {
    if (typeof text !== 'string' || !text) return null
    try {
        return JSON.parse(text)
    } catch {
        return null
    }
}

function utf8(v: unknown): string {
    if (typeof v === 'string') return v
    if (v instanceof Uint8Array) return new TextDecoder().decode(v)
    return ''
}

type Collection = {
    decks: Map<number, string>
    notetypes: Map<number, AnkiNotetype>
    timing: Timing & { crt: number }
    schema: number
}

function readLegacy(db: Database): Collection {
    const col = db.query('select crt, ver, conf, models, decks from col').get() as any
    if (!col) bad('the collection has no col row, so the database looks damaged')
    const conf = parseJson(col.conf) ?? {}
    const notetypes = new Map<number, AnkiNotetype>()
    for (const m of Object.values<any>(parseJson(col.models) ?? {})) {
        const byOrd = (a: any, b: any) => (a.ord ?? 0) - (b.ord ?? 0)
        notetypes.set(Number(m.id), {
            id: Number(m.id),
            name: String(m.name ?? ''),
            kind: m.type === 1 ? 'cloze' : 'standard',
            fields: [...(m.flds ?? [])].sort(byOrd).map((f: any) => String(f.name)),
            templates: [...(m.tmpls ?? [])].sort(byOrd).map((t: any) => ({
                name: String(t.name ?? ''),
                front: String(t.qfmt ?? ''),
                back: String(t.afmt ?? ''),
            })),
        })
    }
    const decks = new Map<number, string>()
    for (const d of Object.values<any>(parseJson(col.decks) ?? {})) {
        if (d.dyn) continue
        decks.set(Number(d.id), String(d.name ?? '').split(SEP).join('::'))
    }
    return {
        decks,
        notetypes,
        schema: Number(col.ver),
        timing: {
            crt: Number(col.crt),
            rollover: Number.isFinite(conf.rollover) ? conf.rollover : DEFAULT_ROLLOVER,
            offsetWest: Number.isFinite(conf.creationOffset) ? conf.creationOffset : null,
        },
    }
}

function readCurrent(db: Database): Collection {
    const col = db.query('select crt, ver from col').get() as any
    if (!col) bad('the collection has no col row, so the database looks damaged')
    const config = new Map<string, any>()
    for (const r of db.query('select key as k, val from config').all() as any[]) {
        config.set(String(r.k), parseJson(utf8(r.val)))
    }
    // Plain scans only: the name columns declare `collate unicase`, which bun:sqlite cannot
    // register, so any order by, where or group by on them fails. Sort in JS instead.
    const fieldRows = db.query('select ntid, ord, name from fields').all() as any[]
    const tmplRows = db.query('select ntid, ord, name, config from templates').all() as any[]
    const notetypes = new Map<number, AnkiNotetype>()
    for (const r of db.query('select id, name, config from notetypes').all() as any[]) {
        const cfg = readFields(r.config ?? new Uint8Array())
        const id = Number(r.id)
        notetypes.set(id, {
            id,
            name: String(r.name),
            kind: varintOf(cfg, 1) === 1 ? 'cloze' : 'standard',
            fields: fieldRows
                .filter(f => Number(f.ntid) === id)
                .sort((a, b) => a.ord - b.ord)
                .map(f => String(f.name)),
            templates: tmplRows
                .filter(t => Number(t.ntid) === id)
                .sort((a, b) => a.ord - b.ord)
                .map(t => {
                    const tc = readFields(t.config ?? new Uint8Array())
                    return {
                        name: String(t.name),
                        front: stringOf(tc, 1) ?? '',
                        back: stringOf(tc, 2) ?? '',
                    }
                }),
        })
    }
    const decks = new Map<number, string>()
    for (const r of db.query('select id, name, kind from decks').all() as any[]) {
        // The kind message holds a `filtered` entry (field 2) for a filtered deck.
        const filtered = bytesOf(readFields(r.kind ?? new Uint8Array()), 2) !== undefined
        if (filtered) continue
        decks.set(Number(r.id), String(r.name).split(SEP).join('::'))
    }
    const offset = config.get('creationOffset')
    const rollover = config.get('rollover')
    return {
        decks,
        notetypes,
        schema: Number(col.ver),
        timing: {
            crt: Number(col.crt),
            rollover: Number.isFinite(rollover) ? rollover : DEFAULT_ROLLOVER,
            offsetWest: Number.isFinite(offset) ? offset : null,
        },
    }
}

function parseMemory(data: unknown): AnkiCard['memory'] {
    const j = parseJson(data)
    if (!j || typeof j !== 'object') return null
    const { s, d } = j as { s?: unknown; d?: unknown }
    if (typeof s !== 'number' || typeof d !== 'number') return null
    if (!Number.isFinite(s) || !Number.isFinite(d)) return null
    if (s <= 0 || s > 36500 || d < 1 || d > 10) return null
    return { stability: s, difficulty: d }
}

const STATES = ['new', 'learning', 'review', 'relearning'] as const
const GRADES = [null, 'again', 'hard', 'good', 'easy'] as const

function readCards(db: Database, timing: Collection['timing']) {
    // Anki stamps creation at 04:00 and counts due days from that date; the rollover applies to "now" only.
    const creationDay = dayOf(timing.crt, { ...timing, rollover: 0 })
    const reviewsByCard = new Map<number, AnkiReview[]>()
    const revs = (db.query('select id, cid, ease, factor, type from revlog').all() as any[]).sort(
        (a, b) => a.id - b.id,
    )
    for (const r of revs) {
        let grade: AnkiReview['grade'] | null = null
        if (r.type === 4 && r.factor === 0) grade = 'reset'
        else if ((r.type <= 2 || (r.type === 3 && r.factor !== 0)) && r.ease >= 1 && r.ease <= 4) {
            grade = GRADES[r.ease]
        }
        if (!grade) continue
        const list = reviewsByCard.get(r.cid) ?? []
        list.push({ day: dayOf(r.id / 1000, timing), grade })
        reviewsByCard.set(r.cid, list)
    }
    const cards: (AnkiCard & { pos: number })[] = []
    const rows = db
        .query('select id, nid, did, ord, type, queue, due, ivl, factor, odue, odid, data from cards')
        .all() as any[]
    for (const c of rows) {
        const state = STATES[c.type]
        if (!state) continue
        const filtered = c.odid !== 0 && c.odid != null
        const rawDue = filtered ? c.odue : c.due
        let due: string | null = null
        if (state === 'review') due = addDays(creationDay, rawDue)
        else if (state !== 'new') {
            // Learning cards store epoch seconds, a day-learning card a day number; the two never
            // overlap, so the magnitude tells them apart whatever the queue.
            due = rawDue >= 1e8 ? dayOf(rawDue, timing) : addDays(creationDay, rawDue)
        }
        let interval = 0
        if (state !== 'new') interval = Math.max(1, Math.round(c.ivl < 0 ? -c.ivl / 86400 : c.ivl))
        const did = filtered ? c.odid : c.did
        cards.push({
            id: c.id,
            noteId: c.nid,
            deckId: did,
            ord: c.ord,
            state,
            suspended: c.queue === -1,
            due,
            interval,
            ease: c.factor ? c.factor / 10 : null,
            memory: parseMemory(c.data),
            reviews: reviewsByCard.get(c.id) ?? [],
            pos: state === 'new' ? c.due : 0,
        })
    }
    const fresh = cards.filter(c => c.state === 'new').sort((a, b) => a.pos - b.pos || a.id - b.id)
    const rest = cards.filter(c => c.state !== 'new').sort((a, b) => a.id - b.id)
    return [...fresh, ...rest].map(({ pos, ...c }) => c)
}

function readNotes(db: Database): Map<number, AnkiNote> {
    const notes = new Map<number, AnkiNote>()
    for (const n of db.query('select id, mid, tags, flds from notes').all() as any[]) {
        notes.set(n.id, {
            id: n.id,
            notetypeId: n.mid,
            fields: String(n.flds).split(SEP),
            tags: String(n.tags).split(/\s+/).filter(Boolean),
        })
    }
    return notes
}

function openCollection(bytes: Uint8Array, name: string): Database {
    // A WAL-mode file opens only once its header's read and write versions (bytes 18, 19) say 1.
    const copy = Uint8Array.from(bytes)
    if (copy.length > 19 && copy[18] === 2) copy[18] = 1
    if (copy.length > 19 && copy[19] === 2) copy[19] = 1
    try {
        return Database.deserialize(copy, true)
    } catch {
        return bad(`${name}: the collection database is damaged`)
    }
}

function decompress(bytes: Uint8Array, what: string, max: number): Uint8Array {
    try {
        return new Uint8Array(zstdDecompressSync(bytes, { maxOutputLength: max }))
    } catch (e) {
        if ((e as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') return bad(`${what} is too large to read`)
        return bad(`${what} is damaged and cannot be decompressed`)
    }
}

type ZipEntry = { offset: number; compressedSize: number; size: number; method: number }

/** Walks the zip's central directory once. Null for a zip64 or malformed directory. */
function readDirectory(zip: Uint8Array): Map<string, ZipEntry> | null {
    const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength)
    let eocd = -1
    for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 65535); i--) {
        if (v.getUint32(i, true) === 0x06054b50) {
            eocd = i
            break
        }
    }
    if (eocd < 0) return null
    const count = v.getUint16(eocd + 10, true)
    let p = v.getUint32(eocd + 16, true)
    if (count === 0xffff || p === 0xffffffff) return null
    const dir = new Map<string, ZipEntry>()
    const text = new TextDecoder()
    for (let n = 0; n < count; n++) {
        if (p + 46 > zip.length || v.getUint32(p, true) !== 0x02014b50) return null
        const nameLen = v.getUint16(p + 28, true)
        const entry = {
            method: v.getUint16(p + 10, true),
            compressedSize: v.getUint32(p + 20, true),
            size: v.getUint32(p + 24, true),
            offset: v.getUint32(p + 42, true),
        }
        if (entry.compressedSize === 0xffffffff || entry.size === 0xffffffff || entry.offset === 0xffffffff) return null
        dir.set(text.decode(zip.subarray(p + 46, p + 46 + nameLen)), entry)
        p += 46 + nameLen + v.getUint16(p + 30, true) + v.getUint16(p + 32, true)
    }
    return dir
}

/**
 * One entry's bytes, without touching any other. Null when the entry needs the general reader.
 * The inflated size is bounded by `max` while inflating, never by the size the header declares.
 */
function sliceEntry(zip: Uint8Array, e: ZipEntry, max: number, name: string): Uint8Array | null {
    const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength)
    if (e.offset + 30 > zip.length || v.getUint32(e.offset, true) !== 0x04034b50) return null
    const start = e.offset + 30 + v.getUint16(e.offset + 26, true) + v.getUint16(e.offset + 28, true)
    const data = zip.subarray(start, start + e.compressedSize)
    if (data.length !== e.compressedSize) return null
    if (e.method === 0) {
        if (data.length > max) bad(`${name} is too large to read`)
        return data
    }
    if (e.method === 8) {
        try {
            return new Uint8Array(inflateRawSync(data, { maxOutputLength: max }))
        } catch (err) {
            if ((err as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') return bad(`${name} is too large to read`)
            return bad(`${name} is damaged and cannot be decompressed`)
        }
    }
    return null
}

const COLLECTIONS = ['collection.anki21b', 'collection.anki21', 'collection.anki2']

/** Reads an `.apkg` or `.colpkg`. Throws an `AppError` that says what is wrong with the file. */
export function readAnkiPackage(bytes: Uint8Array, limits: ReadLimits = {}): AnkiPackage {
    const maxCollection = limits.collection ?? MAX_COLLECTION
    const maxMedia = limits.media ?? MAX_MEDIA
    const names = new Set<string>()
    let files: Record<string, Uint8Array>
    try {
        // Names are collected for every entry, but only these are inflated: media stays packed.
        files = unzipSync(bytes, {
            filter: (f: UnzipFileInfo) => {
                names.add(f.name)
                const isCollection = COLLECTIONS.includes(f.name)
                const wanted = isCollection || f.name === 'meta' || f.name === 'media'
                const max = isCollection ? maxCollection : maxMedia
                if (wanted && f.originalSize > max) bad(`${f.name} is too large to read`)
                return wanted
            },
        })
    } catch (e) {
        if (e instanceof AppError) throw e
        if (names.size > 0) return bad('this package is damaged and cannot be unpacked')
        return bad('this is not a zip file, so it is not an Anki package')
    }
    const picked = COLLECTIONS.find(n => files[n])
    if (!picked) bad('this package has no collection inside, so there are no cards to read')
    if (files.meta) {
        let version: number | undefined
        try {
            version = varintOf(readFields(files.meta), 1)
        } catch {
            version = undefined
        }
        if (version !== undefined && version > LATEST_META_VERSION) {
            bad('this package was made by a newer Anki than this reader knows')
        }
    }
    const latest = picked === 'collection.anki21b'
    const collection = latest ? decompress(files[picked], picked, maxCollection) : files[picked]

    const db = openCollection(collection, picked)
    try {
        let head: any
        try {
            head = db.query('select ver from col').get()
        } catch {
            return bad(`${picked}: the collection database is damaged`)
        }
        const schema = Number(head?.ver)
        if (schema > LATEST_SCHEMA) bad('this collection is newer than this reader knows')
        try {
            const col = schema >= 15 ? readCurrent(db) : readLegacy(db)
            const notes = readNotes(db)
            const cards = readCards(db, col.timing)
            return {
                decks: col.decks,
                notetypes: col.notetypes,
                notes,
                cards,
                media: mediaMap(bytes, names, files.media, latest, maxMedia),
            }
        } catch (e) {
            if (e instanceof AppError) throw e
            return bad(`${picked}: the collection database is damaged (${(e as Error).message})`)
        }
    } finally {
        db.close()
    }
}

function mediaMap(
    zip: Uint8Array,
    present: Set<string>,
    list: Uint8Array | undefined,
    latest: boolean,
    max: number,
): AnkiPackage['media'] {
    const media: AnkiPackage['media'] = new Map()
    const entries: [string, string][] = []
    if (list) {
        if (latest) {
            const fields = readFields(decompress(list, 'the media list', max))
            allBytesOf(fields, 1).forEach((e, i) => {
                const name = stringOf(readFields(e), 1)
                if (name) entries.push([String(i), name])
            })
        } else {
            const j = parseJson(utf8(list)) ?? {}
            for (const [k, v] of Object.entries(j)) if (typeof v === 'string') entries.push([k, v])
        }
    }
    const dir = entries.length ? readDirectory(zip) : null
    for (const [entry, name] of entries) {
        if (!present.has(entry)) continue
        media.set(name, () => {
            const info = dir?.get(entry)
            if (info && info.size > max) bad(`${name} is too large to read`)
            let one = info ? sliceEntry(zip, info, max, name) : null
            if (!one) {
                one = unzipSync(zip, {
                    filter: f => {
                        if (f.name === entry && f.originalSize > max) bad(`${name} is too large to read`)
                        return f.name === entry
                    },
                })[entry]
            }
            if (!one) bad(`${name} is missing from the package`)
            return latest ? decompress(one, name, max) : one
        })
    }
    return media
}
