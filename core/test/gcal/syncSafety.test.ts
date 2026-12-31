// core/test/gcal/syncSafety.test.ts
// What a sync must never lose: an event on either side. The fake here keeps Google's awkward
// rules, which the plain one in sync.test.ts does not: a PATCH leaves an omitted member as it was
// and merges `start`/`end` member by member (null removes), a start with both `date` and
// `dateTime` is refused, and a deleted event stays as `cancelled` with its id reserved.
import { test, expect, beforeEach, afterEach } from 'bun:test'
import { rmSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir } from '../helpers'
import { syncEvents, type ConflictPolicy } from '../../src/gcal/sync'
import { eventFieldsOf, googleEventId, signature } from '../../src/gcal/map'
import { parseBaseFile } from '../../src/bases/parse'
import { readManifest, writeManifest, manifestKey } from '../../src/gcal/manifest'

const realFetch = globalThis.fetch
let vault: string
let home: string
let tick = 0
const BASE_T = Date.parse('2026-06-23T00:00:00Z')
const nextUpdated = () => new Date(BASE_T + ++tick * 1000).toISOString()

const CONFIG = {
    type: 'base',
    view: 'calendar',
    categories: [{ name: 'Work', color: '#dc2127' }],
}
const FILE = 'cal.base.jsonl'
const path = () => join(vault, FILE)
const read = () => readFileSync(path(), 'utf8')
const rows = () =>
    parseBaseFile(read(), { name: 'cal', path: FILE }).rows.map(r => r.note)
const write = (notes: object[]) =>
    writeFileSync(
        path(),
        [CONFIG, ...notes].map(o => JSON.stringify(o)).join('\n') + '\n',
    )

type Ev = Record<string, any>

function merged(cur: Ev, patch: Ev): Ev {
    const out: Ev = { ...cur }
    for (const [k, v] of Object.entries(patch)) {
        if (v === null) delete out[k]
        else if (k === 'start' || k === 'end') out[k] = merged(out[k] ?? {}, v as Ev)
        else out[k] = v
    }
    return out
}

class Google {
    events = new Map<string, Ev>()
    etag = 0
    version = 0
    writes = 0
    requests = 0
    /** Runs once, after the next listing is answered: what happens while a sync talks to Google. */
    meanwhile?: () => void
    /** Whether a listing leaves out what lies outside the time it asks for, as Google does. */
    windowed = false
    listings = 0
    private inWindow(ev: Ev, q: URLSearchParams): boolean {
        if (!this.windowed || q.get('syncToken')) return true
        const [min, max] = [q.get('timeMin'), q.get('timeMax')]
        const starts = String(ev.start?.date ?? ev.start?.dateTime)
        const ends = ev.recurrence ? '9999' : String(ev.end?.date ?? ev.end?.dateTime)
        return (!min || ends > min) && (!max || starts < max)
    }
    put(id: string, ev: Ev): Ev {
        const next = {
            ...ev,
            id,
            etag: `e${++this.etag}`,
            updated: nextUpdated(),
            _v: ++this.version,
        }
        this.events.set(id, next)
        return next
    }
    seed(id: string, ev: Ev) {
        return this.put(id, {
            status: 'confirmed',
            start: { date: '2026-06-24' },
            end: { date: '2026-06-25' },
            ...ev,
        })
    }
    change(id: string, patch: Ev) {
        return this.put(id, merged(this.events.get(id)!, patch))
    }
    live() {
        return [...this.events.values()].filter(e => e.status !== 'cancelled')
    }
    fetch = (async (input: any, init: any) => {
        const u = new URL(String(input))
        const method = init?.method ?? 'GET'
        const ifMatch = new Headers(init?.headers).get('If-Match')
        const id = u.pathname.match(/\/events\/([^/]+)$/)?.[1]
        const json = (o: unknown) => new Response(JSON.stringify(o))
        const status = (n: number) => new Response('no', { status: n })
        this.requests++
        if (method !== 'GET') this.writes++
        if (method === 'GET' && !id) {
            const since = Number(u.searchParams.get('syncToken')?.slice(1) ?? 0)
            this.listings++
            const gone = u.searchParams.has('syncToken') || u.searchParams.get('showDeleted') === 'true'
            const items = [...this.events.values()].filter(
                e => e._v > since && this.inWindow(e, u.searchParams) && (gone || e.status !== 'cancelled'),
            )
            const out = json({ items, nextSyncToken: `v${this.version}` })
            const run = this.meanwhile
            this.meanwhile = undefined
            run?.()
            return out
        }
        const cur = id ? this.events.get(id) : undefined
        if (method === 'GET') return cur ? json(cur) : status(404)
        if (ifMatch && cur && ifMatch !== cur.etag) return status(412)
        if (method === 'DELETE') {
            if (cur) this.put(id!, { ...cur, status: 'cancelled' })
            return new Response(null, { status: 204 })
        }
        const body = JSON.parse(String(init.body))
        if (method === 'POST' && this.events.has(body.id)) return status(409)
        const next =
            method === 'POST'
                ? { status: 'confirmed', ...body }
                : merged(cur!, body)
        for (const t of [next.start, next.end])
            if (t?.date && t?.dateTime) return status(400)
        return json(this.put(method === 'POST' ? body.id : id!, next))
    }) as unknown as typeof fetch
}

let g: Google
const sync = (policy: ConflictPolicy = 'lastWriteWins') =>
    syncEvents({
        vault,
        basePath: FILE,
        calendarId: 'primary',
        accessToken: 'tok',
        policy,
        timeZone: 'America/New_York',
        manifestHome: home,
    })
const links = () => readManifest(home).bases[manifestKey(vault, FILE)].links

