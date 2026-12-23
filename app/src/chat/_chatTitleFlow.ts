// Child process of chatTitleFlow.test.ts: runs the REAL chat session over a fake socket and storage
// and prints what each case left as the tab's live and saved name. It needs Solid's browser build
// (`bun --conditions=browser`), which bun's test runner does not load.
export {}
const g = globalThis as any
const map = new Map<string, string>()
g.localStorage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
}
const el = () => ({
    style: { setProperty() {}, removeProperty() {} },
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {} },
    setAttribute() {},
    removeAttribute() {},
    appendChild() {},
    addEventListener() {},
    removeEventListener() {},
})
g.window = g
g.addEventListener ??= () => {}
g.removeEventListener ??= () => {}
g.dispatchEvent ??= () => true
g.location ??= new URL('http://localhost:1420/')
g.document ??= {
    ...el(),
    documentElement: el(),
    body: el(),
    head: el(),
    createElement: el,
    querySelector: () => null,
    querySelectorAll: () => [],
    visibilityState: 'visible',
    cookie: '',
}
g.requestAnimationFrame ??= (f: () => void) => setTimeout(f, 0)
g.fetch = async (u: unknown) => {
    const url = String((u as Request)?.url ?? u)
    const body = url.includes('/chat/sessions')
        ? { sessions: [] }
        : url.includes('/chat/delete')
          ? { deleted: 2, sessionIds: ['del-1', 'del-2'] }
          : /tree|list|notes|tags|hidden|entries/.test(url)
            ? []
            : {}
    return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
}
let sock: any
g.WebSocket = class {
    static CONNECTING = 0
    static OPEN = 1
    static CLOSING = 2
    static CLOSED = 3
    readyState = 0
    onopen: any
    onmessage: any
    constructor() {
        sock = this
        queueMicrotask(() => {
            this.readyState = 1
            this.onopen?.({})
        })
    }
    send() {}
    close() {
        this.readyState = 3
    }
    push(...frames: unknown[]) {
        for (const f of frames) this.onmessage?.({ data: JSON.stringify(f) })
    }
}

const { createRoot } = await import('solid-js')
const { createChatSession } = await import('./chatSession')
const { chatTitle, publishChatTitle } = await import('./chatTitles')
const { recallChatSession, recallChatTitle, rememberChatSession } = await import('./chatSessionStore')
const { rememberProvider } = await import('./chatSessionPrefs')

const tick = (ms = 10) => new Promise(r => setTimeout(r, ms))
const open = async (id: string): Promise<any> => {
    rememberProvider(g.localStorage, id, 'codex')
    const s = createRoot(() => createChatSession(id))
    await tick()
    return s
}
const say = async (s: any, text: string) => {
    s.setDraft(text)
    s.send()
    await tick(30)
}
const session = (sessionId: string) => ({ type: 'session', sessionId, origin: 'user' })
const answer = (sessionId: string, title: string, resumed?: true) =>
    sock.push(session(sessionId), { type: 'done' }, { type: 'title', title, ...(resumed && { resumed }) })
const out: Record<string, unknown> = {}
const note = (key: string, id: string) => {
    const saved = recallChatSession(id)
    out[key] = [chatTitle(id) ?? null, (saved && recallChatTitle(id, saved)) ?? null]
}
/** Close the app and open it again: only storage survives. */
const reopen = async (s: any, id: string) => {
    s.dispose()
    const saved = recallChatSession(id)
    publishChatTitle(id, (saved && recallChatTitle(id, saved)) || '')
    return open(id)
}

{
    let s = await open('kept')
    await say(s, 'weekly review')
    answer('k1', 'weekly review')
    s = await reopen(s, 'kept')
    note('reopened', 'kept')
    await say(s, 'a later prompt')
    answer('k1', 'a later prompt', true)
    note('reopened, then a message', 'kept')
}
{
    let s = await open('ended')
    await say(s, 'weekly review')
    answer('e1', 'weekly review')
    sock.push({ type: 'error', code: 'exit', ended: true, message: 'ended' })
    await say(s, 'fix my css')
    sock.push(session('e2'))
    note('next conversation, untitled yet', 'ended')
    s = await reopen(s, 'ended')
    sock.push({ type: 'title', title: 'fix my css', resumed: true })
    note('next conversation, reopened', 'ended')
}
for (const [key, frame] of [
    ['private gone', { type: 'error', code: 'session-gone', message: 'gone' }],
    ['private crashed', { type: 'error', code: 'error', ended: true, message: 'crashed' }],
] as const) {
    const s = await open(key)
    await say(s, 'secret')
    answer(`${key}-1`, 'secret')
    s.setPrivate(true)
    sock.push(frame)
    s.setPrivate(false)
    await say(s, 'plain')
    sock.push(session(`${key}-2`))
    note(key, key)
    out[`${key} on disk`] = [...map.values()].some(v => v.includes('secret'))
}
{
    rememberChatSession('window', 'w1', 'named in another window')
    await open('window')
    sock.push(session('w1'))
    note('named in another window', 'window')
}
{
    const y = await open('del-y')
    await say(y, 'h')
    answer('del-2', 'tab y')
    const x = await open('del-x')
    await say(x, 'h')
    answer('del-1', 'tab x')
    const ids = await x.history.deleteChats({ scope: 'user' })
    note('deleted', 'del-y')
    await x.history.restoreChats(ids)
    note('delete undone', 'del-y')
}
console.log(`RESULT ${JSON.stringify(out)}`)
process.exit(0)
