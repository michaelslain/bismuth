// Child process of chatSessionFlow.test.ts: runs the REAL chat session over a fake socket, storage and
// fetch, and prints what each case sent and left on screen. It needs Solid's browser build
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

/** Requests a case answers by hand, in the order it chooses. */
const held: { url: URL; body: any; answer: (body: unknown) => void }[] = []
let holding = ''
const json = (body: unknown) =>
    new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
g.fetch = async (u: unknown, init?: RequestInit) => {
    const url = new URL(String((u as Request)?.url ?? u), 'http://localhost:1420/')
    if (holding && url.pathname === holding)
        return new Promise<Response>(resolve =>
            held.push({
                url,
                body: JSON.parse((init?.body as string) || '{}'),
                answer: body => resolve(json(body)),
            }),
        )
    if (url.pathname === '/chat/sessions') return json({ sessions: [] })
    if (url.pathname === '/chat/delete')
        return json({ sessionIds: JSON.parse(init!.body as string).sessionIds })
    return json(/tree|list|notes|tags|hidden|entries/.test(url.pathname) ? [] : {})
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
    onclose: any
    sent: any[] = []
    constructor() {
        sock = this
        queueMicrotask(() => {
            this.readyState = 1
            this.onopen?.({})
        })
    }
    send(data: string) {
        this.sent.push(JSON.parse(data))
    }
    close() {
        this.readyState = 3
    }
    drop() {
        this.readyState = 3
        this.onclose?.({})
    }
    push(...frames: unknown[]) {
        for (const f of frames) this.onmessage?.({ data: JSON.stringify(f) })
    }
}

const { createRoot } = await import('solid-js')
const { createChatSession } = await import('./chatSession')
const { rememberProvider } = await import('./chatSessionPrefs')

const tick = (ms = 10) => new Promise(r => setTimeout(r, ms))
const open = async (id: string, provider: string): Promise<any> => {
    rememberProvider(g.localStorage, id, provider as any)
    const s = createRoot(() => createChatSession(id))
    await tick()
    return s
}
const say = async (s: any, text: string) => {
    s.setDraft(text)
    s.send()
    await tick(30)
}
/** Drop the socket and wait for the one that replaces it. */
const reconnect = async () => {
    const old = sock
    old.drop()
    while (sock === old || sock.readyState !== 1) await tick(20)
}
const manifest = (permissionMode = 'default') => ({
    type: 'manifest',
    manifest: { model: 'm', permissionMode, slashCommands: [], tools: [], mcpServers: [] },
})
const session = (sessionId: string) => ({ type: 'session', sessionId, origin: 'user' })
const users = () => sock.sent.filter((m: any) => m.type === 'user').map((m: any) => m.text)
/** What left the socket from `from` on, as `type` or `type:value`. */
const wire = (from: number) =>
    sock.sent
        .slice(from)
        .filter((m: any) => m.type !== 'set_model' && m.type !== 'set_effort')
        .map((m: any) => (m.mode ? `${m.type}:${m.mode}` : m.text ? `${m.type}:${m.text}` : m.type))
const bubbles = (s: any) =>
    s.transcript
        .filter((i: any) => i.role === 'user')
        .map((i: any) => `${i.text}${i.queued ? ' (queued)' : ''}`)
const history = (turnActive: boolean, ...texts: string[]) => ({
    type: 'history',
    turnActive,
    frames: texts.map(text => ({ type: 'user-message', text })),
})
const out: Record<string, unknown> = {}

/** A codex chat with `one` running and `two` held behind it. */
const busy = async (id: string) => {
    const s = await open(id, 'codex')
    await say(s, 'one')
    sock.push(session(`${id}-1`))
    await say(s, 'two')
    return s
}
{
    const s = await busy('held-running')
    await reconnect()
    sock.push(history(true, 'one'))
    const during = bubbles(s)
    sock.push({ type: 'done' })
    out.heldWhileRunning = { during, sent: users(), after: bubbles(s) }
}
{
    const s = await busy('held-idle')
    await reconnect()
    sock.push(history(false, 'one'))
    out.heldWhileIdle = { sent: users(), after: bubbles(s) }
}
{
    const s = await busy('idle-done-first')
    await reconnect()
    sock.push({ type: 'done', idle: true }, history(false, 'one'))
    out.idleDoneBeforeHistory = { sent: users(), after: bubbles(s) }
}