beforeEach(() => {
    vault = tempDir('bismuth-vault-')
    home = tempDir('bismuth-home-')
    write([])
    tick = 0
    g = new Google()
    globalThis.fetch = g.fetch
})
afterEach(() => {
    globalThis.fetch = realFetch
    rmSync(vault, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
})

const loc = (over: object = {}) => ({
    id: 'loc-1',
    title: 'Local',
    date: '2026-06-24',
    startTime: '09:00',
    endTime: '10:00',
    localUpdated: '2026-06-23T00:00:00.000Z',
    ...over,
})
const edit = (over: object) =>
    write(
        rows().map(n => ({
            ...n,
            localUpdated: '2027-01-01T00:00:00.000Z',
            ...over,
        })),
    )

// ── a base that does not read in full ────────────────────────────────────────

const BROKEN: Record<string, (good: string) => string> = {
    'a truncated JSON line': good => good.slice(0, -12),
    'a broken config line': good => good.replace('{', ''),
    'an emptied file': () => '',
}
for (const [what, breakIt] of Object.entries(BROKEN))
    test(`${what} stops the sync before anything is sent`, async () => {
        g.seed('g-a', { summary: 'Alpha' })
        g.seed('g-b', { summary: 'Beta' })
        await sync()
        const broken = breakIt(read())
        writeFileSync(path(), broken)
        const before = g.requests
        await expect(sync()).rejects.toMatchObject({ code: 'PARSE_ERROR' })
        expect(g.requests).toBe(before)
        expect(g.live()).toHaveLength(2)
        expect(read()).toBe(broken)
    })

test('a markdown row list that does not parse stops the sync', async () => {
    const md = '---\ntype: base\nview: calendar\n---\n\n- id: a\n  title: "half\n'
    writeFileSync(join(vault, 'cal.md'), md)
    g.seed('g-a', { summary: 'Alpha' })
    await expect(
        syncEvents({
            vault,
            basePath: 'cal.md',
            calendarId: 'primary',
            accessToken: 'tok',
            policy: 'lastWriteWins',
            timeZone: 'UTC',
            manifestHome: home,
        }),
    ).rejects.toMatchObject({ code: 'PARSE_ERROR' })
    expect(g.requests).toBe(0)
})

test('a base broken while the sync runs: nothing is lost or doubled once it is fixed', async () => {
    g.seed('g-a', { summary: 'Alpha' })
    g.seed('g-gone', { summary: 'Gone soon' })
    await sync()
    write([...rows(), loc()]) // to be pushed
    g.change('g-a', { summary: 'Alpha moved' })
    g.change('g-gone', { status: 'cancelled' })
    g.seed('g-new', { summary: 'New on Google' })
    const good = read()
    const broken = good + '{"id":"half\n'
    g.meanwhile = () => writeFileSync(path(), broken)
    await expect(sync()).rejects.toMatchObject({ code: 'PARSE_ERROR' })
    expect(read()).toBe(broken)
    writeFileSync(path(), good)
    const r = await sync()
    expect(r.deletedRemote).toBe(0)
    expect(r.pushedNew).toBe(0)
    expect(rows().map(n => n.title).sort()).toEqual(['Alpha moved', 'Local', 'New on Google'])
    expect(g.live().map(e => e.summary).sort()).toEqual(['Alpha moved', 'Local', 'New on Google'])
})

test('a base deleted while the sync runs keeps its pulled events on Google once restored', async () => {
    g.seed('g-a', { summary: 'Alpha' })
    await sync()
    const good = read()
    g.seed('g-new', { summary: 'New on Google' })
    g.meanwhile = () => rmSync(path())
    await sync()
    writeFileSync(path(), good)
    await sync()
    expect(g.live().map(e => e.summary).sort()).toEqual(['Alpha', 'New on Google'])
    expect(rows().map(n => n.title).sort()).toEqual(['Alpha', 'New on Google'])
})

// ── deleted here, changed on Google ──────────────────────────────────────────

for (const policy of ['lastWriteWins', 'bismuthWins'] as const)
    test(`${policy}: an event deleted here and changed on Google is deleted by the next sync`, async () => {
        g.seed('g-a', { summary: 'Alpha' })
        await sync(policy)
        write([])
        g.change('g-a', { summary: 'Changed' })
        const r = await sync(policy)
        expect(r.deletedRemote).toBe(1)
        expect(g.live()).toHaveLength(0)
    })

test('googleWins: an event deleted here and changed on Google comes back', async () => {
    g.seed('g-a', { summary: 'Alpha' })
    await sync('googleWins')
    const id = rows()[0].id
    write([])
    g.change('g-a', { summary: 'Changed' })
    await sync('googleWins')
    expect(rows().map(n => [n.id, n.title])).toEqual([[id, 'Changed']])
    expect(g.live()).toHaveLength(1)
    await sync('googleWins')
    expect(g.live()).toHaveLength(1)
})

test('an event that turned unrepresentable on Google can still be deleted here', async () => {
    g.seed('g-a', { summary: 'Alpha' })
    await sync()
    g.change('g-a', { end: { date: '2026-06-29' } }) // several days: skipped on pull
    await sync()
    write([])
    await sync()
    await sync()
    expect(g.live()).toHaveLength(0)
})

test('googleWins: an unrepresentable event deleted here stays on Google', async () => {
    g.seed('g-a', { summary: 'Alpha' })
    await sync('googleWins')
    write([])
    g.change('g-a', { end: { date: '2026-06-29' } })
    await sync('googleWins')
    await sync('googleWins')
    expect(g.live()).toHaveLength(1)
    expect(links()).toEqual({})
})

test('a local edit is never written over a version no row can hold', async () => {
    g.seed('g-a', { summary: 'Alpha' })
    await sync()
    g.change('g-a', { end: { date: '2026-06-29' } })
    await sync()
    edit({ title: 'Edited here' })
    const r = await sync()
    expect(r.skipped).toBe(1)
    expect(g.live()[0].end).toEqual({ date: '2026-06-29' })
    expect(rows()[0].title).toBe('Edited here')
})

// ── restored, cleared and converted ──────────────────────────────────────────

test('a row restored after its delete was synced is visible on Google again', async () => {
    write([loc()])
    await sync()
    const saved = read()
    write([])
    await sync()
    expect(g.live()).toHaveLength(0)
    writeFileSync(path(), saved) // undo
    await sync()
    expect(g.live().map(e => e.summary)).toEqual(['Local'])
    await sync()
    expect(rows()).toHaveLength(1)
})

test('removing a repeat removes it on Google', async () => {
    write([
        loc({
            recurrence: JSON.stringify({ type: 'daily', startDate: '2026-06-24', seriesId: 's' }),
        }),
    ])
    await sync()
    expect(g.live()[0].recurrence).toBeDefined()
    edit({ recurrence: undefined })
    await sync()
    expect(g.live()[0].recurrence ?? []).toEqual([])
})

test('removing a category clears its colour, and a colour picked on Google stays', async () => {
    write([loc({ category: 'Work' })])
    await sync()
    expect(g.live()[0].colorId).toBeDefined()
    edit({ category: undefined })
    await sync()
    expect(g.live()[0].colorId).toBeUndefined()
    g.change(g.live()[0].id, { colorId: '5' })
    await sync()
    edit({ title: 'Renamed' })
    await sync()
    expect(g.live()[0].colorId).toBe('5')
})

test('a timed event turns all-day and back', async () => {
    write([loc()])
    await sync()
    edit({ startTime: undefined, endTime: undefined })
    expect((await sync()).failed).toBe(0)
    expect(g.live()[0].start).toEqual({ date: '2026-06-24' })
    expect(g.live()[0].end).toEqual({ date: '2026-06-25' })
    edit({ startTime: '11:00', endTime: '12:00' })
    expect((await sync()).failed).toBe(0)
    expect(g.live()[0].start).toEqual({ dateTime: '2026-06-24T11:00:00', timeZone: 'America/New_York' })
})

test('a cleared location and description are cleared on Google, not brought back', async () => {
    write([loc({ location: 'Room 1', description: 'Notes' })])
    await sync()
    edit({ location: undefined, description: undefined })
    await sync()
    expect(g.live()[0].location ?? '').toBe('')
    expect(g.live()[0].description ?? '').toBe('')
    await sync()
    expect(rows()[0].location).toBeUndefined()
    expect(rows()[0].description).toBeUndefined()
})

test('a recurrence cell that does not read is not pushed as a single event', async () => {
    write([
        loc({
            recurrence: JSON.stringify({ type: 'daily', startDate: '2026-06-24', seriesId: 's' }),
        }),
    ])
    await sync()
    edit({ recurrence: '{"type":"dai' })
    const r = await sync()
    expect(r.failed).toBe(1)
    expect(g.live()[0].recurrence).toEqual(['RRULE:FREQ=DAILY'])
})

// ── what a pulled change keeps ───────────────────────────────────────────────

const series = (type: string, seriesId = 'local-series', extra: object = {}) =>
    JSON.stringify({ type, startDate: '2026-06-24', seriesId, ...extra })

test("a pulled change keeps the row's seriesId and its other columns", async () => {
    write([loc({ recurrence: series('daily'), room: 'B2' })])
    await sync()
    g.change(g.live()[0].id, { summary: 'Renamed on Google' })
    await sync()
    expect(rows()[0].title).toBe('Renamed on Google')
    expect(JSON.parse(String(rows()[0].recurrence)).seriesId).toBe('local-series')
    expect(rows()[0].room).toBe('B2')
})

// ── a live event that already holds a row's id, with no link ─────────────────

/** The link is gone and the listing will not mention the event: only the insert's 409 finds it. */
function unlink() {
    const m = readManifest(home)
    const bs = m.bases[manifestKey(vault, FILE)]
    bs.links = {}
    bs.syncToken = `v${g.version}`
    writeManifest(m, home)
}
const pushed = async (over: object = {}) => {
    write([loc(over)])
    await sync()
    return g.live()[0].id as string
}

test('409 with equal content links without writing anything', async () => {
    await pushed({ endTime: undefined })
    unlink()
    const before = g.writes
    const r = await sync()
    expect(r).toMatchObject({ relinked: 1, conflicts: 0, pushedUpdate: 0, failed: 0 })
    expect(g.writes).toBe(before + 1) // the refused insert alone
    expect(Object.keys(links())).toHaveLength(1)
})

test('409 with different content, this calendar wins: the row is pushed, repeat removed', async () => {
    const id = await pushed({ recurrence: series('daily') })
    unlink()
    edit({ title: 'Newer here', recurrence: undefined })
    const r = await sync('bismuthWins')
    expect(r).toMatchObject({ conflicts: 1, pushedUpdate: 1 })
    expect(g.events.get(id)!.summary).toBe('Newer here')
    expect(g.events.get(id)!.recurrence ?? []).toEqual([])
})

test('409 with different content, Google wins: the row takes it', async () => {
    const id = await pushed()
    g.change(id, { summary: 'Newer on Google' })
    unlink()
    const r = await sync('googleWins')
    expect(r).toMatchObject({ conflicts: 1, pulledUpdate: 1 })
    expect(rows()[0].title).toBe('Newer on Google')
    expect(g.events.get(id)!.summary).toBe('Newer on Google')
})

test('409 on an event no row can hold: neither side is written', async () => {
    const id = await pushed()
    g.change(id, { end: { dateTime: '2026-06-29T10:00:00' } })
    unlink()
    const before = read()
    const r = await sync('bismuthWins')
    expect(r.skipped).toBe(1)
    expect(g.events.get(id)!.end.dateTime).toBe('2026-06-29T10:00:00')
    expect(read()).toBe(before)
})

test('a lost manifest: a listed event that differs goes through the policy too', async () => {
    const id = await pushed()
    edit({ title: 'Edited while unlinked' })
    rmSync(join(home, '.bismuth', 'gcal', 'sync.json'), { force: true })
    const r = await sync()
    expect(r).toMatchObject({ relinked: 1, conflicts: 1 })
    expect(g.events.get(id)!.summary).toBe('Edited while unlinked')
})

// ── a rule flattened by an earlier import ────────────────────────────────────

for (const what of ['edited', 'no longer repeating'])
    test(`a series Google holds with a rule no row can hold is not written over (${what})`, async () => {
        const id = await pushed({ recurrence: series('monthly') })
        g.change(id, { recurrence: ['RRULE:FREQ=MONTHLY;BYDAY=4WE'] })
        // as an earlier import left it: linked at this version, so no listing and no 412
        const m = readManifest(home)
        const bs = m.bases[manifestKey(vault, FILE)]
        Object.assign(bs.links[id], { etag: g.events.get(id)!.etag, updated: g.events.get(id)!.updated })
        bs.syncToken = `v${g.version}`
        writeManifest(m, home)
        edit(what === 'edited' ? { title: 'Edited' } : { recurrence: undefined })
        const r = await sync()
        expect(r).toMatchObject({ skipped: 1, pushedUpdate: 0, failed: 0 })
        expect(g.events.get(id)!.recurrence).toEqual(['RRULE:FREQ=MONTHLY;BYDAY=4WE'])
        expect(g.events.get(id)!.summary).toBe('Local')
    })

// ── a fortnightly series pushed without WKST ─────────────────────────────────

// Thursday 2026-06-25, also on Tuesdays: the Tuesday comes before the start in a week that begins Monday
const fortnight = (days = [2, 4]) =>
    JSON.stringify({ type: 'biweekly', daysOfWeek: days, startDate: '2026-06-25', endDate: '2026-09-01', seriesId: 'local-series' })

/** A linked series whose rule on Google is the one this calendar writes, without the WKST. */
const pushedWithoutWkst = async (over: object = {}) => {
    const id = await pushed({ date: '2026-06-25', recurrence: fortnight(), ...over })
    const [rule] = g.events.get(id)!.recurrence as string[]
    expect(rule).toContain(';WKST=TH')
    g.change(id, { recurrence: [rule.replace(';WKST=TH', '')] })
    const m = readManifest(home)
    Object.assign(m.bases[manifestKey(vault, FILE)].links[id], { etag: g.events.get(id)!.etag, updated: g.events.get(id)!.updated })
    writeManifest(m, home)
    return id
}
const dates = () => {
    const { startDate, daysOfWeek } = JSON.parse(String(rows()[0].recurrence))
    return { date: rows()[0].date, startDate, daysOfWeek }
}

for (const [kind, over] of Object.entries({ timed: {}, 'all-day': { startTime: undefined, endTime: undefined } })) {
    test(`the ${kind} series this calendar pushed without WKST takes a local edit, and gets its WKST`, async () => {
        const id = await pushedWithoutWkst(over)
        edit({ title: 'Edited' })
        expect(await sync()).toMatchObject({ skipped: 0, pushedUpdate: 1, failed: 0 })
        expect(g.events.get(id)!.summary).toBe('Edited')
        expect(g.events.get(id)!.recurrence[0]).toContain('WKST=TH')
    })

    test(`the ${kind} series this calendar pushed without WKST takes a change made on Google, on the same days`, async () => {
        const id = await pushedWithoutWkst(over)
        const before = dates()
        const writes = g.writes
        g.change(id, { summary: 'Renamed on Google' })
        expect(await sync()).toMatchObject({ skipped: 0, pulledUpdate: 1, failed: 0 })
        expect(rows()[0].title).toBe('Renamed on Google')
        expect(dates()).toEqual(before)
        // nothing to push: the rule waits for the next local edit
        expect(g.writes).toBe(writes)
    })
}

test('other days chosen here reach a series pushed without WKST', async () => {
    const id = await pushedWithoutWkst()
    edit({ recurrence: fortnight([4, 5]) })
    expect(await sync()).toMatchObject({ skipped: 0, pushedUpdate: 1 })
    expect(g.events.get(id)!.recurrence[0]).toContain('BYDAY=TH,FR;WKST=TH')
})

for (const [what, patch] of Object.entries({
    'another end': { recurrence: ['RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH;UNTIL=20270101T045959Z'] },
    'another first day': { start: { dateTime: '2026-07-09T09:00:00' }, end: { dateTime: '2026-07-09T10:00:00' } },
}))
    test(`a WKST-less series with ${what} on Google is left as it is on both sides`, async () => {
        const id = await pushedWithoutWkst()
        g.change(id, patch)
        const held = g.events.get(id)!
        const before = read()
        expect(await sync()).toMatchObject({ skipped: 1, pulledUpdate: 0, pushedUpdate: 0 })
        expect(read()).toBe(before)
        edit({ title: 'Edited' })
        expect(await sync()).toMatchObject({ pushedUpdate: 0 })
        expect(g.events.get(id)).toEqual(held)
    })

// ── a markdown calendar ──────────────────────────────────────────────────────

const mdSync = () =>
    syncEvents({
        vault,
        basePath: 'cal.md',
        calendarId: 'primary',
        accessToken: 'tok',
        policy: 'lastWriteWins',
        timeZone: 'America/New_York',
        manifestHome: home,
    })
const mdPath = () => join(vault, 'cal.md')

test('rows behind a # stop the sync instead of deleting their events on Google', async () => {
    writeFileSync(mdPath(), '---\ntype: base\nview: calendar\n---\n# my plans\n')
    g.seed('g-a', { summary: 'Alpha' })
    g.seed('g-b', { summary: 'Beta' })
    await mdSync()
    const good = readFileSync(mdPath(), 'utf8')
    expect(good).toContain('# my plans')
    const [head, list] = [good.slice(0, good.indexOf('- ')), good.slice(good.indexOf('- '))]
    const one = list.slice(0, list.indexOf('\n- ') + 1)
    const id = /id: (.*)/.exec(one)![1]
    const requests = g.requests
    for (const hidden of [
        list.replace(/^(?=.)/gm, '# '),
        list.replace(/^(?=.)/gm, '## '),
        one.replace(/^(?=.)/gm, '#') + list.slice(one.length),
        `# {id: ${id}, title: a}\n` + list.slice(one.length),
    ]) {
        writeFileSync(mdPath(), head + hidden)
        await expect(mdSync()).rejects.toThrow(/commented out/)
    }
    expect(g.requests).toBe(requests)
    expect(g.live()).toHaveLength(2)
    writeFileSync(mdPath(), `${head}# - id: an example, title: x\n`) // deleted for real, other notes left
    expect((await mdSync()).deletedRemote).toBe(2)
})

for (const [row, hidden] of [
    ['- id: 007\n  title: a\n  date: 2026-06-24\n', '# - id: 007\n#   title: a\n'],
    ['- { title: "Call id: 5", date: 2026-06-24, id: bbb }\n', '# - { title: "Call id: 5", date: 2026-06-24, id: bbb }\n'],
    ['- { title: "call id: &co", id: abc, date: 2026-06-24 }\n', '# - { title: "call id: &co", id: abc, date: 2026-06-24 }\n'],
    ['- id: long-enough\n  title: a\n  date: 2026-06-24\n', '# - id:\n#     long-enough\n#   title: a\n'],
    ['- id: gym:1\n  title: a\n  date: 2026-06-24\n', '# - id: gym:1\n#   title: a\n'],
    ['- id: "a b"\n  title: a\n  date: 2026-06-24\n', '# - id: "a b"\n#   title: a\n'],
    ['- id: &k abc\n  title: a\n  date: 2026-06-24\n', '# - id: &k abc\n#   title: a\n'],
])
    test(`a commented-out row is found however its id is written: ${hidden.split('\n')[0]}`, async () => {
        const head = '---\ntype: base\nview: calendar\n---\n'
        writeFileSync(mdPath(), head + row)
        await mdSync()
        expect(g.live()).toHaveLength(1)
        writeFileSync(mdPath(), head + hidden)
        await expect(mdSync()).rejects.toThrow(/commented out/)
        expect(g.live()).toHaveLength(1)
    })

test('an event cancelled on Google goes, also when another row uses an anchor in it', async () => {
    const row = (id: string, category: string) =>
        `- id: ${id}\n  title: ${id}\n  date: 2026-06-24\n  category: ${category} # about ${id}\n`
    writeFileSync(mdPath(), `---\ntype: base\nview: calendar\n---\n${row('a', '&c Work')}${row('b', '*c')}`)
    await mdSync()
    const gone = g.live().find(e => e.summary === 'a')!
    g.change(gone.id, { status: 'cancelled' })
    expect((await mdSync()).deletedLocal).toBe(1)
    const text = readFileSync(mdPath(), 'utf8')
    expect(text).toContain('category: Work')
    expect(text).toContain('# about b')
    expect(text).not.toContain('title: a')
})

// ---- A lost or damaged sync state ----

const DAY = 86_400_000
/** The day `n` days from now: whether an event is in the listed window depends on the real date. */
const day = (n: number) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10)
const allDay = (n: number) => ({ start: { date: day(n) }, end: { date: day(n + 1) } })
const stampOf = (id: string) => g.events.get(id)!.extendedProperties?.private?.bismuthId
/** The event as this calendar holds it: pulled at the last sync while it was near, and old by now. */
const seedStamped = (id: string, ev: Ev, n: number) =>
    g.seed(id, { ...ev, ...allDay(n), extendedProperties: { private: { bismuthId: `row-${id}` } } })
