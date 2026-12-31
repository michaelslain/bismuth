// core/src/gcal/sync.ts
// Phase 2: TWO-WAY sync (Google ⇄ Bismuth) with last-write-wins. One pass:
//   A. Pull — reconcile every remote event into the base (create / update / delete-local).
//   B. Push — insert new local events, patch locally-changed ones (If-Match → 412 handling).
//   C. Delete — events removed locally (gone from the base but still linked) are deleted on Google.
// Change detection is timestamp-free where possible: a per-event content SIGNATURE in the
// non-vault manifest flags local edits; the remote `updated` time flags remote edits. Only a
// genuine conflict (both changed) consults the policy — lastWriteWins compares the row's
// `localUpdated` stamp against the remote `updated`. Recurring + cancelled-with-no-link events
// are skipped (recurrence is Phase 3). The base file stays clean; all sync state is external.
import { randomUUID } from 'node:crypto'
import { parse as parseYaml } from 'yaml'
import { readNote, writeNote } from '../files'
import { holdNote } from '../noteWriteLock'
import { FRONTMATTER_RE, parseBaseFile } from '../bases/parse'
import {
    baseFormatOf,
    readBaseConfigRaw,
    unreadableRows,
    unreadMarkdownBody,
} from '../bases/baseFile'
import { createError } from '../error'
import { readRecurrence } from '../bases/recurrence'
import { reassemble } from '../bases/rowOps'
import { categoryColorId } from './colors'
import { isBuiltinTheme } from '../theme/tokens'
import { themesFeed } from '../theme/themeFiles'
import { customTokenMap } from '../theme/customTheme'
import { parseTokenMap } from '../theme/designTokens'
import { readSettings } from '../settings'
import { placeholderFile, type Row } from '../bases/types'
import {
    listEvents,
    insertEvent,
    patchEvent,
    getEvent,
    findEvent,
    wasDeleted,
    deleteEvent,
    PreconditionFailed,
    SyncTokenExpired,
    DuplicateId,
    type GEvent,
    type ListResult,
} from './client'
import {
    fromGoogle,
    buildNote,
    eventFieldsOf,
    signature,
    toGoogle,
    toGooglePatch,
    lastSynced,
    googleEventId,
    type MappedEvent,
} from './map'
import { buildRRule, firstOccurrence, lacksOnlyWkst } from './recurrence'

/** Extended-property key under which we stamp each Google event with its Bismuth row id, so
 *  links can be rebuilt from Google alone if the manifest is ever lost. */
const BID_PROP = 'bismuthId'
const readBid = (ev: GEvent): string | undefined =>
    ev.extendedProperties?.private?.[BID_PROP]
/** Attach the bismuthId stamp to an outgoing event body (insert/patch). */
function stamped(
    body: Record<string, unknown>,
    bid: string,
): Record<string, unknown> {
    return { ...body, extendedProperties: { private: { [BID_PROP]: bid } } }
}
import {
    readManifest,
    writeManifest,
    baseSyncFor,
    type SyncManifest,
    type BaseSync,
} from './manifest'

/** Whether this process may claim a legacy (pre-namespacing) bare-basePath manifest entry into a
 *  vault's namespaced key: only the installed app (`BISMUTH_APP_PATH`, whose vault IS the real
 *  vault), never a dev/test/agent core on a vault copy. `env` defaults to `process.env`. */
export function claimsLegacySyncKey(
    env: NodeJS.ProcessEnv = process.env,
): boolean {
    return !!env.BISMUTH_APP_PATH
}

export type ConflictPolicy = 'lastWriteWins' | 'googleWins' | 'bismuthWins'

export interface SyncResult {
    total: number // remote events returned
    pulledNew: number // remote events created locally
    pulledUpdate: number // remote changes applied locally
    pushedNew: number // local events inserted to Google
    pushedUpdate: number // local changes patched to Google
    deletedLocal: number // remote deletions removed locally
    deletedRemote: number // local deletions removed on Google
    conflicts: number // both sides changed (resolved per policy)
    skipped: number // recurring / unmappable remote events
    failed: number // per-event push/delete errors that were skipped (sync still completes)
    relinked: number // events re-matched to a local row via their bismuthId stamp (self-heal)
}

export interface SyncOpts {
    vault: string
    basePath: string
    calendarId: string
    accessToken: string
    policy: ConflictPolicy
    timeZone: string
    theme?: string // active Bismuth theme (resolves the `accent` category color)
    manifestHome?: string // overrides the manifest dir (tests); prod → ~/.bismuth
    // Whether to claim a legacy (pre-namespacing) bare-basePath manifest entry into this
    // vault's namespaced key. Defaults to `claimsLegacySyncKey()` — only the installed
    // app (whose vault IS the real vault) claims it; a dev/test/agent core on a vault copy never
    // does, so it can never read (or later delete-on-Google) links that belong to the real vault.
    claimLegacy?: boolean
}

const DAY_MS = 86_400_000

/** The id a row is inserted under when the event with its {@link googleEventId} is not its own. */
const secondEventId = (bid: string): string => googleEventId(`${bid}/2`)

