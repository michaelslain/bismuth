// Child process of daemonViews.test.ts: mounts the real inbox and daemon views over a fake transport,
// moves the clock and drives the reply field, and prints what was left on screen. It needs Solid's
// browser build (`bun --conditions=browser`), which bun's test runner does not load.
import { settle, host } from '../bases/_solidDom'
import type { DaemonPage } from '../../../core/src/daemonPages'

const { createSignal } = await import('solid-js')
const { createComponent, render } = await import('solid-js/web')
const { setTransport } = await import('../api')
const { fakeTransport } = await import('../ui/_fakeTransport')
const { refreshDaemonPages, dueCount, inboxPages } = await import('./daemonInboxApi')
const { default: DaemonInbox } = await import('./DaemonInbox')
const { default: DaemonCrons } = await import('./DaemonCrons')
const { default: DaemonLog } = await import('./DaemonLog')
const { InboxPageView } = await import('../InboxPageView')
const { DaemonOwnerModal } = await import('./DaemonOwnerModal')

const realNow = Date.now
let skew = 0
Date.now = () => realNow() + skew
const MINUTE = 60_000
const iso = (offset: number) => new Date(Date.now() + offset).toISOString()

const page = (name: string, over: Partial<DaemonPage> = {}): DaemonPage =>
    ({
        path: `.daemon/pages/${name}.md`,
        title: name,
        status: 'pending',
        createdAt: iso(-MINUTE),
        actions: [{ id: 'send', label: 'Send', kind: 'primary' }],
        ...over,
    }) as DaemonPage

let pages: DaemonPage[] = []
let replyFails = false
let statusFails = false
const base = fakeTransport({})
setTransport({
    ...base,
    getJson: async <T>(path: string): Promise<T> => {
        if (path === '/daemon/pages') return structuredClone(pages) as T
        if (path === '/daemon/status' && statusFails) throw new Error('backend restarting')
        if (path === '/daemon/devices')
            return { devices: [{ deviceId: 'a', label: 'laptop', lastSeenISO: iso(-4 * MINUTE) }] } as T
        return base.getJson<T>(path)
    },
    postJson: async <T>(path: string, body: unknown): Promise<T> => {
        if (path !== '/daemon/pages/reply') return base.postJson<T>(path, body)
        if (replyFails) throw new Error('backend restarting')
        return { status: 'working', alreadyResolved: false } as T
    },
})

/** What the app does on a timer. */
const poll = async () => {
    await refreshDaemonPages()
    await settle()
}
function mount(view: () => any) {
    const el = host()
    const dispose = render(view, el)
    return { el, done: () => (dispose(), el.remove()) }
}
const rows = (el: Element) => [...el.querySelectorAll('[data-testid="inbox-row"]')]
const titles = (el: Element) => rows(el).map(r => (r.textContent ?? '').match(/later|broken/)?.[0])
const out: Record<string, unknown> = {}

// ── a scheduled page comes due, and an age advances, with the data unchanged ──
{
    pages = [
        page('later', { deliverAt: iso(60 * MINUTE) }),
        page('broken', { status: 'failed' }),
    ]
    await poll()
    const m = mount(() =>
        createComponent(DaemonInbox, {
            get pages() {
                return inboxPages()
            },
            onOpen: () => {},
            onChanged: () => {},
        }),
    )
    await settle()
    const before = { due: dueCount(), order: titles(m.el) }
    const first = rows(m.el)[0]
    await poll()
    const kept = rows(m.el)[0] === first
    skew += 120 * MINUTE
    await poll()
    out.due = { before, kept, after: { due: dueCount(), order: titles(m.el) } }
    out.rowAge = rows(m.el)[0]!.textContent!.includes('2h ago')
    m.done()
}

// ── a cron's age ──
{
    const cron = {
        name: 'weekly',
        file: 'weekly',
        enabled: true,
        running: false,
        on: 'schedule',
        schedule: '0 9 * * *',
        lastFired: { timestamp: iso(-4 * MINUTE), result: 'success' },
    }
    const m = mount(() =>
        createComponent(DaemonCrons, {
            crons: [cron] as any,
            daemonRunning: true,
            onOpen: () => {},
            onRun: () => {},
            onToggle: () => {},
            onDelete: async () => {},
        }),
    )
    await settle()
    const before = m.el.textContent!.includes('ok 4m ago')
    skew += 60 * MINUTE
    await poll()
    out.cronAge = { before, after: m.el.textContent!.includes('ok 1h ago') }
    m.done()
}

// ── the log's day labels past midnight ──
{
    skew = 0
    skew = new Date(realNow()).setHours(12, 0, 0, 0) - realNow()
    const events = [{ ts: iso(-MINUTE), kind: 'cron', name: 'weekly', event: 'finished', outcome: 'ok' }]
    const m = mount(() => createComponent(DaemonLog, { events: events as any }))
    await settle()
    const label = () => m.el.textContent!.match(/today|yesterday/)?.[0]
    const row = () => m.el.querySelector('button')
    const first = row()
    const before = label()
    skew += MINUTE
    await poll()
    const kept = row() === first
    skew += 24 * 60 * MINUTE
    await poll()
    out.logDay = { before, kept, after: label() }
    m.done()
    skew = 0
}