const rowOf = (id: string, title: string, n: number) => ({ id: `row-${id}`, title, date: day(n) })
const statePath = () => join(home, '.bismuth', 'gcal', 'sync.json')

for (const [what, damage] of Object.entries({
    'is missing': () => {},
    'is cut off': () => writeFileSync(statePath(), '{"bases": {"x'),
    'holds an entry with no links': () =>
        writeFileSync(statePath(), JSON.stringify({ bases: { [manifestKey(vault, FILE)]: { syncToken: 'v1' } } })),
    'holds null for the calendar': () =>
        writeFileSync(statePath(), JSON.stringify({ bases: { [manifestKey(vault, FILE)]: null } })),
    'holds links that are no links': () =>
        writeFileSync(
            statePath(),
            JSON.stringify({ bases: { [manifestKey(vault, FILE)]: { syncToken: 'v2', links: { old: null, far: {} } } } }),
        ),
}))
    test(`the sync state ${what}: events made on Google outside the listed time are not doubled`, async () => {
        g.windowed = true
        seedStamped('old', { summary: 'Old' }, -400)
        seedStamped('far', { summary: 'Far' }, 700)
        write([rowOf('old', 'Old', -400), rowOf('far', 'Far', 700)])
        writeManifest({ bases: {} }, home)
        damage()
        const r = await sync()
        expect(r).toMatchObject({ pushedNew: 0, pulledNew: 0, relinked: 2, failed: 0, deletedRemote: 0 })
        expect(g.live()).toHaveLength(2)
        expect(rows()).toHaveLength(2)
        expect(Object.keys(links()).sort()).toEqual(['far', 'old'])
        // found once: the next sync asks for changes only
        const before = g.listings
        expect(await sync()).toMatchObject({ pushedNew: 0, pushedUpdate: 0, relinked: 0 })
        expect(g.listings).toBe(before + 1)
    })

