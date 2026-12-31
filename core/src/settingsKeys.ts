// core/src/settingsKeys.ts
// The keys that `.settings` names as set (settingsKeyPlaces.ts), kept in the machine folder: an agent's shell and file tools
// open the settings, a vault can be shared, and its snapshots keep old text. Each is kept with the address it was given
// for and is used for no other, so an agent that changes the address has nothing sent there. A change of the address by the
// person takes the key along.
import { realpathSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { readPlainSync } from '@bismuth/memory'
import { isScalar, parseDocument, type Document, type Node } from 'yaml'
import { writeFileAtomicSync } from './atomicWrite'
import { withFileLock } from './fileLock'
import { keysDir } from './keysDir'
import { SECRET_SET, secretsIn, typedKey, type NamedSecret } from './settingsKeyPlaces'
import { parseSettingsText } from './settingsSerialize'

/** `since` is when a start of the vault first found it named nowhere. */
type Key = { vault: string; slot: string; url: string; key: string; since?: number }

/** How long a key that the settings name no more is kept: a line that is cut or commented out, or a file that is still
 *  arriving from another computer, comes back. */
const KEEP_MS = 30 * 24 * 60 * 60 * 1000

const keysFile = (): string => join(keysDir(), 'settings.json')

function realOf(vault: string): string {
    try {
        return realpathSync(resolve(vault))
    } catch {
        return resolve(vault)
    }
}

const isKey = (k: unknown): k is Key => !!k && typeof k === 'object' && (['vault', 'slot', 'url', 'key'] as const).every(f => typeof (k as Key)[f] === 'string')

/** Throws where they cannot be read: that says nothing of what is kept. */
function kept(): Key[] {
    let text: string
    try {
        text = readPlainSync(keysFile())
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
        throw e
    }
    const all: unknown = JSON.parse(text)
    if (!Array.isArray(all) || !all.every(isKey)) throw new Error('the file of the keys is damaged')
    return all
}

/** Has `work` change the keys, as the only one that does, in any process. Never throws; false when nothing was changed on
 *  the disk because that failed. */
function change(work: (keys: Key[]) => Key[]): boolean {
    try {
        withFileLock(keysFile(), 'another process holds the keys', () => {
            const was = kept()
            const now = work(was)
            if (JSON.stringify(now) === JSON.stringify(was)) return
            writeFileAtomicSync(keysFile(), `${JSON.stringify(now)}\n`, { mode: 0o600 })
        })
        return true
    } catch (e) {
        // never the text of the file, which a parse error can quote
        console.error(`[settings] the keys of the settings could not be changed on this computer: ${e instanceof SyntaxError ? 'their file is damaged' : e instanceof Error ? e.message : String(e)}`)
        return false
    }
}

type Place = Pick<NamedSecret, 'slot' | 'url'>
const isFor = (place: Place) => (k: Key) => k.slot === place.slot && k.url === place.url
const isThere = (vault: string): boolean => {
    try {
        return statSync(vault, { throwIfNoEntry: false }) !== undefined
    } catch {
        return true
    }
}

/** The key of the vault at the real place `vault`, or the newest of one that is there no more: it may be this one, moved. */
const find = (keys: Key[], vault: string, place: Place): Key | undefined =>
    keys.find(k => k.vault === vault && isFor(place)(k)) ?? keys.findLast(k => isFor(place)(k) && !isThere(k.vault))

const isSet = ({ value }: NamedSecret): boolean => value === SECRET_SET
/** Every place of a key in `doc`; none in a document that does not read. */
function placesIn(doc: Document): NamedSecret[] {
    try {
        return secretsIn(doc.toJS())
    } catch {
        return []
    }
}

/** What `doc` holds beside its keys. */
function besideKeys(doc: Document): string {
    const data: unknown = doc.toJS({ maxAliasCount: -1 })
    const places = new Set(secretsIn(data).map(s => JSON.stringify(s.path)))
    const look = (v: unknown, path: (string | number)[]): unknown => {
        if (places.has(JSON.stringify(path))) return null
        if (Array.isArray(v)) return v.map((x, i) => look(x, [...path, i]))
        return v && typeof v === 'object' ? Object.entries(v).map(([k, x]) => [k, look(x, [...path, k])]) : v
    }
    return JSON.stringify(look(data, []))
}

/** Moves each key typed into `doc`, the settings of `vault`, to the machine folder, and has the settings name it as set.
 *  Answers with the places of those moved. One stays where it is when it cannot be kept elsewhere, and when another entry has a
 *  different key for the same address. `write: false` only answers which would be moved. `undo` puts the keys that were
 *  kept back, for settings that were not written after all. */
export function stowKeys(vault: string, doc: Document, write: boolean): { paths: NamedSecret['path'][]; undo: () => void } {
    const none = { paths: [], undo: () => {} }
    const all = placesIn(doc)
    const digits = (s: NamedSecret): string => {
        // a long number loses digits as one
        const node = doc.getIn(s.path, true)
        return typeof s.value === 'number' && isScalar(node) && node.source ? node.source : typedKey(s.value)
    }
    const found = all.map(s => ({ ...s, key: digits(s) })).filter(s => s.key !== '')
    if (found.length === 0) return none
    const real = realOf(vault)
    let keys: Key[]
    try {
        keys = kept()
    } catch {
        return none
    }
    const keyOf = (s: NamedSecret) => (isSet(s) ? find(keys, real, s)?.key : digits(s) || undefined)
    const moved = found.filter(s => all.every(o => o === s || !isFor(s)({ ...o, vault: real, key: '' }) || [undefined, s.key].includes(keyOf(o))))
    if (moved.length === 0 || !write) return { ...none, paths: moved.map(s => s.path) }
    const mine = moved.map(({ slot, url, key }) => ({ vault: real, slot, url, key }))
    const isMine = (k: Key) => k.vault === real && mine.some(m => isFor(m)(k))
    let had: Key[] = []
    const isKept = change(was => {
        had = was.filter(isMine)
        return [...was.filter(k => !isMine(k)), ...mine]
    })
    if (!isKept) return none
    const paths = moved.map(s => s.path).filter(path => {
        try {
            const node = doc.getIn(path, true)
            if (!isScalar(node)) {
                doc.setIn(path, SECRET_SET)
                return true
            }
            const { value, type } = node
            const beside = node.anchor ? besideKeys(doc) : undefined
            node.value = SECRET_SET
            node.type = undefined
            if (beside === undefined || beside === besideKeys(doc)) return true
            // another setting takes its value from this one
            node.value = value
            node.type = type
            return false
        } catch {
            // inside an entry that is written elsewhere (a YAML alias)
            return false
        }
    })
    return { paths, undo: () => void change(now => [...now.filter(k => !mine.some(m => Bun.deepEquals(m, k))), ...had]) }
}

/** `raw` with each key at `paths` replaced by what `doc`, made from it, has there, and every other character as it was. Null
 *  where that is not all that differs. */
export function stowedText(raw: string, doc: Document, paths: NamedSecret['path'][]): string | null {
    const was = parseDocument(raw)
    const ranges = new Map<number, number>()
    for (const path of paths) {
        const at = (was.getIn(path, true) as Partial<Node> | undefined)?.range
        if (!at) return null
        ranges.set(at[0], at[1])
    }
    let text = raw
    for (const [from, to] of [...ranges].sort((a, b) => b[0] - a[0])) text = text.slice(0, from) + SECRET_SET + text.slice(to)
    try {
        const now = parseDocument(text)
        return now.errors.length === 0 && Bun.deepEquals(now.toJS(), doc.toJS()) ? text : null
    } catch {
        return null
    }
}

/** `data`, the settings of `vault` as they are written, with the key in place of each one named as set, and nothing in
 *  place of one that is not kept here for its address. */
export function withKeys<T>(vault: string, data: T): { data: T; isMissing: (path: (string | number)[]) => boolean } {
    const named = secretsIn(data).filter(isSet)
    const missing = new Set<string>()
    if (named.length === 0) return { data, isMissing: () => false }
    let keys: Key[] = []
    let isClosed = false
    try {
        keys = kept()
    } catch (e) {
        // an agent's sandbox closes them to it, which says nothing of what is kept
        isClosed = ['EACCES', 'EPERM'].includes((e as NodeJS.ErrnoException).code ?? '')
    }
    const real = realOf(vault)
    const filled = structuredClone(data)
    for (const s of named) {
        const key = find(keys, real, s)?.key
        if (key === undefined && !isClosed) missing.add(JSON.stringify(s.path))
        let at = filled as Record<string | number, unknown>
        for (const step of s.path.slice(0, -1)) at = at[step] as Record<string | number, unknown>
        at[s.path.at(-1)!] = key ?? ''
    }
    return { data: filled, isMissing: path => missing.has(JSON.stringify(path)) }
}

type Move = { slot: string; id: unknown; from: string; to: string; path: NamedSecret['path'] }

/** The addresses that the person gave the entries of `before` in `after`. An entry is known by its id, or, where others have
 *  it or it has none, by its place in a list of the same length that names its old address nowhere. Not where the new
 *  address was there for another: an agent can have put that one beside it. */
function moved(before: unknown, after: unknown): Move[] {
    const [was, now] = [secretsIn(before), secretsIn(after)]
    const of = (all: NamedSecret[], slot: string) => all.filter(o => o.slot === slot)
    const only = (all: NamedSecret[], s: NamedSecret) => {
        const same = of(all, s.slot).filter(o => o.id !== undefined && o.id === s.id)
        return same.length === 1 ? same[0] : undefined
    }
    const inPlace = (s: NamedSecret) =>
        of(was, s.slot).length === of(now, s.slot).length && !of(now, s.slot).some(o => o.url === s.url)
            ? now.find(o => o.id === s.id && Bun.deepEquals(o.path, s.path))
            : undefined
    return was.filter(isSet).flatMap(s => {
        const to = only(was, s) ? only(now, s) : inPlace(s)
        if (!to || !isSet(to) || to.url === s.url || of(was, s.slot).some(o => o.url === to.url)) return []
        return [{ slot: s.slot, id: s.id, from: s.url, to: to.url, path: to.path }]
    })
}

/** An address that was given the key of the entry `id`, which was at `from`, and the key it had until then. */
type Carried = { place: Place; id: unknown; from: string; had?: Key }

/** Gives each of `moves` its key, after `undone` was taken back. The key stays with its old address too: another entry can
 *  have it, and text that comes back names it again. */
function carry(vault: string, moves: Move[], undone: Carried[] = []): Carried[] {
    if (moves.length === 0 && undone.length === 0) return []
    const real = realOf(vault)
    const isAt = (place: Place) => (k: Key) => k.vault === real && isFor(place)(k)
    let carried: Carried[] = []
    const isDone = change(keys => {
        carried = []
        for (const { place, had } of undone) keys = [...keys.filter(k => !isAt(place)(k)), ...(had ? [had] : [])]
        for (const { slot, id, from, to } of moves) {
            const key = find(keys, real, { slot, url: from })?.key
            if (key === undefined) continue
            const place = { slot, url: to }
            carried.push({ place, id, from, had: keys.find(isAt(place)) })
            keys = [...keys.filter(k => !isAt(place)(k)), { vault: real, ...place, key }]
        }
        return keys
    })
    return isDone ? carried : undone
}

/** The person changes the settings of `vault` from `before` to `after` themselves: a key goes along to the address they
 *  give its entry, but for the entries at `given`, which were just given one. Not one whose address another had changed
 *  already, since it is kept for the old one. Before the settings are written, so that a stop in between loses nothing. */
export function carryKeys(vault: string, before: unknown, after: unknown, given: NamedSecret['path'][] = []): void {
    carry(vault, moved(before, after).filter(m => !given.some(path => Bun.deepEquals(path, m.path))))
}

/** The keys of `vault` as one text. */
function keysNow(vault: string): string {
    try {
        const real = realOf(vault)
        return JSON.stringify(kept().filter(k => k.vault === real))
    } catch {
        return ''
    }
}

/** By vault, the saves of the person's editor that follow each other with nothing else done to the settings or the keys
 *  between: the settings before the first, the text and the keys after the last, and the keys given meanwhile. An address
 *  is typed in several saves, some of them no YAML, and what counts is where it started. */
const saves = new Map<string, { from: unknown; text: string; keys: string; carried: Carried[] }>()

/** {@link carryKeys} for a save of the whole file over the text `before`. */
export function carryKeysSaved(vault: string, before: string, after: string): void {
    const read = (text: string): unknown => {
        const { data, parseError } = parseSettingsText(text)
        return parseError === undefined ? data : undefined
    }
    const last = saves.get(vault)
    const run = last?.text === before && last.keys === keysNow(vault) ? last : { from: read(before), carried: [] }
    const now = read(after)
    let { from, carried } = run
    if (from === undefined || now === undefined) from ??= now
    else {
        const there = secretsIn(now)
        const names = (c: Carried, url: string) => there.some(s => s.slot === c.place.slot && s.id === c.id && s.url === url)
        const moves = moved(from, now)
        // only an address that was on the way to another, or back, is taken its key: an entry that is cut can come back
        const goesOn = (c: Carried) => moves.some(m => m.slot === c.place.slot && m.id === c.id && m.from === c.from && m.to !== c.place.url)
        const isPassed = (c: Carried) => goesOn(c) || (!names(c, c.place.url) && names(c, c.from))
        const stays = carried.filter(c => !isPassed(c))
        const isGiven = (m: Move) => stays.some(c => c.from === m.from && isFor(c.place)({ vault: '', slot: m.slot, url: m.to, key: '' }))
        carried = [...stays, ...carry(vault, moves.filter(m => !isGiven(m)), carried.filter(isPassed))]
        // the places of entries without an id say nothing across a change of how many there are
        const nameless = (data: unknown) => secretsIn(data).filter(s => s.id === undefined).length
        if (nameless(from) !== nameless(now)) [from, carried] = [now, []]
    }
    saves.set(vault, { from, text: after, keys: keysNow(vault), carried })
}

/** At the start of `vault`, whose settings are `data`: takes over the keys of a vault that is not where it was, and forgets
 *  those that the settings have named nowhere for {@link KEEP_MS}. */
export function settleKeys(vault: string, data: unknown, now = Date.now()): void {
    const real = realOf(vault)
    const named = secretsIn(data).filter(isSet)
    const settle = (keys: Key[]): Key[] => {
        const left = keys.flatMap(({ since, ...k }) => {
            if (k.vault !== real) return [{ ...k, ...(since !== undefined && { since }) }]
            if (named.some(s => isFor(s)(k))) return [k]
            return now - (since ?? now) > KEEP_MS ? [] : [{ ...k, since: since ?? now }]
        })
        for (const { slot, url } of named) {
            const key = find(left, real, { slot, url })
            if (key && key.vault !== real) left.push({ vault: real, slot, url, key: key.key })
        }
        return left
    }
    try {
        // a settled file takes no lock
        const was = kept()
        if (Bun.deepEquals(settle(was), was)) return
    } catch {
        return
    }
    change(settle)
}