/** Build a category-name → Google colorId map from the base file's `categories` frontmatter. */
export function categoryColorMap(
    text: string,
    theme?: string,
    customAccents?: Record<string, string>,
    accentOverride?: string,
): Record<string, string> {
    const cats = readBaseConfigRaw(text)?.categories // md frontmatter or JSONL config line
    const out: Record<string, string> = {}
    for (const c of Array.isArray(cats) ? cats : []) {
        const cc = c as { name?: unknown; color?: unknown }
        if (cc && cc.name && cc.color) {
            const id = categoryColorId(
                String(cc.color),
                theme,
                customAccents,
                accentOverride,
            )
            if (id) out[String(cc.name)] = id
        }
    }
    return out
}

function sigOfNote(note: Record<string, unknown>): string {
    return signature(eventFieldsOf(note))
}
function localUpdatedOf(note: Record<string, unknown>): string {
    return note.localUpdated == null ? '' : String(note.localUpdated)
}

/**
 * Update the synced fields of a row note from a remote event. Writes ALL fields the
 * signature covers (incl. recurrence) so the stored sig recomputed via sigOfNote matches —
 * otherwise the unwritten field (e.g. recurrence) is mis-detected as a local edit and
 * re-pushed, reverting the remote change. `category` is intentionally preserved: Google
 * carries no Bismuth category, so a pull must not blank it. Columns the event does not model stay
 * on the note, and a series keeps its local `seriesId`, which ties it to its split segments.
 */
function applyRemoteToNote(note: Record<string, unknown>, ev: GEvent): void {
    const mapped = fromGoogle(ev)
    if (!mapped) return
    note.title = mapped.title
    note.date = mapped.date
    note.startTime = mapped.startTime
    note.endTime = mapped.endTime
    note.location = mapped.location
    note.description = mapped.description
    const seriesId = readRecurrence(note.recurrence)?.seriesId
    note.recurrence = mapped.recurrence
        ? JSON.stringify({
              ...mapped.recurrence,
              seriesId: seriesId ?? mapped.recurrence.seriesId,
          })
        : undefined
    note.localUpdated = ev.updated // mark as synced state, not a fresh local edit
}

/** Conflict winner. lastWriteWins compares ISO timestamps (UTC strings sort chronologically). */
function resolveConflict(
    policy: ConflictPolicy,
    localUpdated: string,
    remoteUpdated: string,
): 'local' | 'remote' {
    if (policy === 'googleWins') return 'remote'
    if (policy === 'bismuthWins') return 'local'
    if (!localUpdated) return 'local' // no local timestamp → keep local rather than silently discard it
    return localUpdated > remoteUpdated ? 'local' : 'remote'
}

/** Whether a live event already says what a push of the row (`body`) would. Both are compared as
 *  they read back from Google, so a missing end or an off-day start is no difference. */
function holdsSame(
    ev: GEvent,
    mapped: MappedEvent,
    body: Record<string, unknown>,
): boolean {
    const sent = fromGoogle({ ...body, id: ev.id } as GEvent)
    return (
        !!sent &&
        signature(sent) === signature(mapped) &&
        (!body.colorId || body.colorId === ev.colorId) // Google holds a category only as a colour
    )
}

/** What the row's event would read as from Google, its category aside: equal for an event that says the
 *  same. Null for a row that cannot be sent as it is. */
function contentOf(note: Record<string, unknown>, timeZone: string): string | null {
    try {
        const fields = eventFieldsOf(note)
        if (note.recurrence && !fields.recurrence?.type) return null
        const sent = fromGoogle({ ...toGoogle(fields, timeZone), id: '' } as GEvent)
        return sent && signature(sent)
    } catch {
        return null
    }
}

/** Refuse a base that does not read in full: a row that does not parse looks like an event deleted
 *  here, which Phase C would delete on Google, and a base with no readable config may be a file
 *  emptied or half written. */
function assertSyncable(text: string, path: string): void {
    const lost = unreadableRows(text)
    if (!lost && readBaseConfigRaw(text)) return
    const what = !lost
        ? 'its config does not parse'
        : (unreadMarkdownBody(text)?.what ?? `${lost} of its lines are not valid JSON`)
    throw createError(
        'PARSE_ERROR',
        `${path}: ${what}, so it was not synced; fix it first`,
    )
}

/** An id as a row's reader gives it: `007` is 7. */
function asRead(id: string): string {
    try {
        return String(parseYaml(id))
    } catch {
        return id
    }
}

/** Refuse a markdown base whose comments hold the row of a synced event: put behind a `#`, it looks
 *  like an event deleted here. */