test('an old event found again takes an edit and a deletion made here', async () => {
    g.windowed = true
    seedStamped('a', { summary: 'A' }, -400)
    seedStamped('b', { summary: 'B' }, -300)
    write([rowOf('a', 'A', -400), rowOf('b', 'B', -300)])
    await sync()
    write([rowOf('a', 'A edited', -400)])
    await sync()
    expect(g.live().map(e => [e.id, e.summary])).toEqual([['a', 'A edited']])
})

test('old events that no row holds stay out, and a new row is still pushed', async () => {
    g.windowed = true
    g.seed('old', { summary: 'Never pulled', ...allDay(-400) })
    write([{ id: 'n1', title: 'New here', date: day(3) }])
    const r = await sync()
    expect(r).toMatchObject({ pushedNew: 1, pulledNew: 0, relinked: 0 })
    expect(rows()).toHaveLength(1)
})

test('with every row linked the whole calendar is not listed', async () => {
    g.windowed = true
    seedStamped('a', { summary: 'A' }, 3)
    write([rowOf('a', 'A', 3)])
    await sync()
    const m = readManifest(home)
    delete m.bases[manifestKey(vault, FILE)].syncToken
    writeManifest(m, home)
    g.listings = 0
    await sync()
    expect(g.listings).toBe(1)
})

for (const [where, n] of [['old', -400], ['near', 3]] as const)
    test(`a lost state: an ${where} event Google never got the row id of is known by its content`, async () => {
        g.windowed = true
        const time = (h: string) => ({ dateTime: `${day(n)}T${h}:00-05:00`, timeZone: 'America/New_York' })
        g.seed('x', { summary: 'Dentist', location: 'Main St', start: time('09:00'), end: time('10:00') })
        write([{ id: 'r1', title: 'Dentist', location: 'Main St', date: day(n), startTime: '09:00', endTime: '10:00', category: 'Home' }])
        const r = await sync()
        expect(r).toMatchObject({ pushedNew: 0, pulledNew: 0, relinked: 1 })
        expect(g.live()).toHaveLength(1)
        expect(rows()).toHaveLength(1)
        expect(stampOf('x')).toBe('r1') // so the next loss finds it whatever its content
    })

test('two equal events and two equal rows pair up one to one, a stamped one with its own row', async () => {
    g.windowed = true
    g.seed('plain', { summary: 'Gym', ...allDay(-200) })
    seedStamped('own', { summary: 'Gym' }, -200)
    write([rowOf('own', 'Gym', -200), { id: 'r2', title: 'Gym', date: day(-200) }])
    expect(await sync()).toMatchObject({ pushedNew: 0, relinked: 2 })
    expect(g.live()).toHaveLength(2)
    expect(Object.fromEntries(Object.entries(links()).map(([k, l]) => [k, l.bismuthId]))).toEqual({
        own: 'row-own',
        plain: 'r2',
    })
})