// ── the picked mode rides on every frame that can start a session ──
const modes = () =>
    sock.sent
        .filter((m: any) => ['open', 'user', 'resume'].includes(m.type))
        .map((m: any) => `${m.type}:${m.permissionMode}`)
{
    const s = await open('plan-ended', 'claude')
    s.setPermissionModeLocal('plan')
    sock.push(manifest())
    await say(s, 'first')
    sock.push(session('plan-1'), manifest('plan'), { type: 'done' })
    sock.push({ type: 'error', code: 'exit', ended: true, message: 'ended' })
    const from = sock.sent.length
    await say(s, 'go')
    const sent = sock.sent.slice(from).map((m: any) => `${m.type}:${m.permissionMode}`)
    const pushedFrom = sock.sent.length
    sock.push(manifest())
    const told = wire(pushedFrom)
    sock.push(manifest('plan'))
    out.planAfterEnd = { sent, told, mode: s.permMode() }
    await reconnect()
    out.planResume = modes()
}
{
    rememberProvider(g.localStorage, 'mode-open', 'claude')
    const s = createRoot(() => createChatSession('mode-open'))
    await tick()
    out.openMode = modes()
    s.dispose()
}
{
    const s = await open('private-ended', 'claude')
    sock.push(manifest())
    s.setPrivate(true)
    sock.push({ type: 'error', code: 'exit', ended: true, message: 'ended' })
    const from = sock.sent.length
    sock.push(manifest())
    out.privateAfterEnd = sock.sent.slice(from).some((m: any) => m.type === 'set_private' && m.private)
}

{
    const s = await open('private-offline', 'claude')
    sock.push(manifest(), session('kept-1'))
    sock.readyState = 3
    s.setPrivate(true)
    await reconnect()
    out.privateAfterReconnect = sock.sent.find((m: any) => m.type === 'set_private')
}

// ── a message written into a socket that had died ──
const state = (s: any) => ({ sent: users(), bubbles: bubbles(s), draft: s.draft() })
/** A codex chat that sent `text` and heard nothing back. */
const unheard = async (id: string, text = 'hello') => {
    const s = await open(id, 'codex')
    await say(s, text)
    sock.push(session(`${id}-1`))
    return s
}
{
    const s = await unheard('lost')
    await reconnect()
    sock.push(history(false))
    out.lost = state(s)
    // and lost a second time: it comes back to the composer instead
    await reconnect()
    sock.push(history(false))
    out.lostTwice = state(s)
}
{
    const s = await unheard('lost-empty-history')
    await reconnect()
    sock.push(history(false, 'something older'))
    out.lostBehindOther = state(s)
}
{
    const s = await unheard('held')
    await reconnect()
    sock.push(history(true, '<editor-context>\nActive file: a.md\n</editor-context>\n\nhello'))
    out.held = state(s)
}
{
    const s = await unheard('twice', 'continue')
    sock.push({ type: 'assistant-text', text: 'ok' }, { type: 'done' })
    await say(s, 'continue')
    await reconnect()
    sock.push(history(false, 'continue'))
    out.saidTwice = state(s)
}
{
    await unheard('answered')
    sock.push({ type: 'assistant-text', text: 'ok' }, { type: 'done' })
    await reconnect()
    // a store that lags behind what was answered
    sock.push(history(false))
    out.answered = users()
}
{
    const s = await unheard('stopped')
    s.stop()
    await reconnect()
    sock.push(history(false))
    out.lostThenStopped = state(s)
}
// nothing to resume (a private chat, a first turn with no session id): the server says what it has
const sessionGone = { type: 'error', code: 'session-gone', message: 'gone' }
const received = (...ids: string[]) => ({ type: 'received', ids })
/** A chat that sent `secret` into a socket that then died, and the id it went out under. */
const asked = async (id: string, provider: string, isPrivate: boolean) => {
    const s = await open(id, provider)
    sock.push(manifest())
    if (isPrivate) s.setPrivate(true)
    await say(s, 'secret')
    const sent = sock.sent.find((m: any) => m.type === 'user').id as string
    await reconnect()
    return { s, sent, waiting: state(s) }
}
/** What is on screen, replies included, in order. */
const lines = (s: any) =>
    s.transcript.map((i: any) =>
        i.role === 'user' ? i.text : i.parts.map((p: any) => p.text).join(''),
    )