const view = (name: string) =>
    mount(() =>
        createComponent(InboxPageView, {
            path: `.daemon/pages/${name}.md`,
            initialText: 'draft body',
            onSaved: () => {},
            noteNames: () => [],
            memoryNames: () => [],
            tagNames: () => [],
        }),
    )
const field = (el: Element) => el.querySelector<HTMLTextAreaElement>('[data-testid="inbox-reply-input"]')
const type = (el: HTMLTextAreaElement, value: string) => {
    el.value = value
    el.dispatchEvent(new Event('input', { bubbles: true }))
}
const enter = (el: Element) =>
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))

// ── a page stuck on a dead daemon ──
{
    pages = [page('stuck', { status: 'working', pressedAt: iso(0) })]
    await poll()
    const m = view('stuck')
    await settle(150)
    const before = m.el.textContent!.includes('mark failed')
    skew += 11 * MINUTE
    await poll()
    out.stuck = { before, after: m.el.textContent!.includes('mark failed') }
    m.done()
}

// ── a reply that could not be sent, then one that is; a page that changes under a draft ──
{
    pages = [page('mail')]
    await poll()
    const m = view('mail')
    await settle(150)
    replyFails = true
    type(field(m.el)!, 'send all three')
    enter(field(m.el)!)
    await settle()
    const refused = field(m.el)!.value
    pages = [page('mail', { title: 'mail, redrafted' })]
    await poll()
    const redrafted = field(m.el)!.value
    replyFails = false
    enter(field(m.el)!)
    await settle()
    out.reply = { refused, redrafted, sent: field(m.el)!.value }
    m.done()
}

// ── a dismissed page's age, and a device's ──
{
    pages = [page('gone', { status: 'dismissed', pressedAt: iso(-5 * MINUTE) })]
    await poll()
    const m = view('gone')
    const owner = mount(() => createComponent(DaemonOwnerModal, { onClose: () => {} }))
    await settle(150)
    const says = () => ({
        page: document.body.textContent!.match(/dismissed \/\/ (\w+) ago/)?.[1],
        device: document.body.textContent!.match(/laptop \/\/ (\w+) ago/)?.[1],
    })
    const before = says()
    skew += 60 * MINUTE
    await poll()
    out.ages = { before, after: says() }
    owner.done()
    m.done()
}

// ── a failed status fetch as the page arrives ──
{
    statusFails = true
    pages = []
    await poll()
    try {
        const m = view('owned')
        await settle(150)
        pages = [page('owned')]
        await poll()
        out.noStatus = { reply: !!field(m.el), warned: m.el.textContent!.includes('owner') }
        m.done()
    } catch (e) {
        out.noStatus = { threw: (e as Error).message }
    }
}

// ── two windows share the record of what has arrived: this one looks second ──
{
    const { useInboxArrivals } = await import('../app/useInboxArrivals')
    const { readVaultList, vaultListKey, writeVaultList } = await import('../app/vaultList')
    const { setSettings } = await import('../settings')
    setSettings('daemon', { enabled: true, openNewPages: true })
    // The settings still hold another vault's: a page this vault has not shown yet is left alone.
    const [settingsRead, setSettingsRead] = createSignal(false)
    writeVaultList('inbox.seen', '/v', [])
    pages = [page('old')]
    await poll()
    const opened: string[] = []
    const m = mount(() => {
        useInboxArrivals({ vaultPath: () => '/v', openPage: p => opened.push(p), settingsRead })
        return null
    })
    await settle()
    const unread = { opened: opened.length, kept: readVaultList('inbox.seen', '/v')!.length }
    localStorage.removeItem(vaultListKey('inbox.seen', '/v'))
    setSettingsRead(true)
    await settle()
    const first = [...opened]
    // the other window opened `new` and recorded it
    writeVaultList('inbox.seen', '/v', [page('old').path, page('new').path])
    pages = [page('old'), page('new')]
    skew += MINUTE
    await poll()
    const second = [...opened]
    pages = [page('old'), page('new'), page('mine')]
    await poll()
    const third = [...opened]
    const kept = readVaultList('inbox.seen', '/v')!.length
    // Another window answers `quick` while this one's list, read a moment before, still holds it: the
    // look before opening reads the inbox again and finds it gone.
    const stale = [...pages, page('quick')]
    let reads = 0
    const before = pages
    setTransport({
        ...base,
        getJson: async <T>(path: string): Promise<T> =>
            path === '/daemon/pages' ? (structuredClone(reads++ ? before : stale) as T) : base.getJson<T>(path),
    })
    await poll()
    const answeredElsewhere = opened.length - third.length
    // A key pressed while the inbox is read again holds the page back until the keys rest.
    pages = [...before, page('typed')]
    let looks = 0
    setTransport({
        ...base,
        getJson: async <T>(path: string): Promise<T> => {
            if (path !== '/daemon/pages') return base.getJson<T>(path)
            if (looks++ === 1) window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
            return structuredClone(pages) as T
        },
    })
    await poll()
    const typed = opened.length - third.length
    await Bun.sleep(2300)
    out.arrivals = { unread, first, second, third, kept, answeredElsewhere, reads, typed, rested: opened.slice(third.length) }
    m.done()
}

console.log(`RESULT ${JSON.stringify(out)}`)
process.exit(0)