for (const n of [-400, 3])
    test(`a lost state: an event made several days long on Google is not doubled (${n} days)`, async () => {
        g.windowed = true
        seedStamped('trip', { summary: 'Trip' }, n)
        g.change('trip', { end: { date: day(n + 4) } })
        write([rowOf('trip', 'Trip', n)])
        await sync()
        await sync()
        write([rowOf('trip', 'Trip renamed', n)])
        await sync()
        expect(g.live()).toHaveLength(1)
        expect(g.events.get('trip')).toMatchObject({ summary: 'Trip', end: { date: day(n + 4) } })
        expect(rows()).toHaveLength(1)
        write([])
        await sync()
        expect(g.live()).toHaveLength(0) // deleted here, so deleted there
    })

test('of two old events with the id of one row, only one is linked: deleting the row leaves the copy', async () => {
    g.windowed = true
    const own = { summary: 'A', ...allDay(-400), extendedProperties: { private: { bismuthId: 'abcde1' } } }
    g.seed('copy', own)
    g.seed('abcde1', own)
    write([{ id: 'abcde1', title: 'A', date: day(-400) }])
    expect(await sync()).toMatchObject({ pushedNew: 0, relinked: 1 })
    expect(Object.keys(links())).toEqual(['abcde1'])
    write([])
    await sync()
    expect(g.live().map(e => e.id)).toEqual(['copy'])
})

for (const [how, first, second] of [
    ['made later', { created: '2025-02-01T00:00:00Z' }, { created: '2025-01-01T00:00:00Z' }],
    ['with other content', {}, {}],
] as const)
    test(`a copy ${how} on Google of an event made there is not taken for it`, async () => {
        g.windowed = true
        const stamp = { extendedProperties: { private: { bismuthId: 'row-e' } } }
        g.seed('copy', { summary: 'Dentist', ...allDay(-200), ...stamp, ...first })
        g.seed('e', { summary: 'Dentist', ...allDay(-400), ...stamp, ...second })
        write([rowOf('e', 'Dentist', -400)])
        await sync()
        expect(Object.keys(links())).toEqual(['e'])
        write([])
        await sync()
        expect(g.live().map(e => e.id)).toEqual(['copy'])
    })

for (const days of [1, 3])
    test(`a copy next week, ${days} days long, is not taken for the old event a row was pushed as`, async () => {
        g.windowed = true
        const stamp = { extendedProperties: { private: { bismuthId: 'abcde1' } } }
        g.seed('copy', { summary: 'A', start: { date: day(7) }, end: { date: day(7 + days) }, ...stamp })
        g.seed('abcde1', { summary: 'A', ...allDay(-120), ...stamp })
        write([{ id: 'abcde1', title: 'A', date: day(-120) }])
        const shown = days === 1 // one several days long fits no row
        expect(await sync()).toMatchObject({ pushedNew: 0, pulledNew: shown ? 1 : 0 })
        expect(rows()).toMatchObject([{ id: 'abcde1', date: day(-120) }, ...(shown ? [{ title: 'A', date: day(7) }] : [])])
        write(rows().filter(r => r.id !== 'abcde1'))
        await sync()
        expect(g.live().map(e => e.id)).toEqual(['copy'])
    })

test('a linked row does not take an old copy of its event in a later full listing', async () => {
    g.windowed = true
    const stamp = { extendedProperties: { private: { bismuthId: 'abcde1' } } }
    g.seed('abcde1', { summary: 'Dentist', ...allDay(3), ...stamp })
    g.seed('copy', { summary: 'Dentist', ...allDay(-200), ...stamp })
    write([{ id: 'abcde1', title: 'Dentist', date: day(3) }])
    await sync()
    const m = readManifest(home)
    delete m.bases[manifestKey(vault, FILE)].syncToken
    writeManifest(m, home)
    write([
        { id: 'abcde1', title: 'Dentist moved', date: day(3), localUpdated: '2099-01-01T00:00:00.000Z' },
        { id: 'abcde2', title: 'New', date: day(4) },
    ])
    await sync()
    expect(g.events.get('abcde1')!.summary).toBe('Dentist moved')
    expect(Object.keys(links()).sort()).toEqual(['abcde1', 'abcde2'])
    write([])
    await sync()
    expect(g.live().map(e => e.id)).toEqual(['copy'])
})

test('an edit made here without a time is kept when Google did not change', async () => {
    g.windowed = true
    g.seed('x', { summary: 'Dentist', ...allDay(3) })
    await sync()
    write(rows().map(r => ({ ...r, title: 'Dentist at 5' })))
    writeManifest({ bases: {} }, home)
    expect(await sync()).toMatchObject({ conflicts: 0, pushedUpdate: 1, pushedNew: 0 })
    expect(rows()).toMatchObject([{ title: 'Dentist at 5' }])
    expect(g.live().map(e => e.summary)).toEqual(['Dentist at 5'])
})

for (const days of [1, 7])
    test(`a copy ${days} days long does not replace a row whose own event was deleted on Google`, async () => {
        g.windowed = true
        const stamp = { extendedProperties: { private: { bismuthId: 'abcde1' } } }
        g.seed('abcde1', { summary: 'A', status: 'cancelled', ...allDay(3), ...stamp })
        g.seed('copy', { summary: 'A copy', start: { date: day(30) }, end: { date: day(30 + days) }, ...stamp })
        write([{ id: 'abcde1', title: 'A', date: day(3), localUpdated: '2026-01-01T00:00:00.000Z' }])
        await sync()
        const shown = days === 1 // one several days long fits no row
        expect(rows()).toMatchObject([
            { id: 'abcde1', title: 'A', date: day(3) },
            ...(shown ? [{ title: 'A copy', date: day(30) }] : []),
        ])
        expect(g.events.get('copy')).toMatchObject({ summary: 'A copy' })
        expect(Object.keys(links()).sort()).toEqual(shown ? ['abcde1', 'copy'] : ['abcde1'])
        write(rows().filter(r => r.id !== 'abcde1'))
        await sync()
        expect(g.live().map(e => e.id)).toEqual(['copy'])
    })

test('an old event with the id of a row elsewhere is not taken for an equal row', async () => {
    g.windowed = true
    seedStamped('theirs', { summary: 'Gym' }, -400)
    write([{ id: 'mine1', title: 'Gym', date: day(-400) }])
    await sync()
    expect(links()).not.toHaveProperty('theirs')
    write([])
    await sync()
    expect(g.live().map(e => e.id)).toEqual(['theirs'])
})

for (const n of [-400, 3]) {
    test(`a change made on Google while the state was lost reaches the row (${n} days)`, async () => {
        g.windowed = true
        seedStamped('x', { summary: 'X', location: 'New place' }, n)
        write([{ ...rowOf('x', 'X', n), localUpdated: '2026-01-01T00:00:00.000Z' }])
        expect(await sync()).toMatchObject({ conflicts: 1, pulledUpdate: 1, pushedNew: 0 })
        expect(rows()).toMatchObject([{ id: 'row-x', location: 'New place' }])
        expect(g.live()).toHaveLength(1)
    })
    test(`a change made here while the state was lost reaches Google (${n} days)`, async () => {
        g.windowed = true
        seedStamped('x', { summary: 'X' }, n)
        write([{ ...rowOf('x', 'X edited', n), localUpdated: '2099-01-01T00:00:00.000Z' }])
        expect(await sync()).toMatchObject({ conflicts: 1, pushedUpdate: 1, pushedNew: 0 })
        expect(g.live().map(e => e.summary)).toEqual(['X edited'])
    })
}