for (const [name, provider, isPrivate] of [
    ['private', 'claude', true],
    ['firstTurn', 'codex', false],
] as const) {
    {
        const { s, sent, waiting } = await asked(`${name}-held`, provider, isPrivate)
        sock.push(received(sent), { type: 'assistant-text', text: 'reply' }, { type: 'done' })
        out[`${name}Held`] = { waiting, sent: users(), lines: lines(s), draft: s.draft() }
    }
    {
        const { s } = await asked(`${name}-lost`, provider, isPrivate)
        sock.push(received(), { type: 'done', idle: true })
        out[`${name}Lost`] = { ...state(s), streaming: s.streaming() }
    }
    {
        const { s, sent } = await asked(`${name}-gone`, provider, isPrivate)
        sock.push(received(sent), sessionGone)
        out[`${name}Gone`] = state(s)
    }
}
{
    const s = await open('mid-turn', 'claude')
    sock.push(manifest())
    await say(s, 'one')
    sock.push(session('mid-1'), { type: 'delivered', ids: [sock.sent.at(-1).id] })
    await say(s, 'two')
    await reconnect()
    sock.push(history(true, 'one'))
    const id = sock.sent.find((m: any) => m.type === 'user')?.id
    if (id) sock.push({ type: 'delivered', ids: [id] })
    out.lostMidTurn = state(s)
}