function refuseCommentedOut(text: string, path: string, rows: Row[], links: BaseSync['links']): void {
    if (baseFormatOf(text) !== 'md') return
    const shown = new Set(rows.map(r => String(r.note.id ?? '')))
    const gone = new Set(Object.values(links).map(l => l.bismuthId).filter(id => id && !shown.has(id)))
    if (!gone.size) return
    const distinct = [...gone].filter(id => id.length >= 8 || /[\s,:{}[\]"'#]/.test(id))
    for (const line of (text.match(FRONTMATTER_RE)?.[3] ?? text).split(/\r?\n/)) {
        if (!/^\s*#/.test(line)) continue
        // Any word beside an `id`, whatever the layout; a long id, or one that is no single word, counts wherever it stands.
        const words = /\bid\b/.test(line) ? line.split(/[\s,:{}[\]"'#]+/).flatMap(w => [w, asRead(w)]) : []
        const id = words.find(w => gone.has(w)) ?? distinct.find(g => line.includes(g))
        if (id !== undefined)
            throw createError(
                'PARSE_ERROR',
                `${path}: the event ${id} is commented out, so nothing was synced; take the # away to keep it, or delete those lines to delete the event`,
            )
    }
}

/** The base as it is now, with each remote event this sync pulled applied again to its row. A row
 *  the app edited meanwhile keeps the fields Google did not change, and the next sync pushes them;
 *  where both changed one field, Google's value is kept, as the sync decided. */
function mergeInto(
    text: string,
    meta: { name: string; path: string },
    pulled: Map<string, GEvent>,
): { text: string; rows: Row[]; config: ReturnType<typeof parseBaseFile>['config'] } {
    const { rows, config } = parseBaseFile(text, meta)
    for (const row of rows) {
        const ev = pulled.get(String(row.note.id ?? ''))
        if (ev) applyRemoteToNote(row.note, ev)
    }
    return { text, rows, config }
}

export async function syncEvents(opts: SyncOpts): Promise<SyncResult> {
    const {
        vault,
        basePath,
        calendarId,
        accessToken,
        policy,
        timeZone,
        theme,
        manifestHome,
    } = opts
    const text = await readNote(vault, basePath) // throws if the base file is missing
    assertSyncable(text, basePath) // before anything is sent to Google
    const meta = { name: basePath.split('/').pop() ?? basePath, path: basePath }
    const { rows, config } = parseBaseFile(text, meta)
    // A custom theme's `accent` token resolves the `accent` category color.
    let customAccents: Record<string, string> | undefined
    if (theme && !isBuiltinTheme(theme)) {
        const tokens = customTokenMap(await themesFeed(vault))[theme]
        if (tokens) customAccents = { [theme]: tokens.accent }
    }
    // `.settings` `appearance.tokens.accent` (read fresh: the sync args carry only the theme name).
    const settingsTokens = parseTokenMap(
        (
            (await readSettings(vault))?.data.appearance as
                | Record<string, unknown>
                | undefined
        )?.tokens,
    ).tokens
    const colorMap = categoryColorMap(
        text,
        theme,
        customAccents,
        settingsTokens.accent,
    ) // category name → Google colorId (for pushed events)
    const manifest: SyncManifest = readManifest(manifestHome)
    // PER-VAULT + PER-CALENDAR: this base's own sync state (link map + token + target), keyed by
    // vault + base path so a dev/test/agent core on a COPY of the vault gets its own, empty entry
    // rather than sharing (and Phase C deleting from) the real vault's links. See manifest.ts.
    const bs: BaseSync = baseSyncFor(manifest, vault, basePath, {
        claimLegacy: opts.claimLegacy ?? claimsLegacySyncKey(),
    })

    // If this base was pointed at a DIFFERENT Google calendar than last time, its old links +
    // sync token belong to the old calendar — drop them and full-resync against the new target.
    // (The old calendar's events are left untouched; Phase C's deletes are idempotent 404/410s.)
    if (bs.calendarId && bs.calendarId !== calendarId) {
        bs.links = {}
        delete bs.syncToken
    }
    bs.calendarId = calendarId
    refuseCommentedOut(text, basePath, rows, bs.links) // before anything is sent to Google
    const linksBefore = structuredClone(bs.links)
    // Google ids whose pulled change is only in memory until the base is written
    const unwritten = new Set<string>()

    // Every category a row can have been synced with, none included
    const configured = readBaseConfigRaw(text)?.categories
    const categories = [
        undefined,
        ...(Array.isArray(configured) ? configured : []).map(c => String((c as { name?: unknown } | null)?.name ?? '')),
        ...rows.map(r => eventFieldsOf(r.note).category),
    ].filter((c, i, all) => all.indexOf(c) === i)

    const byBid = new Map<string, Row>()
    rows.forEach(r => {
        if (r.note.id != null) byBid.set(String(r.note.id), r)
    })

    // Incremental when we have a sync token (changed/deleted events only); otherwise a full
    // sync within a window. A 410 means the token expired → drop it and do a full resync.
    const now = Date.now()
    const fullWindow = {
        timeMin: new Date(now - 90 * DAY_MS).toISOString(),
        timeMax: new Date(now + 365 * DAY_MS).toISOString(),
        showDeleted: true,
    }
    let listed: ListResult
    let changesOnly = !!bs.syncToken
    if (bs.syncToken) {
        try {
            listed = await listEvents(accessToken, calendarId, {
                syncToken: bs.syncToken,
            })
        } catch (e) {
            if (!(e instanceof SyncTokenExpired)) throw e
            delete bs.syncToken
            changesOnly = false
            listed = await listEvents(accessToken, calendarId, fullWindow)
        }
    } else {
        listed = await listEvents(accessToken, calendarId, fullWindow)
    }
    const events = [...listed.items]

    const res: SyncResult = {
        total: listed.items.length,
        pulledNew: 0,
        pulledUpdate: 0,
        pushedNew: 0,
        pushedUpdate: 0,
        deletedLocal: 0,
        deletedRemote: 0,
        conflicts: 0,
        skipped: 0,
        failed: 0,
        relinked: 0,
    }
    const deleteBids = new Set<string>()
    const newRows: Row[] = []
    // the remote event last applied to each row, by bismuthId: replayed onto the base as it is at
    // the write, when the app edited it while the sync talked to Google
    const pulled = new Map<string, GEvent>()
    const toStamp: Array<{ gcalId: string; bid: string }> = [] // pulled events to tag with their bismuthId
    const baseFile = rows[0]?.file ?? placeholderFile(meta.name, meta.path)

    const addRow = (ev: GEvent, bid: string, mapped: MappedEvent) => {
        const row: Row = {
            file: baseFile,
            note: buildNote(bid, mapped, ev.updated),
            formula: {},
        }
        newRows.push(row)
        byBid.set(bid, row)
        bs.links[ev.id] = {
            bismuthId: bid,
            etag: ev.etag,
            updated: ev.updated,
            sig: signature(mapped),
        }
        toStamp.push({ gcalId: ev.id, bid }) // tag the remote event so the self-heal can re-link it
        unwritten.add(ev.id)
        res.pulledNew++
    }

    // A live event holding a row's own id with no link here (a lost manifest, a sync that died):
    // equal content is in sync, different content is a conflict like any other.
    const adopt = (ev: GEvent, row: Row, mapped: MappedEvent) => {
        const bid = String(row.note.id)
        const fields = eventFieldsOf(row.note)
        const link = {
            bismuthId: bid,
            etag: ev.etag,
            updated: ev.updated,
            sig: signature(fields),
        }
        bs.links[ev.id] = link
        res.relinked++
        if (holdsSame(ev, mapped, toGoogle(fields, timeZone, colorMap))) return
        // Google's version is the one this row was last pulled from: only the row changed.
        const onlyHere = !!ev.updated && localUpdatedOf(row.note) === ev.updated
        if (!onlyHere) res.conflicts++
        const winner = onlyHere ? 'local' : resolveConflict(
            policy,
            localUpdatedOf(row.note),
            ev.updated ?? '',
        )
        if (winner === 'local') {
            link.sig = signature(mapped) // what Google holds, so the row reads as edited: pushed
            return
        }
        applyRemoteToNote(row.note, ev)
        pulled.set(bid, ev)
        unwritten.add(ev.id)
        link.sig = sigOfNote(row.note)
        res.pulledUpdate++
    }

    // `ev`, the event of a linked row. A series this calendar pushed without WKST, on the same first day
    // and otherwise exactly as it writes the row (now, or at the last sync), is its own: it reads as the
    // rule written now, which the next push of the row sends.
    const asOurs = (ev: GEvent, link: { bismuthId: string; sig?: string }): GEvent => {
        if (!ev.recurrence || fromGoogle(ev)) return ev
        const row = byBid.get(link.bismuthId)
        const allDay = !ev.start?.dateTime
        const first = ev.start?.dateTime?.slice(0, 10) ?? ev.start?.date
        for (const rec of [row && eventFieldsOf(row.note).recurrence, lastSynced(link.sig).recurrence])
            if (rec && first === firstOccurrence(rec) && lacksOnlyWkst(ev.recurrence, rec, allDay, timeZone))
                return { ...ev, recurrence: buildRRule(rec, allDay, timeZone) }
        return ev
    }

    // SELF-HEAL: a Google event with no link here that still carries the id of a row belongs to it (manifest lost, crashed
    // mid-sync): it is linked rather than pulled as a duplicate. By row id, since a copy made on Google has the same one.
    const claimed = new Map<string, GEvent[]>()
    const claimStamped = (ev: GEvent): boolean => {
        const bid = readBid(ev)
        if (!bid || !byBid.has(bid)) return false
        // One changed day of a series carries the id of the series' row, and is not its event.
        if (!ev.recurringEventId) claimed.set(bid, [...(claimed.get(bid) ?? []), ev])
        return true
    }

    // Which of several events with a row's id is its own: the one the row was inserted as, else the one made first, since
    // a copy is made later; where Google does not say, one that reads as the row does. The others are copies.
    const ownOf = (bid: string, row: Row | undefined, found: GEvent[]): GEvent => {
        const inserted = found.find(ev => ev.id === secondEventId(bid)) ?? found.find(ev => ev.id === googleEventId(bid))
        if (inserted || found.length === 1) return inserted ?? found[0]
        const content = row && contentOf(row.note, timeZone)
        const differs = (ev: GEvent) => {
            const mapped = fromGoogle(ev)
            return mapped && signature(mapped) === content ? 0 : 1
        }
        const made = (ev: GEvent) => Date.parse(ev.created ?? '')
        return [...found].sort((x, y) => made(x) - made(y) || differs(x) - differs(y))[0]
    }

    // The events of no row here, in the listing (each gets a row) and beyond the time it covers (none does).
    const strangers: Array<{ ev: GEvent; mapped: MappedEvent }> = []
    const outside: typeof strangers = []

    // A row has one event. Any other with its id is a copy made on Google: an event of its own, never this row's, or it
    // would be hidden here, take the row's edits and be deleted with it.
    const relinkStamped = async () => {
        const inListing = new Set(events.map(e => e.id))
        const unlinked = new Set(unlinkedRows().map(r => String(r.note.id)))
        for (const [bid, found] of claimed) {
            // A row that let all its events go has none, unless an earlier try of this sync already pushed one for it.
            const possible = apart.has(bid)
                ? found.filter(ev => ev.id === secondEventId(bid))
                : found
            const own = unlinked.has(bid) && possible.length ? await linkOwn(bid, byBid.get(bid)!, possible) : undefined
            for (const ev of found) {
                const mapped = ev !== own && fromGoogle(ev)
                if (mapped) (inListing.has(ev.id) ? strangers : outside).push({ ev, mapped })
            }
        }
    }

    /** Link a row that has no link to its own event among those with its id. Undefined when all of them are copies. */
    const linkOwn = async (bid: string, row: Row, found: GEvent[]): Promise<GEvent | undefined> => {
        const ev = ownOf(bid, row, found)
        const mapped = fromGoogle(ev)
        // Content that differs may be a copy's, when the event the row was inserted as was deleted on Google. The
        // row does not take it: with no link, Phase B brings its own event back.
        if (
            ev.id !== googleEventId(bid) &&
            ev.id !== secondEventId(bid) &&
            (!mapped || signature(mapped) !== contentOf(row.note, timeZone)) &&
            (await wasDeleted(accessToken, calendarId, googleEventId(bid)))
        )
            return undefined
        if (mapped) adopt(ev, row, mapped)
        // No row can hold it (made several days long on Google). Linked all the same, or the row would be pushed
        // as a second event; with no etag or time, since nothing of it was taken. An event with the id an insert
        // would use needs no link: Google refuses the insert.
        else if (ev.id !== googleEventId(bid)) bs.links[ev.id] = { bismuthId: bid, sig: sigOfNote(row.note) }
        return ev
    }

    // Sync state can hold two links to one row, its event's and a copy's. The row keeps one event; the other loses its link,
    // so Phase A meets it as an event with no link and it gets a row of its own.
    const released = new Map<string, string>() // the event let go → the event its row keeps, itself when it keeps none
    const apart = new Set<string>() // the rows that kept none
    const releaseCopies = async () => {
        const byRow = new Map<string, string[]>()
        for (const [id, link] of Object.entries(bs.links))
            byRow.set(link.bismuthId, [...(byRow.get(link.bismuthId) ?? []), id])
        const inListing = new Map(events.map(e => [e.id, e]))
        for (const [bid, ids] of byRow) {
            if (ids.length < 2) continue
            const found: GEvent[] = []
            for (const id of ids) found.push(inListing.get(id) ?? (await findEvent(accessToken, calendarId, id)))
            const own = keptBy(bid, byBid.get(bid), found)
            for (const ev of found) {
                if (ev !== own) {
                    delete bs.links[ev.id]
                    released.set(ev.id, own?.id ?? ev.id)
                    if (!own) apart.add(bid)
                }
                // Phase A deletes the row of an event that is gone
                if (!inListing.has(ev.id) && (ev !== own || ev.status === 'cancelled')) events.push(ev)
            }
        }
    }

    /** Which of the events linked to one row the row holds: the wrong one would be written over with the row. A copy may
     *  have been linked with the row's own signature, whatever it said itself, so a signature is held against its event.
     *  Undefined when nothing tells: each event then gets a row, and an edit waiting in this row an event of its own. */
    const keptBy = (bid: string, row: Row | undefined, found: GEvent[]): GEvent | undefined => {
        const linkOf = (ev: GEvent) => bs.links[ev.id]
        const contentHeld = (ev: GEvent): MappedEvent | null =>
            ev.start ? fromGoogle({ ...asOurs(ev, linkOf(ev)), status: 'confirmed' }) : null
        // The signature holds the category and Google does not, so each one is tried. False says little: a row is not
        // always word for word what Google makes of it.
        const isTrue = (ev: GEvent): boolean => {
            const held = contentHeld(ev)
            return !!held && categories.some(category => signature({ ...held, category }) === linkOf(ev).sig)
        }
        const isUnchanged = (ev: GEvent) => !!linkOf(ev).updated && ev.updated === linkOf(ev).updated
        const isGone = (ev: GEvent) => ev.status === 'cancelled'
        const rowSig = row && sigOfNote(row.note)
        const rowContent = row && contentOf(row.note, timeZone)
        const isFalse = (ev: GEvent): boolean => {
            const held = isUnchanged(ev) && !isGone(ev) && linkOf(ev).sig === rowSig && contentHeld(ev)
            return !!held && !!rowContent && signature(held) !== rowContent
        }
        const orAll = (some: GEvent[], all: GEvent[]) => (some.length ? some : all)

        const pushed = found.find(ev => ev.id === secondEventId(bid) && !isGone(ev))
        if (pushed) return pushed // only this row is ever inserted under that id
        const first = ownOf(bid, row, found)
        // A copy deleted on Google takes the row with it only when it is sure that the row held the copy.
        const possible = orAll(found.filter(ev => !isFalse(ev) && (ev === first || !isGone(ev) || isTrue(ev))), found)
        const inSync = possible.filter(ev => linkOf(ev).sig === rowSig)
        if (inSync.length) return ownOf(bid, row, orAll(inSync.filter(ev => !isGone(ev)), inSync))
        // The row was edited or deleted here since: it held the content of the link written last, if that is true of it.
        if (new Set(possible.map(ev => linkOf(ev).sig)).size === 1) return ownOf(bid, row, possible)
        // Where Google always wins, a row whose events both changed took the one listed last, which nothing here tells.
        const liveSigs = new Set(possible.filter(ev => !isGone(ev)).map(ev => linkOf(ev).sig))
        if (policy === 'googleWins' && liveSigs.size > 1) return undefined
        const credible = possible.filter(ev => isTrue(ev) || !isUnchanged(ev))
        if (!credible.length) return ownOf(bid, row, possible)
        const latest = credible.reduce((x, y) => ((linkOf(y).updated ?? '') > (linkOf(x).updated ?? '') ? y : x))
        if (!isTrue(latest) && !isGone(latest)) return undefined // changed on Google since: its signature cannot be checked
        return ownOf(bid, row, credible.filter(ev => linkOf(ev).sig === linkOf(latest).sig))
    }

    const unlinkedRows = (): Row[] => {
        const linked = new Set(Object.values(bs.links).map(l => l.bismuthId))
        return rows.filter(r => {
            const bid = String(r.note.id ?? '')
            return bid && !linked.has(bid) && !deleteBids.has(bid)
        })
    }

    // An event that carries no id of a row here (stamping it failed) is an unlinked row's when both say
    // the same: one row each. Returns the events that are no row's.
    const relinkEqual = (found: Array<{ ev: GEvent; mapped: MappedEvent }>) => {
        if (!found.length) return found
        const byContent = new Map<string, Row[]>()
        for (const row of unlinkedRows()) {
            const key = contentOf(row.note, timeZone)
            if (!key) continue
            const same = byContent.get(key)
            if (same) same.push(row)
            else byContent.set(key, [row])
        }
        return found.filter(({ ev, mapped }) => {
            const row = byContent.get(signature(mapped))?.shift()
            if (!row) return true
            adopt(ev, row, mapped) // a colour may still differ
            const stamp = readBid(ev) // a copy still has the id of the row it was copied from
            if (!stamp || byBid.has(stamp)) toStamp.push({ gcalId: ev.id, bid: String(row.note.id) })
            return false
        })
    }

    // ---- Phase A: reconcile remote → local ----
    await releaseCopies()
    for (const listed of events) {
        const link = bs.links[listed.id]
        const ev = link ? asOurs(listed, link) : listed
        if (ev.status === 'cancelled') {
            if (link) {
                if (byBid.has(link.bismuthId)) {
                    deleteBids.add(link.bismuthId)
                    unwritten.add(ev.id)
                    res.deletedLocal++
                }
                delete bs.links[ev.id]
            }
            continue
        }
        const mapped = fromGoogle(ev)
        // Deleted here AND changed on Google since the last sync: a conflict like any other. A
        // deletion carries no time, so only `googleWins` brings the event back.
        if (link && !byBid.has(link.bismuthId) && ev.updated !== link.updated) {
            res.conflicts++
            if (resolveConflict(policy, '', ev.updated ?? '') === 'local') {
                link.etag = ev.etag // Phase C deletes what Google holds now
                link.updated = ev.updated
            } else if (mapped) addRow(ev, link.bismuthId, mapped)
            else delete bs.links[ev.id] // no row can hold it: keep it on Google, forget the link
            continue
        }
        if (!mapped) {
            if (!link) claimStamped(ev)
            res.skipped++
            continue
        }
        if (!link) {
            if (!claimStamped(ev)) strangers.push({ ev, mapped })
            continue
        }
        const row = byBid.get(link.bismuthId)
        if (!row) continue // local row deleted → Phase C
        const remoteChanged = ev.updated !== link.updated
        const localChanged = sigOfNote(row.note) !== link.sig
        if (remoteChanged && localChanged) {
            res.conflicts++
            const winner = resolveConflict(
                policy,
                localUpdatedOf(row.note),
                ev.updated ?? '',
            )
            if (winner === 'remote') {
                applyRemoteToNote(row.note, ev)
                pulled.set(link.bismuthId, ev)
                unwritten.add(ev.id)
                // sig from the WRITTEN note (not `mapped`) so the next sync's sigOfNote matches and
                // doesn't mis-read a preserved category / applied recurrence as a fresh local edit.
                bs.links[ev.id] = {
                    bismuthId: link.bismuthId,
                    etag: ev.etag,
                    updated: ev.updated,
                    sig: sigOfNote(row.note),
                }
                res.pulledUpdate++
            } else {
                // Local wins → keep the row; refresh the etag/updated so Phase B patches cleanly
                // (no 412), but keep the OLD sig so Phase B still recognizes the pending local edit.
                bs.links[ev.id] = {
                    bismuthId: link.bismuthId,
                    etag: ev.etag,
                    updated: ev.updated,
                    sig: link.sig,
                }
            }
        } else if (remoteChanged) {
            applyRemoteToNote(row.note, ev)
            pulled.set(link.bismuthId, ev)
            unwritten.add(ev.id)
            bs.links[ev.id] = {
                bismuthId: link.bismuthId,
                etag: ev.etag,
                updated: ev.updated,
                sig: sigOfNote(row.note),
            }
            res.pulledUpdate++
        }
        // else: only-local or no change → Phase B decides whether to push.
    }

    // Without a sync token the links may be lost, and the listing covers a limited time: a row pulled from an event
    // outside it has no link, and pushing it would make the event a second time. Look through the whole calendar
    // first. Nothing else found there is pulled.
    if (!changesOnly && unlinkedRows().length) {
        const seen = new Set(events.map(e => e.id))
        const wanted = new Set(unlinkedRows().map(r => String(r.note.id)))
        const everything = await listEvents(accessToken, calendarId, { pageSize: 2500 })
        for (const ev of everything.items) {
            if (seen.has(ev.id) || bs.links[ev.id] || ev.status === 'cancelled') continue
            const bid = readBid(ev)
            // One with the id of a linked row is a copy, whose own row may have lost its link; one with an id unknown here
            // is another calendar base's.
            if (bid) {
                if (wanted.has(bid)) claimStamped(ev)
                if (wanted.has(bid) || !byBid.has(bid)) continue
            }
            const mapped = fromGoogle(ev)
            if (mapped) outside.push({ ev, mapped })
        }
    }
    await relinkStamped()
    // After the stamped ones, so that an event never takes the row of another.
    for (const { ev, mapped } of relinkEqual(strangers)) addRow(ev, randomUUID(), mapped)
    relinkEqual(outside)

    // ---- Phase B: push local → remote ----
    const bidToEntry = new Map<
        string,
        { gcalId: string; etag?: string; sig?: string; unread?: boolean }
    >()
    for (const [gcalId, link] of Object.entries(bs.links)) {
        bidToEntry.set(link.bismuthId, {
            gcalId,
            etag: link.etag,
            sig: link.sig,
            unread: !link.etag && !link.updated,
        })
    }
    for (const row of rows) {
        const bid = String(row.note.id ?? '')
        if (!bid || deleteBids.has(bid)) continue
        const fields = eventFieldsOf(row.note)
        let entry = bidToEntry.get(bid)
        // One malformed event (bad recurrence, rejected by Google, etc.) must NOT abort the
        // whole batch — count it and move on. The base file + remaining events still sync.
        try {
            if (entry && sigOfNote(row.note) === entry.sig) continue // unchanged (or already pulled-over)
            // Google holds a version no row can hold. When it holds another, Phase A reads that one.
            if (entry?.unread) {
                res.skipped++
                continue
            }
            // Sent as it reads, this would be a single event, and would end the series on Google.
            if (row.note.recurrence && !fields.recurrence?.type)
                throw createError('PARSE_ERROR', 'its recurrence does not read')
            if (!entry) {
                // Insert with a deterministic id + bismuthId stamp. If the event already exists on
                // Google (lost link / crash), Google returns 409 → re-link instead of duplicating.
                // When a row took over a copy, the event with its deterministic id is another row's: a second id then.
                const holder = bs.links[googleEventId(bid)]?.bismuthId
                const gid = apart.has(bid) || (holder && holder !== bid) ? secondEventId(bid) : googleEventId(bid)
                try {
                    const ev = await insertEvent(
                        accessToken,
                        calendarId,
                        stamped(toGoogle(fields, timeZone, colorMap), bid),
                        gid,
                    )
                    bs.links[ev.id] = {
                        bismuthId: bid,
                        etag: ev.etag,
                        updated: ev.updated,
                        sig: signature(fields),
                    }
                    res.pushedNew++
                    continue
                } catch (e) {
                    if (!(e instanceof DuplicateId)) throw e
                    let ev = await getEvent(accessToken, calendarId, gid)
                    if (ev.status === 'cancelled') {
                        // Google keeps a deleted event's id: a restored row is brought back under it.
                        const body = toGooglePatch(fields, timeZone, colorMap)
                        ev = await patchEvent(
                            accessToken,
                            calendarId,
                            gid,
                            {
                                ...stamped(body, bid),
                                recurrence: body.recurrence ?? [],
                                status: 'confirmed',
                            },
                            ev.etag,
                        )
                        bs.links[gid] = {
                            bismuthId: bid,
                            etag: ev.etag,
                            updated: ev.updated,
                            sig: signature(fields),
                        }
                        res.pushedNew++
                        continue
                    }
                    const mapped = fromGoogle(ev)
                    if (!mapped) {
                        res.skipped++ // no row can hold it: neither written over nor linked
                        continue
                    }
                    adopt(ev, row, mapped)
                    entry = { gcalId: gid, etag: ev.etag, sig: bs.links[gid].sig }
                }
                if (sigOfNote(row.note) === entry.sig) continue // in sync, or Google's was taken
            }
            // A series imported before its rule was refused holds a flattened copy of it: read
            // what Google has before writing over a repeat.
            if (fields.recurrence || lastSynced(entry.sig).repeated) {
                const held = await getEvent(
                    accessToken,
                    calendarId,
                    entry.gcalId,
                )
                if (held.status !== 'cancelled' && !fromGoogle(asOurs(held, { bismuthId: bid, sig: entry.sig }))) {
                    res.skipped++
                    continue
                }
            }
            const patch = stamped(
                toGooglePatch(fields, timeZone, colorMap, entry.sig),
                bid,
            )
            try {
                const ev = await patchEvent(
                    accessToken,
                    calendarId,
                    entry.gcalId,
                    patch,
                    entry.etag,
                )
                bs.links[entry.gcalId] = {
                    bismuthId: bid,
                    etag: ev.etag,
                    updated: ev.updated,
                    sig: signature(fields),
                }
                res.pushedUpdate++
            } catch (e) {
                if (!(e instanceof PreconditionFailed)) throw e
                // Remote moved under us → re-read and resolve.
                res.conflicts++
                const fresh = asOurs(
                    await getEvent(accessToken, calendarId, entry.gcalId),
                    { bismuthId: bid, sig: entry.sig },
                )
                // A version no row can hold (several days, an ordinal rule) is never written over.
                if (fresh.status !== 'cancelled' && !fromGoogle(fresh)) {
                    res.skipped++
                    continue
                }
                const winner = resolveConflict(
                    policy,
                    localUpdatedOf(row.note),
                    fresh.updated ?? '',
                )
                if (winner === 'local') {
                    const ev = await patchEvent(
                        accessToken,
                        calendarId,
                        entry.gcalId,
                        patch,
                        fresh.etag,
                    )
                    bs.links[entry.gcalId] = {
                        bismuthId: bid,
                        etag: ev.etag,
                        updated: ev.updated,
                        sig: signature(fields),
                    }
                    res.pushedUpdate++
                } else {
                    applyRemoteToNote(row.note, fresh)
                    pulled.set(bid, fresh)
                    unwritten.add(entry.gcalId)
                    bs.links[entry.gcalId] = {
                        bismuthId: bid,
                        etag: fresh.etag,
                        updated: fresh.updated,
                        sig: sigOfNote(row.note),
                    }
                    res.pulledUpdate++
                }
            }
        } catch (e) {
            res.failed++
            console.error(
                `[gcal] push failed for event ${bid}: ${(e as Error).message}`,
            )
        }
    }

    // ---- Phase C: local deletions → remote ----
    const currentBids = new Set<string>()
    for (const row of rows)
        if (!deleteBids.has(String(row.note.id ?? '')))
            currentBids.add(String(row.note.id ?? ''))
    for (const row of newRows) currentBids.add(String(row.note.id ?? ''))
    const keepers = new Set(released.values())
    for (const [gcalId, link] of Object.entries(bs.links)) {
        if (currentBids.has(link.bismuthId)) continue
        if (keepers.has(gcalId)) continue // the next sync deletes it, when its copy is sure to have a row
        try {
            await deleteEvent(accessToken, calendarId, gcalId, link.etag)
            delete bs.links[gcalId]
            res.deletedRemote++
        } catch (e) {
            // Precondition failure → remote changed; leave it for the next sync. Any other error
            // → count + continue (one bad delete must not abort the batch).
            let failure = e
            if (e instanceof PreconditionFailed) {
                // A change the listing no longer repeats would leave the etag stale for good. Take
                // the new one when a deletion wins; under `googleWins` the listing restores the row.
                if (resolveConflict(policy, '', '') === 'remote') continue
                try {
                    const fresh = await getEvent(accessToken, calendarId, gcalId)
                    link.etag = fresh.etag
                    link.updated = fresh.updated
                    continue
                } catch (again) {
                    failure = again
                }
            }
            res.failed++
            console.error(
                `[gcal] delete failed for ${gcalId}: ${(failure as Error).message}`,
            )
        }
    }

    // ---- Stamp pulled events so the manifest-loss self-heal can re-link them too ----
    // (Only Bismuth-PUSHED events are stamped on insert; without this, a Google-created event
    // would be re-duplicated after a lost manifest.) Best effort — a failure only weakens the
    // self-heal for that event, no correctness loss.
    const pulledRows = new Map(newRows.map(r => [String(r.note.id), r]))
    for (const { gcalId, bid } of toStamp) {
        const link = bs.links[gcalId]
        if (!link) continue
        try {
            const ev = await patchEvent(
                accessToken,
                calendarId,
                gcalId,
                { extendedProperties: { private: { [BID_PROP]: bid } } },
                link.etag,
            )
            link.etag = ev.etag
            link.updated = ev.updated // keep current so this stamp-patch isn't re-read as a remote edit
            const pulledRow = pulledRows.get(bid)
            if (pulledRow) pulledRow.note.localUpdated = ev.updated // so a lost link still shows which side changed
        } catch {
            /* leave unstamped */
        }
    }

    // ---- Persist ----
    // Only rewrite the base file when rows actually changed. An idle sync (the steady state)
    // must NOT rewrite a byte-identical file — that would trip the vault watcher (SSE re-render +
    // git churn) every interval and widen the window to clobber a concurrent in-app edit.
    // pulledUpdate counts every applyRemoteToNote, so it covers all in-place row mutations.
    // Read again and write under the base's hold, which the app's base edits take too: the
    // sync talked to Google for a while, and an edit made meanwhile must not be overwritten.
    // False when the base was deleted while syncing: there is nothing to write back into.
    const writeBack = (): Promise<boolean> =>
        holdNote(vault, basePath, async () => {
            const now = await readNote(vault, basePath).catch(() => null)
            if (now === null) return false
            assertSyncable(now, basePath) // broken meanwhile: rebuilding it from its rows would drop some
            const merged = now === text ? { text, rows, config } : mergeInto(now, meta, pulled)
            const finalRows = merged.rows
                .filter(r => !deleteBids.has(String(r.note.id ?? '')))
                .concat(newRows.filter(r => !merged.rows.some(m => String(m.note.id ?? '') === String(r.note.id))))
            await writeNote(vault, basePath, reassemble(merged.text, finalRows, merged.config, {
                path: basePath,
                mayRespell: true, // Google has its half already: refusing here would repeat on every sync
            }))
            return true
        })
    let written = false
    try {
        written = !(newRows.length || deleteBids.size || res.pulledUpdate) || (await writeBack())
    } finally {
        // What was pushed stays linked whatever happens. What was pulled and is not in the file
        // goes back as it was, or the next sync takes it for rows deleted here and deletes them
        // on Google; the old sync token lists those changes again.
        if (!written) {
            for (const id of unwritten) {
                if (linksBefore[id]) bs.links[id] = linksBefore[id]
                else delete bs.links[id]
            }
            // A copy linked again goes as its row's event would, so that one stays linked too: the next sync tells them apart.
            for (const own of released.values()) bs.links[own] ??= linksBefore[own]
        } else {
            if (listed.nextSyncToken) bs.syncToken = listed.nextSyncToken // enable next incremental sync
            bs.lastSyncAt = new Date().toISOString()
        }
        writeManifest(manifest, manifestHome)
    }
    return res
}
