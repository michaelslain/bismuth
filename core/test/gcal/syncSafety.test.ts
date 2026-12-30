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
        expect(await sync()).toMatchObject({ pushedNew: 0, pulledNew: 0 })
        expect(rows()).toMatchObject([{ id: 'abcde1', date: day(-120) }])
        write([])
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
        expect(rows()).toMatchObject([{ id: 'abcde1', title: 'A', date: day(3) }])
        expect(g.events.get('copy')).toMatchObject({ summary: 'A copy' })
        expect(Object.keys(links())).toEqual(['abcde1'])
        write([])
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