test('an event too long for a row that is made one day again syncs again', async () => {
    g.windowed = true
    seedStamped('trip', { summary: 'Trip' }, 3)
    g.change('trip', { end: { date: day(9) } })
    write([rowOf('trip', 'Trip', 3)])
    await sync()
    g.change('trip', { end: { date: day(4) }, summary: 'Trip, short' })
    await sync()
    expect(rows()).toMatchObject([{ id: 'row-trip', title: 'Trip, short' }])
    expect(g.live()).toHaveLength(1)
})

test('one changed day of a series, which carries the stamp of the series, is not taken for it', async () => {
    g.windowed = true
    const stamp = { extendedProperties: { private: { bismuthId: 'row-s' } } }
    g.seed('s_1', { summary: 'Standup moved', recurringEventId: 's', ...allDay(2), ...stamp })
    g.seed('s', { summary: 'Standup', recurrence: ['RRULE:FREQ=DAILY'], ...allDay(-400), ...stamp })
    write([
        {
            ...rowOf('s', 'Standup', -400),
            recurrence: JSON.stringify({ type: 'daily', startDate: day(-400), seriesId: 's' }),
        },
    ])
    await sync()
    expect(Object.keys(links())).toEqual(['s'])
    expect(g.live()).toHaveLength(2)
})

test('a listing of the whole calendar that fails stops the sync before anything is sent', async () => {
    g.windowed = true
    seedStamped('old', { summary: 'Old' }, -400)
    write([rowOf('old', 'Old', -400)])
    const answer = g.fetch
    let n = 0
    globalThis.fetch = (async (input: any, init: any) => {
        if (/\/events\?/.test(String(input)) && ++n === 2) return new Response('busy', { status: 503 })
        return answer(input, init)
    }) as unknown as typeof fetch
    await expect(sync()).rejects.toThrow('503')
    expect(g.writes).toBe(0)
    globalThis.fetch = answer
    expect(await sync()).toMatchObject({ pushedNew: 0, relinked: 1 })
    expect(g.live()).toHaveLength(1)
})

// ---- An event duplicated on Google, which gives the copy the row id of the first ----

const rowIdOf = (id: string) => links()[id]?.bismuthId
/** A synced event made here or on Google, then duplicated there with `change`. */
async function copied(madeHere: boolean, change: Ev = {}) {
    if (madeHere) write([{ id: 'abcde1', title: 'Gym', date: day(3) }])
    else g.seed('abcde1', { summary: 'Gym', ...allDay(3), created: '2025-01-01T00:00:00Z' })
    await sync()
    const { id: _, ...first } = g.events.get('abcde1')!
    g.seed('copy', { ...first, created: '2025-02-01T00:00:00Z', ...change })
}

for (const madeHere of [true, false]) {
    const where = madeHere ? 'here' : 'on Google'
    test(`a copy of an event made ${where} is an event of its own: edits and a deletion of the first leave it`, async () => {
        await copied(madeHere, allDay(5))
        expect(await sync()).toMatchObject({ pulledNew: 1, pushedNew: 0, pushedUpdate: 0, deletedRemote: 0 })
        expect(rows()).toMatchObject([{ title: 'Gym', date: day(3) }, { title: 'Gym', date: day(5) }])
        const [first, copy] = rows()
        expect(copy.id).not.toBe(first.id)
        expect(stampOf('copy')).toBe(copy.id) // so a lost state finds each again
        g.writes = 0
        expect(await sync()).toMatchObject({ pulledNew: 0, pulledUpdate: 0 })
        expect(g.writes).toBe(0)

        write([{ ...first, title: 'Gym moved', localUpdated: '2099-01-01T00:00:00.000Z' }, copy])
        await sync()
        expect([g.events.get('abcde1')!.summary, g.events.get('copy')!.summary]).toEqual(['Gym moved', 'Gym'])
        g.change('copy', { summary: 'Swim' })
        await sync()
        expect(rows().map(r => r.title)).toEqual(['Gym moved', 'Swim'])
        write(rows().filter(r => r.id === copy.id))
        await sync()
        expect(g.live().map(e => e.id)).toEqual(['copy'])
        expect(rows()).toMatchObject([{ id: copy.id, title: 'Swim' }])
    })
}

test('two copies of one event, one of them unchanged, are two events', async () => {
    await copied(true)
    g.seed('copy2', { ...g.events.get('copy')!, ...allDay(9) })
    expect(await sync()).toMatchObject({ pulledNew: 2 })
    expect(new Set(rows().map(r => r.id)).size).toBe(3)
    expect(rows().map(r => r.date)).toEqual([day(3), day(3), day(9)])
})

test('an event duplicated on Google and then deleted there leaves its copy', async () => {
    await copied(true, allDay(5))
    g.change('abcde1', { status: 'cancelled' })
    expect(await sync()).toMatchObject({ deletedLocal: 1, pulledNew: 1, deletedRemote: 0 })
    expect(rows()).toMatchObject([{ title: 'Gym', date: day(5) }])
    await sync()
    expect(g.live().map(e => e.id)).toEqual(['copy'])
})

test('a copy several days long stays off the calendar, and stays on Google when the first is deleted here', async () => {
    await copied(true, { end: { date: day(8) } })
    expect(await sync()).toMatchObject({ pulledNew: 0, skipped: 1 })
    write([])
    await sync()
    expect(g.live().map(e => e.id)).toEqual(['copy'])
})

test('a lost state after a copy: each event finds its own row', async () => {
    await copied(true, allDay(5))
    await sync()
    const before = rows()
    writeManifest({ bases: {} }, home)
    expect(await sync()).toMatchObject({ relinked: 2, pulledNew: 0, pushedNew: 0 })
    expect(rows()).toEqual(before)
    expect([rowIdOf('abcde1'), rowIdOf('copy')]).toEqual(before.map(r => String(r.id)))
})

test('a lost state, a copy that never got the id of its row: it is linked to it, not doubled', async () => {
    await copied(true, allDay(5))
    await sync()
    const before = rows()
    g.change('copy', { extendedProperties: { private: { bismuthId: 'abcde1' } } })
    writeManifest({ bases: {} }, home)
    expect(await sync()).toMatchObject({ relinked: 2, pulledNew: 0, pushedNew: 0 })
    expect(rowIdOf('copy')).toBe(String(before[1].id))
    expect(stampOf('copy')).toBe(before[1].id)
})

test('a copy whose row could not be written comes with the next sync', async () => {
    await copied(true, allDay(5))
    const whole = read()
    g.meanwhile = () => writeFileSync(path(), '{"type":"base"\n{oops\n')
    await expect(sync()).rejects.toThrow()
    writeFileSync(path(), whole)
    await sync()
    expect(rows().map(r => r.date)).toEqual([day(3), day(5)])
    expect(g.live()).toHaveLength(2)
})

/** The state an older sync left: the copy linked to the first one's row, as in sync. */
async function hidden(change: Ev = {}) {
    await copied(true, change)
    const m = readManifest(home)
    const bs = m.bases[manifestKey(vault, FILE)]
    const copy = g.events.get('copy')!
    bs.links.copy = { ...bs.links.abcde1, etag: copy.etag, updated: copy.updated }
    bs.syncToken = `v${g.version}` // Google has no more news of it
    writeManifest(m, home)
}

test('a copy hidden by an earlier sync is shown, and nothing of either is written over', async () => {
    await hidden(allDay(5))
    expect(await sync()).toMatchObject({ pulledNew: 1, pushedNew: 0, pushedUpdate: 0, deletedRemote: 0 })
    expect(rows()).toMatchObject([{ id: 'abcde1', date: day(3) }, { title: 'Gym', date: day(5) }])
    g.requests = 0
    await sync()
    expect(g.requests).toBe(1) // healed: only the listing
    write(rows().slice(1))
    await sync()
    expect(g.live().map(e => e.id)).toEqual(['copy'])
})