function hit(sessionId: string) {
    return { sessionId, title: sessionId, snippet: '', matches: 1 }
}
{
    const s = await open('search', 'codex')
    s.history.toggle()
    await tick()
    holding = '/chat/search'
    s.history.setQuery('de')
    await tick(260)
    s.history.setQuery('deploy')
    await tick(260)
    held[1]!.answer({ hits: [hit('deploy')] })
    await tick()
    held[0]!.answer({ hits: [hit('de')] })
    await tick()
    out.lateSearch = {
        asked: held.map(h => h.body.query),
        hits: s.history.searchHits().map((h: any) => h.sessionId),
        loading: s.history.searchLoading(),
    }
    held.length = 0
    holding = ''
}
{
    const s = await open('scope', 'codex')
    holding = '/chat/sessions'
    s.history.toggle()
    await tick()
    s.history.setScope('daemon')
    await tick()
    // Each scope asks twice, for everything and for what needs no backend's server.
    const asks = (scope: string) =>
        held.filter(h => h.url.searchParams.get('scope') === scope)
    for (const h of asks('daemon')) h.answer({ sessions: [hit('daemon-chat')] })
    await tick()
    for (const h of asks('user')) h.answer({ sessions: [hit('user-chat')] })
    await tick()
    out.lateScope = {
        rows: s.history.sessions().map((h: any) => h.sessionId),
        loading: s.history.loading(),
    }
    held.length = 0
    holding = ''
}
{
    // A second chat opens on the rows the last listing left, then takes the fresh ones. Nothing
    // was ever listed under `all`, so its rows come first from the listing that needs no server.
    const s = await open('list', 'codex')
    const rows = () => ({
        rows: s.history.sessions().map((h: any) => h.sessionId),
        loading: s.history.loading(),
    })
    const ask = (scope: string, quick: boolean) =>
        held.find(
            h =>
                h.url.searchParams.get('scope') === scope &&
                h.url.searchParams.has('quick') === quick,
        )
    holding = '/chat/sessions'
    s.history.toggle()
    const opened = rows()
    await tick()
    const askedQuick = !!ask('user', true)
    ask('user', false)!.answer({ sessions: [hit('newer'), hit('user-chat')] })
    await tick()
    const refreshed = rows()
    s.history.setScope('all')
    const unknown = rows()
    await tick()
    ask('all', true)!.answer({ sessions: [hit('from-file')] })
    await tick()
    const quick = rows()
    ask('all', false)!.answer({ sessions: [hit('from-server'), hit('from-file')] })
    await tick()
    out.list = { opened, askedQuick, refreshed, unknown, quick, full: rows() }

    // A delete takes the row off at once and answers before the list is read again. A listing asked
    // for earlier that answers late, and another scope's kept rows, never bring the chat back.
    held.length = 0
    s.history.setScope('user')
    await tick()
    const late = ask('user', false)!
    held.length = 0
    const ids = await s.history.deleteChats({ sessionIds: ['user-chat'] })
    const gone = rows()
    late.answer({ sessions: [hit('newer'), hit('user-chat')] })
    await tick()
    const { heldChats } = await import('./chatList')
    out.listEdit = {
        ids,
        gone,
        askedQuick: !!ask('user', true),
        after: rows(),
        held: [heldChats('user'), heldChats('all')].map(r => r?.length ?? 0),
    }
    held.length = 0
    holding = ''
}
{
    const s = await open('resume-other', 'claude')
    sock.push({ type: 'error', code: 'no-claude', message: 'not found' })
    holding = '/chat/sessions'
    s.history.toggle()
    await tick()
    held[0]!.answer({ sessions: [{ ...hit('cx'), provider: 'codex' }] })
    await tick()
    holding = ''
    await s.history.resume('cx')
    out.resumeOtherBackend = { provider: s.provider(), setupError: s.setupError() }
}
{
    const s = await open('process-asks', 'claude')
    const change = { action: 'on', what: 'turn on a background process', name: 'Mirror', definition: '' }
    const ask = (id: string, more = {}) => ({
        type: 'permission', id, toolName: 'Bash', input: { command: `run ${id}` }, process: change, ...more,
    })
    const waiting = () => s.asks().map((a: any) => a.id)
    const cards = () =>
        s.transcript
            .flatMap((i: any) => i.parts ?? [])
            .filter((p: any) => p.kind === 'permission' && !p.answered)
            .map((p: any) => p.id)
    await say(s, 'go')
    sock.push(session('process-asks-1'))
    sock.push(ask('a'), ask('b'), ask('write', { process: undefined, outside: { places: [{ landing: 'x', link: '' }] } }))
    const opened = waiting()
    s.closeAsk('a')
    const closed = { waiting: waiting(), cards: cards(), sent: sock.sent.some((m: any) => m.type === 'permission_response') }
    await reconnect()
    sock.push({ ...history(true, 'go'), frames: [{ type: 'user-message', text: 'go' }, ask('a'), ask('b')] })
    const back = waiting()
    // an answer given while the socket is down goes out before the resume that brings back what waits
    const old = sock
    old.drop()
    s.answerPermission('b', 'allow', false)
    const answered = waiting()
    while (sock === old || sock.readyState !== 1) await tick(20)
    const order = sock.sent.map((m: any) => m.type).filter((t: string) => t === 'permission_response' || t === 'resume')
    sock.push({ ...history(true, 'go'), frames: [{ type: 'user-message', text: 'go' }, ask('a')] })
    sock.push(ask('a'))
    const again = waiting()
    sock.push(ask('d'))
    const next = waiting()
    sock.push({ type: 'done' })
    const turnOver = waiting()
    await say(s, 'more')
    sock.push(ask('a'))
    const before = waiting()
    s.stop()
    out.processAsks = { opened, closed, back, answered, order, again, next, turnOver, before, stopped: waiting() }
}
console.log(`RESULT ${JSON.stringify(out)}`)
process.exit(0)