test('a hidden copy the row took a change from keeps the row; the first event comes back with its own words', async () => {
    await hidden()
    const m = readManifest(home)
    const bs = m.bases[manifestKey(vault, FILE)]
    g.change('copy', { summary: 'Swim', ...allDay(5) })
    write([{ id: 'abcde1', title: 'Swim', date: day(5) }])
    bs.links.copy = {
        bismuthId: 'abcde1',
        etag: g.events.get('copy')!.etag,
        updated: g.events.get('copy')!.updated,
        sig: signature({ title: 'Swim', date: day(5) }),
    }
    bs.syncToken = `v${g.version}`
    writeManifest(m, home)
    await sync()
    expect(g.events.get('abcde1')).toMatchObject({ summary: 'Gym', start: { date: day(3) } })
    expect(g.events.get('copy')).toMatchObject({ summary: 'Swim', start: { date: day(5) } })
    expect(rows().map(r => [r.title, r.date])).toEqual([['Swim', day(5)], ['Gym', day(3)]])
    expect(rowIdOf('copy')).toBe('abcde1')
})

test('an edit made here while a copy is hidden goes to the first event alone', async () => {
    await hidden()
    write([{ id: 'abcde1', title: 'Gym moved', date: day(3), localUpdated: '2099-01-01T00:00:00.000Z' }])
    await sync()
    expect(g.live().map(e => [e.id, e.summary]).sort()).toEqual([['abcde1', 'Gym moved'], ['copy', 'Gym']])
    expect(rows().map(r => r.title)).toEqual(['Gym moved', 'Gym'])
})

test('a row deleted here while a copy is hidden deletes its own event alone', async () => {
    await hidden(allDay(5))
    write([])
    expect(await sync()).toMatchObject({ deletedRemote: 0, pulledNew: 1 })
    expect(await sync()).toMatchObject({ deletedRemote: 1, pulledNew: 0 }) // once the copy is sure to have a row
    expect(g.live().map(e => e.id)).toEqual(['copy'])
    expect(rows()).toMatchObject([{ title: 'Gym', date: day(5) }])
})

for (const gone of ['abcde1', 'copy'])
    test(`${gone} deleted on Google while the copy is hidden leaves the other`, async () => {
        await hidden(allDay(5))
        g.change(gone, { status: 'cancelled' })
        await sync()
        await sync()
        const left = gone === 'copy' ? 'abcde1' : 'copy'
        expect(g.live().map(e => e.id)).toEqual([left])
        expect(rows().map(r => r.date)).toEqual([day(left === 'copy' ? 5 : 3)])
    })

test('a hidden copy Google no longer knows is forgotten', async () => {
    await hidden()
    g.events.delete('copy')
    expect(await sync()).toMatchObject({ failed: 0, pulledNew: 0, deletedRemote: 0 })
    expect(Object.keys(links())).toEqual(['abcde1'])
    expect(rows()).toHaveLength(1)
})

test('a hidden copy that cannot be read stops the sync before anything is sent', async () => {
    await hidden()
    const answer = g.fetch
    globalThis.fetch = (async (input: any, init: any) =>
        /\/events\/copy$/.test(String(input)) ? new Response('busy', { status: 503 }) : answer(input, init)) as unknown as typeof fetch
    write([])
    g.writes = 0
    await expect(sync()).rejects.toThrow('503')
    expect(g.writes).toBe(0)
    globalThis.fetch = answer
    await sync()
    await sync()
    expect(g.live().map(e => e.id)).toEqual(['copy'])
})

for (const policy of ['lastWriteWins', 'googleWins', 'bismuthWins'] as const)
    for (const category of [undefined, 'Work'])
        test(`a copy linked as if it said what its row did does not take the row (${policy}, ${category ?? 'no category'})`, async () => {
            write([{ id: 'abcde1', title: 'Gym', date: day(3), category }])
            await sync(policy)
            const { id: _, ...first } = g.events.get('abcde1')!
            const copy = g.seed('copy', { ...first, ...allDay(5) })
            const edited = { id: 'abcde1', title: 'Edited', date: day(3), category: 'Home', localUpdated: '2099-01-01T00:00:00.000Z' }
            write([edited])
            const m = readManifest(home)
            const bs = m.bases[manifestKey(vault, FILE)]
            bs.links.copy = { bismuthId: 'abcde1', etag: copy.etag, updated: copy.updated, sig: signature(edited) }
            bs.syncToken = `v${g.version}`
            writeManifest(m, home)
            await sync(policy)
            await sync(policy)
            const said = (e: Ev) => [e.id, e.summary, e.start.date]
            expect(g.live().map(said).sort()).toEqual([['abcde1', 'Edited', day(3)], ['copy', 'Gym', day(5)]])
            expect(rows().map(r => [r.title, r.date])).toEqual([['Edited', day(3)], ['Gym', day(5)]])
        })

for (const how of ['broken', 'removed'] as const)
    test(`a hidden copy survives its row deleted here and the base ${how} during the sync`, async () => {
        await hidden(allDay(5))
        write([])
        const whole = read()
        g.meanwhile = () => (how === 'broken' ? writeFileSync(path(), '{"type":"base"\n{oops\n') : rmSync(path()))
        await sync().catch(() => {})
        writeFileSync(path(), whole)
        await sync()
        await sync()
        expect(g.live().map(e => e.id)).toEqual(['copy'])
        expect(rows()).toMatchObject([{ title: 'Gym', date: day(5) }])
    })

test('a row that kept a copy, deleted here and brought back, takes no event of another row', async () => {
    await hidden()
    g.change('copy', { summary: 'Swim', ...allDay(5) })
    write([{ id: 'abcde1', title: 'Swim', date: day(5) }])
    const m = readManifest(home)
    const bs = m.bases[manifestKey(vault, FILE)]
    const { etag, updated } = g.events.get('copy')!
    bs.links.copy = { bismuthId: 'abcde1', etag, updated, sig: signature({ title: 'Swim', date: day(5) }) }
    bs.syncToken = `v${g.version}`
    writeManifest(m, home)
    await sync()
    const both = rows()
    for (let i = 0; i < 2; i++) {
        write(both.filter(r => r.id !== 'abcde1'))
        await sync()
        write(both.map(r => ({ ...r, localUpdated: '2020-01-01T00:00:00.000Z' })))
        await sync()
    }
    expect(rows().map(r => [r.id, r.title])).toEqual(both.map(r => [r.id, r.title]))
    expect(g.live().map(e => e.summary).sort()).toEqual(['Gym', 'Swim'])
})

for (const change of [{}, allDay(5)])
    test(`the first event gone from Google with no word of it, a copy ${'start' in change ? 'moved' : 'unchanged'}: the copy is shown as it is`, async () => {
        await hidden(change)
        g.events.delete('abcde1')
        await sync()
        await sync()
        expect(g.live().map(e => e.id)).toEqual(['copy'])
        expect(rows()).toMatchObject([{ title: 'Gym', date: day('start' in change ? 5 : 3) }])
        expect(rows()).toHaveLength(1)
    })

test('an event and its hidden copy both gone from Google do not come back', async () => {
    await hidden()
    for (const id of ['abcde1', 'copy']) g.change(id, { status: 'cancelled' })
    const m = readManifest(home)
    m.bases[manifestKey(vault, FILE)].syncToken = `v${g.version}`
    writeManifest(m, home)
    await sync()
    await sync()
    expect(g.live()).toHaveLength(0)
    expect(rows()).toHaveLength(0)
})

test('an old copy that never got the id of its row, and lost its link: it is linked again, not doubled', async () => {
    g.windowed = true
    await copied(true, allDay(5))
    await sync()
    const mine = String(rows()[1].id)
    g.change('copy', { ...allDay(-300), extendedProperties: { private: { bismuthId: 'abcde1' } } })
    write(rows().map(r => (r.id === mine ? { ...r, date: day(-300) } : r)))
    const m = readManifest(home)
    delete m.bases[manifestKey(vault, FILE)].links.copy
    delete m.bases[manifestKey(vault, FILE)].syncToken
    writeManifest(m, home)
    expect(await sync()).toMatchObject({ pushedNew: 0 })
    expect(rowIdOf('copy')).toBe(mine)
    expect(g.live()).toHaveLength(2)
})

// A row is not always word for word what Google makes of it.
const SHAPES = {
    'all day': {},
    'no end time': { startTime: '09:00' },
    'spaces around its title': { title: ' Gym ' },
    'a category no longer listed': { category: 'Old' },
    'a weekly repeat that starts off its days': {
        recurrence: JSON.stringify({
            type: 'weekly',
            startDate: day(3),
            daysOfWeek: [(new Date(`${day(3)}T12:00:00Z`).getUTCDay() + 1) % 7],
            seriesId: 's',
        }),
    },
}
for (const [shape, over] of Object.entries(SHAPES)) {
    const row = { id: 'abcde1', title: 'Gym', date: day(3), notes: 'mine', ...over }
    /** The row synced, and a copy of its event linked to it the way an older sync did, when the row said `linked`. */
    const older = async (linked: Ev, copyChange: Ev = {}) => {
        write([row])
        await sync()
        const { id: _, ...first } = g.events.get('abcde1')!
        const copy = g.seed('copy', { ...first, ...copyChange })
        write([linked])
        const m = readManifest(home)
        const bs = m.bases[manifestKey(vault, FILE)]
        bs.links.copy = { bismuthId: 'abcde1', etag: copy.etag, updated: copy.updated, sig: signature(eventFieldsOf(linked)) }
        bs.syncToken = `v${g.version}`
        writeManifest(m, home)
    }
    const edited = { ...row, title: 'Edited', localUpdated: '2099-01-01T00:00:00.000Z' }
    const told = (id: string) => String(g.events.get(id)!.summary).trim()
    const both = async (first: string, copy: string) => {
        await sync()
        await sync()
        expect([told('abcde1'), told('copy')]).toEqual([first, copy])
        expect(rows().find(r => r.id === 'abcde1')).toMatchObject({ notes: 'mine' })
        expect(rowIdOf('abcde1')).toBe('abcde1')
        expect(rows()).toHaveLength(2)
    }

    test(`a hidden copy changed on Google, the row edited here (${shape}): each keeps its own`, async () => {
        await older(row)
        g.change('copy', { summary: 'Swim', location: 'Pool' })
        write([edited])
        await both('Edited', 'Swim')
    })
    test(`a copy linked with an edit it never had (${shape}): the edit reaches the first event`, async () => {
        await older(edited, { summary: 'Copy words' })
        await both('Edited', 'Copy words')
    })
    test(`a copy linked with an edit it never had, and the row edited again (${shape})`, async () => {
        await older(edited, { summary: 'Copy words' })
        write([{ ...edited, title: 'Edited twice' }])
        await both('Edited twice', 'Copy words')
    })
    for (const how of ['deleted', 'unknown'])
        for (const pending of [false, true])
            test(`a hidden copy ${how} on Google (${shape}, ${pending ? 'an edit waiting' : 'no edit'}) leaves the row as it is`, async () => {
                await older(pending ? edited : row, pending ? { summary: 'Copy words' } : {})
                if (how === 'deleted') g.change('copy', { status: 'cancelled' })
                else g.events.delete('copy')
                await sync()
                await sync()
                expect(rows()).toMatchObject([pending ? edited : row])
                expect(rows()).toHaveLength(1)
                expect(told('abcde1')).toBe(pending ? 'Edited' : 'Gym')
            })
}

test('a row inserted under its second id is found by it after a lost state', async () => {
    const id2 = googleEventId('abcde1/2')
    const stamp = { extendedProperties: { private: { bismuthId: 'abcde1' } } }
    g.seed('abcde1', { summary: 'Gym', status: 'cancelled', ...allDay(3), ...stamp })
    g.seed(id2, { summary: 'Swim', ...allDay(5), ...stamp })
    write([{ id: 'abcde1', title: 'Swim edited', date: day(5), localUpdated: '2099-01-01T00:00:00.000Z' }])
    await sync()
    expect(g.live().map(e => [e.id, e.summary])).toEqual([[id2, 'Swim edited']])
    expect(rows()).toHaveLength(1)
})

/** Under googleWins, an earlier sync's row with both its events changed on Google since: nothing tells which it holds. */
async function bothChanged(first: Ev = {}) {
    await hidden()
    const events = [g.change('abcde1', { summary: 'First changed' }), g.change('copy', { summary: 'Copy changed' })]
    const m = readManifest(home)
    const bs = m.bases[manifestKey(vault, FILE)]
    for (const ev of events)
        bs.links[ev.id] = { bismuthId: 'abcde1', etag: ev.etag, updated: ev.updated, sig: signature({ title: ev.summary, date: day(3) }) }
    bs.syncToken = `v${g.version}`
    writeManifest(m, home)
    if (first.end) g.change('abcde1', first)
    const { id: _, ...fresh } = g.events.get('copy')!
    g.seed('copy2', { ...fresh, summary: 'New copy', created: '2025-03-01T00:00:00Z' })
}
const editedRow = (title: string) => ({ id: 'abcde1', title, date: day(3), localUpdated: '2099-01-01T00:00:00.000Z' })
const failOnce = async (how: 'broken' | 'removed') => {
    const whole = read()
    g.meanwhile = () => (how === 'broken' ? writeFileSync(path(), '{"type":"base"\n{oops\n') : rmSync(path()))
    await sync('googleWins').catch(() => {})
    writeFileSync(path(), whole)
}
const settled = async (all: string[], held = all) => {
    for (let i = 0; i < 3; i++) await sync('googleWins')
    expect(g.live().map(e => e.summary).sort()).toEqual([...all].sort())
    expect(rows().map(r => r.title).sort()).toEqual([...held].sort())
    expect(Object.keys(links())).toHaveLength(held.length)
}
const THREE = ['Copy changed', 'First changed', 'New copy']

for (const act of ['edited', 'deleted'])
    for (const fails of [undefined, 'broken', 'removed'] as const)
        test(`googleWins, a hidden copy and its first event both changed, the row then ${act} here${fails ? `, the base ${fails} meanwhile` : ''}: neither is lost`, async () => {
            await bothChanged()
            write(act === 'edited' ? [editedRow('Edited')] : [])
            if (fails) await failOnce(fails)
            await settled(act === 'edited' ? [...THREE, 'Edited'] : THREE)
        })

test('the same, the row edited once more after a sync that could not write the base', async () => {
    await bothChanged()
    write([editedRow('Edited')])
    await failOnce('broken')
    write([editedRow('Edited twice')])
    await settled([...THREE, 'Edited twice'])
})

test('the same, the first event several days long: the edit still gets an event', async () => {
    await bothChanged({ end: { date: day(8) } })
    write([editedRow('Edited')])
    await settled([...THREE, 'Edited'], ['Copy changed', 'New copy', 'Edited'])
})

for (const policy of ['lastWriteWins', 'bismuthWins'] as const)
    test(`a copy linked with words it never had and changed on Google since is not deleted with the row (${policy})`, async () => {
        write([{ id: 'abcde1', title: 'Gym', date: day(3), startTime: '09:00' }])
        await sync(policy)
        const { id: _, ...first } = g.events.get('abcde1')!
        const copy = g.seed('copy', first)
        const m = readManifest(home)
        const bs = m.bases[manifestKey(vault, FILE)]
        const sig = signature({ title: 'Edited', date: day(3), startTime: '09:00' })
        bs.links.copy = { bismuthId: 'abcde1', etag: copy.etag, updated: copy.updated, sig }
        bs.syncToken = `v${g.version}`
        writeManifest(m, home)
        g.change('copy', { summary: 'Swim' })
        write([])
        for (let i = 0; i < 3; i++) await sync(policy)
        expect(g.live().map(e => e.summary)).toContain('Swim')
        expect(rows().map(r => r.title)).toContain('Swim')
    })
