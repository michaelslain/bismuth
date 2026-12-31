import { afterEach, describe, expect, test } from 'bun:test'
import {
    MOD_HANG_MS,
    MOD_PING_MS,
    type HostToWorker,
    type ModContributions,
    type ModListEntry,
    type ModManifest,
    type ModPermission,
    type WorkerToHost,
} from '../../../core/src/mods/types'
import { commandHeaders, forCommand } from '../outsideCommand'
import {
    createModRuntime,
    type ModClock,
    type ModHostDeps,
    type ModRuntime,
    type WorkerLike,
} from './modRuntime'
import { MOD_FILE_CHANGED, MOD_FILE_UNTOLD } from '../../../core/src/mods/types'

// ---- fakes ----

class FakeClock implements ModClock {
    t = 1_000
    private timers: { ms: number; next: number; fn: () => void }[] = []
    now = () => this.t
    every(ms: number, fn: () => void) {
        const timer = { ms, next: this.t + ms, fn }
        this.timers.push(timer)
        return () => void (this.timers = this.timers.filter(x => x !== timer))
    }
    after(ms: number, fn: () => void) {
        return this.every(ms, fn)
    }
    /** Time passes normally: every timer fires at each of its own steps. */
    advance(ms: number) {
        const end = this.t + ms
        for (;;) {
            const due = this.timers.filter(x => x.next <= end).sort((a, b) => a.next - b.next)[0]
            if (!due) break
            this.t = due.next
            due.next += due.ms
            due.fn()
        }
        this.t = end
    }
    /** The machine slept: time jumps and each timer fires once, late. */
    jump(ms: number) {
        this.t += ms
        for (const x of [...this.timers]) {
            x.next = this.t + x.ms
            x.fn()
        }
    }
}

class FakeWorker implements WorkerLike {
    sent: HostToWorker[] = []
    terminated = false
    onmessage: WorkerLike['onmessage'] = null
    onerror: WorkerLike['onerror'] = null
    postMessage(m: HostToWorker) {
        this.sent.push(m)
    }
    terminate() {
        this.terminated = true
    }
    say(m: WorkerToHost) {
        this.onmessage?.({ data: m })
    }
    last<T extends HostToWorker['t']>(t: T) {
        return this.sent.filter(m => m.t === t).at(-1) as Extract<HostToWorker, { t: T }>
    }
}

const flush = () => new Promise<void>(r => setTimeout(r, 0))

function manifest(id: string, over: Partial<ModManifest> = {}): ModManifest {
    return {
        id,
        name: id.toUpperCase(),
        description: '',
        version: '1',
        entry: 'main.js',
        permissions: [],
        adds: { commands: [{ id: 'add', label: 'add' }], hooks: ['note-save'] },
        ...over,
    }
}
function entry(id: string, over: Partial<ModManifest> = {}, state: ModListEntry['state'] = 'on'): ModListEntry {
    const m = manifest(id, over)
    return {
        id,
        dir: `.mods/${id}`,
        name: m.name,
        description: '',
        version: '1',
        enabled: state === 'on',
        valid: true,
        state,
        problems: [],
        lastFault: null,
        permissions: m.permissions,
        adds: [],
        manifest: m,
    }
}

function setup(initial: ModListEntry[]) {
    const clock = new FakeClock()
    const workers: FakeWorker[] = []
    const sources: string[] = []
    const toasts: string[] = []
    /** Set to what the app saves as a mod has it run a command. */
    const onRun = { do: () => {} }
    /** The notes saved, each with the command from outside that it was marked with. */
    const written: [string, string | undefined][] = []
    const failures: string[] = []
    const faults: { id: string; fault: unknown }[] = []
    const published: { list: ModListEntry[]; c: ModContributions }[] = []
    let list = initial
    const fileReads: { id: string; path: string; reads: boolean }[] = []
    const refuse: { file: string; list?: boolean; times?: number; then?: ModListEntry[] } = { file: '' }
    const hold: { fetch: ((v: unknown) => void) | null } = { fetch: null }
    const deps: ModHostDeps = {
        api: {
            listMods: async () => {
                if (refuse.list) throw new Error('no answer')
                const now = list
                if (refuse.then) list = refuse.then
                return now
            },
            readModFile: async (id: string, p: string, reads: boolean) => {
                fileReads.push({ id, path: p, reads })
                if (refuse.file && reads && (refuse.times === undefined || refuse.times-- > 0)) throw new Error(refuse.file)
                return `// ${id} ${p}`
            },
            openNote: async (p: string) => {
                if (p === 'unanswered.md') throw new Error('no answer')
                if (p === 'secret.md') return { hidden: true, text: null }
                return { hidden: false, text: p.startsWith('gone') ? null : 'judged' }
            },
            reportModFault: async (id: string, fault: unknown) => {
                faults.push({ id, fault })
                return { ...entry(id, {}, 'crashed') }
            },
            modFetch: () => new Promise(r => (hold.fetch = r as never)),
            read: async () => 'text',
            write: async (path: string) => void written.push([path, commandHeaders('/file', { path })['X-Bismuth-For']]),
            tree: async () => [],
        } as never,
        runAppCommand: () => onRun.do(),
        openPath: () => {},
        toast: m => toasts.push(m),
        failureToast: m => failures.push(m),
        makeWorker: s => {
            sources.push(s)
            const w = new FakeWorker()
            workers.push(w)
            return w
        },
        clock,
        publish: (l, c) => published.push({ list: l, c }),
    }
    const rt = createModRuntime(deps)
    return {
        rt,
        clock,
        workers,
        sources,
        toasts,
        written,
        onRun,
        failures,
        faults,
        published,
        setList: (l: ModListEntry[]) => (list = l),
        hold,
        fileReads,
        refuse,
    }
}
async function boot(ids: string[] = ['tidy'], over: Partial<ModManifest> = {}) {
    const s = setup(ids.map(id => entry(id, over)))
    await s.rt.sync()
    s.workers.forEach(w => w.say({ t: 'ready' }))
    return s
}

// ---- sync ----

describe('sync', () => {
    test('asks for the files of a mod that reads notes as such', async () => {
        const s = setup([entry('plain'), entry('reader', { permissions: ['notes:read'] })])
        await s.rt.sync()
        expect(s.fileReads.map(r => [r.id, r.reads])).toEqual([['plain', false], ['reader', true]])
    })

    const limited = (over: Partial<ModManifest> = {}) => ({ ...entry('reader', { permissions: ['notes:read'], ...over }), limited: true as const })

    test('a mod whose file was changed since the list was made starts without the hidden notes, with no fault', async () => {
        const s = setup([entry('reader', { permissions: ['notes:read'] })])
        s.refuse.file = `main.js of reader ${MOD_FILE_CHANGED}`
        s.refuse.then = [limited()]
        await s.rt.sync()
        expect(s.fileReads.map(r => r.reads)).toEqual([true, true, false])
        expect(s.workers).toHaveLength(1)
        expect(s.faults).toEqual([])
        expect(s.published.at(-1)!.list[0]).toMatchObject({ state: 'on', limited: true })
    })

    test('a mod whose file was changed and put back while it started is no fault', async () => {
        const s = setup([entry('reader', { permissions: ['notes:read'] })])
        s.refuse.times = 2
        s.refuse.file = `main.js of reader ${MOD_FILE_CHANGED}`
        await s.rt.sync()
        expect(s.workers).toHaveLength(1)
        expect(s.faults).toEqual([])
    })

    test('a mod whose file cannot be judged now is started again by itself, with no fault', async () => {
        const s = setup([entry('reader', { permissions: ['notes:read'] })])
        s.refuse.file = `main.js of reader ${MOD_FILE_UNTOLD}`
        await s.rt.sync()
        expect(s.workers).toHaveLength(0)
        // a list that fails is no end of it
        s.refuse.list = true
        s.clock.jump(15_000)
        await flush()
        s.refuse.list = false
        s.refuse.file = ''
        s.clock.jump(15_000)
        await flush()
        expect(s.workers).toHaveLength(1)
        s.refuse.file = `data.json of reader ${MOD_FILE_UNTOLD}`
        s.workers[0].say({ t: 'ready' })
        s.workers[0].say({ t: 'request', req: 1, method: 'mod.readFile', args: ['data.json'] })
        await flush()
        s.workers[0].say({ t: 'fault', message: s.refuse.file })
        expect(s.faults).toEqual([])
        expect(s.failures).toEqual([])
    })

    test('a file that is not there is an answer to the mod, and nothing more', async () => {
        const s = await boot(['reader'], { permissions: ['notes:read'] })
        const told = s.published.length
        s.refuse.file = 'data.json is not in reader'
        s.workers[0].say({ t: 'request', req: 1, method: 'mod.readFile', args: ['data.json'] })
        await flush()
        expect(s.workers[0].last('reply')).toMatchObject({ ok: false, error: 'data.json is not in reader' })
        expect(s.published).toHaveLength(told)
    })

    test('a mod that waits for the person is on and does not run, with no fault', async () => {
        const s = await boot(['tidy'], { adds: { commands: [{ id: 'go', label: 'go' }] } })
        const waiting = { ...entry('tidy', { adds: { commands: [{ id: 'go', label: 'go' }] } }), waits: true as const }
        expect(s.published.at(-1)!.c.commands).toHaveLength(1)
        s.setList([waiting])
        await s.rt.sync()
        expect(s.workers[0].terminated).toBe(true)
        expect(s.workers).toHaveLength(1)
        expect(s.published.at(-1)!.c.commands).toHaveLength(0)
        expect(s.published.at(-1)!.list[0]).toMatchObject({ state: 'on', waits: true })
        // its files are refused before the list says that it waits
        const late = setup([entry('tidy', { permissions: ['notes:read'] })])
        late.refuse.file = 'main.js is not in tidy'
        late.refuse.then = [waiting]
        await late.rt.sync()
        expect(late.workers).toHaveLength(0)
        expect([...s.faults, ...late.faults, ...s.failures, ...late.failures]).toEqual([])
    })

    test('a running mod starts anew when it is limited, and when it is no more', async () => {
        const s = await boot(['reader'], { permissions: ['notes:read'] })
        await s.rt.sync()
        expect(s.workers).toHaveLength(1)
        s.setList([limited()])
        await s.rt.sync()
        await s.rt.sync()
        expect(s.workers).toHaveLength(2)
        s.setList([entry('reader', { permissions: ['notes:read'] })])
        await s.rt.sync()
        expect(s.workers).toHaveLength(3)
        expect(s.toasts).toEqual([])
    })

    test('a mod that asks for a file of its own that was changed starts anew without the hidden notes', async () => {
        const s = await boot(['reader'], { permissions: ['notes:read'] })
        s.refuse.file = `main.js of reader ${MOD_FILE_CHANGED}`
        s.setList([limited()])
        s.workers[0].say({ t: 'request', req: 1, method: 'mod.readFile', args: ['data.json'] })
        await flush()
        expect(s.workers).toHaveLength(2)
        expect(s.workers[0].last('reply')).toBeUndefined()
        expect(s.faults).toEqual([])
    })

    test('a limited mod is told of a note with its text, unless the note is hidden, and a refused write does not stop it', async () => {
        const s = setup([limited({ permissions: ['notes:read', 'notes:write'] })])
        await s.rt.sync()
        s.workers[0].say({ t: 'ready' })
        for (const path of ['secret.md', 'unanswered.md', 'gone.md', 'a.md']) s.rt.noteEvent({ kind: 'note-save', path, text: 'body' })
        s.rt.noteEvent({ kind: 'note-save', path: 'gone-empty.md', text: '' })
        await flush()
        expect(s.workers[0].sent.flatMap(m => (m.t === 'hook' ? [[m.path, m.text]] : []))).toEqual([['a.md', 'judged'], ['gone-empty.md', '']])
        for (const req of [1, 2]) s.workers[0].say({ t: 'request', req, method: 'notes.write', args: ['secret.md', 'x'] })
        await flush()
        const { error } = s.workers[0].last('reply') as { error: string }
        const hook = s.workers[0].last('hook') as { call: number }
        s.workers[0].say({ t: 'done', call: hook.call, ok: false, error })
        s.workers[0].say({ t: 'fault', message: `could not save: ${error}` })
        expect(s.faults).toEqual([])
        expect(s.failures).toEqual([`READER // ${error}`])
        s.workers[0].say({ t: 'fault', message: 'boom' })
        expect(s.faults).toHaveLength(1)
    })

    test('an icon the library lacks falls back once the library lands', async () => {
        const s = setup([entry('a', { adds: { commands: [{ id: 'add', label: 'add', icon: 'Wrenchy' }] } })])
        await s.rt.sync()
        for (let i = 0; i < 50 && s.published.at(-1)!.c.commands[0].icon !== 'Wrench'; i++)
            await new Promise(r => setTimeout(r, 20))
        expect(s.published.at(-1)!.c.commands[0].icon).toBe('Wrench')
    })

    test('starts a worker per on mod, publishes contributions, no toast on first sync', async () => {
        const s = setup([entry('a'), entry('b'), entry('c', {}, 'off')])
        await s.rt.sync()
        expect(s.workers).toHaveLength(2)
        expect(s.sources[0]).toContain('// a main.js')
        expect(s.workers[0].sent[0]).toMatchObject({ t: 'init' })
        expect(s.published.at(-1)!.c.commands.map(c => c.id)).toEqual(['mod:a:add', 'mod:b:add'])
        expect(s.toasts).toEqual([])
    })

    test('a mod turned on later toasts its permissions, in MOD_PERMISSIONS order', async () => {
        const s = setup([entry('a')])
        await s.rt.sync()
        const perms: ModPermission[] = ['network', 'notes:read']
        s.setList([entry('a'), entry('b', { permissions: perms }), entry('c')])
        await s.rt.sync()
        expect(s.toasts).toEqual(['2 mods are on // B, C'])
        await s.rt.sync()
        expect(s.toasts).toHaveLength(1)
    })

    test('one mod turned on later toasts its permissions, in MOD_PERMISSIONS order', async () => {
        const s = setup([entry('a')])
        await s.rt.sync()
        const perms: ModPermission[] = ['network', 'notes:read']
        s.setList([entry('a'), entry('b', { permissions: perms })])
        await s.rt.sync()
        expect(s.toasts).toEqual(['B is on // may read notes, use the network'])
        s.setList([entry('a'), entry('b', { permissions: perms }), entry('c')])
        await s.rt.sync()
        expect(s.toasts).toEqual(['B is on // may read notes, use the network', 'C is on // touches nothing outside itself'])
    })

    test('a mod turned off is stopped and its contributions drop', async () => {
        const s = await boot(['a', 'b'])
        s.setList([entry('a'), entry('b', {}, 'off')])
        await s.rt.sync()
        expect(s.workers[1].terminated).toBe(true)
        expect(s.workers[0].terminated).toBe(false)
        expect(s.published.at(-1)!.c.commands.map(c => c.id)).toEqual(['mod:a:add'])
    })

    test('a changed file under a running mod reloads only that mod', async () => {
        const s = await boot(['a', 'b'])
        await s.rt.sync(['.mods/a/main.js', 'notes/x.md', '.mods/.faults.json'])
        expect(s.workers).toHaveLength(3)
        expect(s.workers[0].terminated).toBe(true)
        expect(s.workers[1].terminated).toBe(false)
        await s.rt.sync(['.mods/ab/main.js'])
        expect(s.workers).toHaveLength(3)
    })
})

// ---- the watchdog ----

describe('watchdog', () => {
    test('no ready within MOD_HANG_MS is hung during load', async () => {
        const s = setup([entry('tidy')])
        await s.rt.sync()
        s.clock.advance(MOD_HANG_MS - 1)
        expect(s.workers[0].terminated).toBe(false)
        s.clock.advance(MOD_PING_MS)
        expect(s.workers[0].terminated).toBe(true)
        await flush()
        expect(s.faults).toEqual([{ id: 'tidy', fault: { kind: 'hung', message: 'no answer within 10 seconds', during: 'load' } }])
        expect(s.failures).toEqual(['TIDY was switched off // it stopped answering'])
        expect(s.published.some(p => p.c.commands.length === 0)).toBe(true)
    })

    test('a command not done in time is hung and named', async () => {
        const s = await boot()
        s.rt.run('mod:tidy:add')
        const call = s.workers[0].last('command')
        expect(call).toMatchObject({ id: 'add' })
        s.clock.advance(MOD_HANG_MS)
        // pings are answered, the call is not
        const w = s.workers[0]
        s.workers[0].onmessage = s.workers[0].onmessage
        for (let i = 0; i < 3 && !w.terminated; i++) {
            w.say({ t: 'pong', n: w.last('ping')?.n ?? 0 })
            s.clock.advance(MOD_PING_MS)
        }
        expect(w.terminated).toBe(true)
        await flush()
        expect((s.faults[0].fault as { during: string }).during).toBe('command add')
    })

    test('an unanswered ping is hung', async () => {
        const s = await boot()
        s.clock.advance(MOD_PING_MS)
        expect(s.workers[0].last('ping')).toBeTruthy()
        s.clock.advance(MOD_PING_MS)
        expect(s.workers[0].terminated).toBe(false)
        s.clock.advance(MOD_PING_MS)
        expect(s.workers[0].terminated).toBe(true)
    })

    test('a mod that answers its pings and calls is never hung', async () => {
        const s = await boot()
        const w = s.workers[0]
        for (let i = 0; i < 20; i++) {
            s.clock.advance(MOD_PING_MS)
            w.say({ t: 'pong', n: w.last('ping').n })
        }
        expect(w.terminated).toBe(false)
        expect(s.faults).toEqual([])
    })

    test('time spent serving the mods own request does not count', async () => {
        const s = await boot('tidy'.split(' '), { permissions: ['network'] })
        const w = s.workers[0]
        s.rt.run('mod:tidy:add')
        w.say({ t: 'request', req: 1, method: 'net.fetch', args: ['https://x.test'] })
        for (let i = 0; i < 12; i++) {
            s.clock.advance(MOD_PING_MS)
            w.say({ t: 'pong', n: w.last('ping')?.n ?? 0 })
        }
        expect(w.terminated).toBe(false)
        s.hold.fetch!({ status: 200, headers: {}, text: '' })
        await flush()
        expect(w.last('reply')).toMatchObject({ req: 1, ok: true })
        // the clock for the command now runs again and still gets its full limit
        s.clock.advance(MOD_HANG_MS - MOD_PING_MS)
        w.say({ t: 'pong', n: w.last('ping')?.n ?? 0 })
        expect(w.terminated).toBe(false)
        w.say({ t: 'done', call: w.last('command').call, ok: true })
        expect(w.terminated).toBe(false)
    })

    test('a late tick restarts every deadline instead of counting as a hang', async () => {
        const s = setup([entry('tidy')])
        await s.rt.sync()
        s.clock.jump(60 * 60 * 1000)
        expect(s.workers[0].terminated).toBe(false)
        s.workers[0].say({ t: 'ready' })
        s.rt.run('mod:tidy:add')
        s.clock.jump(60 * 60 * 1000)
        expect(s.workers[0].terminated).toBe(false)
        s.clock.advance(MOD_HANG_MS + MOD_PING_MS)
        expect(s.workers[0].terminated).toBe(true)
    })
})

// ---- throws ----

describe('faults', () => {
    test('a fault message terminates, drops contributions, reports and toasts once', async () => {
        const s = await boot()
        const w = s.workers[0]
        w.say({ t: 'fault', message: 'boom' })
        w.say({ t: 'fault', message: 'again' })
        w.onerror?.({ message: 'third' })
        await flush()
        expect(w.terminated).toBe(true)
        expect(s.faults).toEqual([{ id: 'tidy', fault: { kind: 'threw', message: 'boom', during: 'background work' } }])
        expect(s.failures).toEqual(['TIDY was switched off // it threw: boom'])
        expect(s.published[s.published.length - 2].c.commands).toEqual([])
    })

    test('worker onerror before ready is a load fault', async () => {
        const s = setup([entry('tidy')])
        await s.rt.sync()
        s.workers[0].onerror?.({ message: 'SyntaxError' })
        await flush()
        expect(s.faults[0].fault).toMatchObject({ kind: 'threw', message: 'SyntaxError', during: 'load' })
    })

    test('done with ok false is a throw during that call, and rejects the caller', async () => {
        const s = await boot(['tidy'], { adds: { pages: [{ id: 'today', title: 'today' }] } })
        const target = { modId: 'tidy', kind: 'page', viewId: 'today' } as const
        const p = s.rt.render(target)
        const rejected = p.then(() => 'ok', e => (e as Error).message)
        const w = s.workers[0]
        w.say({ t: 'done', call: w.last('render').call, ok: false, error: 'bad html' })
        expect(await rejected).toBe('bad html')
        await flush()
        expect(s.faults[0].fault).toEqual({ kind: 'threw', message: 'bad html', during: 'render of page today' })
        expect(w.terminated).toBe(true)
    })

    test('a sync while the fault is on its way does not restart the mod', async () => {
        const s = await boot()
        s.workers[0].say({ t: 'fault', message: 'boom' })
        await s.rt.sync()
        expect(s.workers).toHaveLength(1)
        await flush()
        s.setList([entry('tidy', {}, 'off')])
        await s.rt.sync()
        expect(s.workers).toHaveLength(1)
    })

    test('render resolves with the content', async () => {
        const s = await boot()
        const p = s.rt.render({ modId: 'tidy', kind: 'widget', viewId: 'w' })
        const w = s.workers[0]
        w.say({ t: 'done', call: w.last('render').call, ok: true, value: { html: '<b/>' } })
        expect(await p).toEqual({ html: '<b/>' })
        expect(await s.rt.render({ modId: 'nope', kind: 'page', viewId: 'x' }).catch(e => e.message)).toBe('nope is not running')
    })
})

// ---- host requests, hooks, views ----

describe('requests and hooks', () => {
    test('what the app saves of the person when a mod closes their pane is not of the command that runs the mod', async () => {
        const s = await boot(['tidy'], { permissions: ['app'] })
        const saved: (string | undefined)[] = []
        s.onRun.do = () => void saved.push(commandHeaders('/file', { path: 'card.md' })['X-Bismuth-For'], commandHeaders('/create', { path: 'made.md' })['X-Bismuth-For'])
        forCommand('c1', () => s.rt.run('mod:tidy:add'))
        await flush()
        s.workers[0]!.say({ t: 'request', req: 1, method: 'app.run', args: ['close-tab'] })
        await flush()
        expect(saved).toEqual([undefined, 'c1'])
    })

    for (const limited of [undefined, true] as const) test(`a note that a hook of a ${limited ? 'limited ' : ''}mod saves is marked with the command that had the hook called`, async () => {
        const s = setup([{ ...entry('tidy', { permissions: ['notes:read', 'notes:write'] }), limited }])
        await s.rt.sync()
        const w = s.workers[0]!
        w.say({ t: 'ready' })
        forCommand('c1', () => s.rt.noteEvent({ kind: 'note-save', path: 'a.md', text: 'x' }))
        await flush()
        w.say({ t: 'request', req: 1, method: 'notes.write', args: ['its.md', 'x'] })
        await flush()
        w.say({ t: 'done', call: w.last('hook').call, ok: true, value: undefined })
        s.rt.noteEvent({ kind: 'note-save', path: 'a.md', text: 'x' })
        await flush()
        w.say({ t: 'request', req: 2, method: 'notes.write', args: ['mine.md', 'x'] })
        await flush()
        expect(s.written).toEqual([['its.md', 'c1'], ['mine.md', undefined]])
    })

    for (const limited of [undefined, true] as const) test(`a note that a ${limited ? 'limited ' : ''}mod saves for a command from outside is marked, while all it does is for that one`, async () => {
        const s = setup([{ ...entry('tidy', { permissions: ['notes:read', 'notes:write'] }), limited }])
        await s.rt.sync()
        s.workers[0]!.say({ t: 'ready' })
        const [w] = s.workers
        const save = async (path: string) => {
            w.say({ t: 'request', req: 1, method: 'notes.write', args: [path, 'x'] })
            await flush()
        }
        await save('before.md')
        forCommand('c1', () => s.rt.run('mod:tidy:add'))
        await flush()
        await save('its.md')
        s.rt.run('mod:tidy:add')
        await save('either.md')
        w.say({ t: 'done', call: 1, ok: true, value: undefined })
        await save('mine.md')
        w.say({ t: 'done', call: 2, ok: true, value: undefined })
        await save('after.md')
        expect(s.written).toEqual([['before.md', undefined], ['its.md', 'c1'], ['either.md', undefined], ['mine.md', undefined], ['after.md', undefined]])
    })

    test('a refused request replies with the error and is not a fault', async () => {
        const s = await boot()
        const w = s.workers[0]
        w.say({ t: 'request', req: 4, method: 'notes.read', args: ['a.md'] })
        await flush()
        expect(w.last('reply')).toEqual({
            t: 'reply',
            req: 4,
            ok: false,
            error: 'notes.read needs the "notes:read" permission in mod.json',
        })
        expect(w.terminated).toBe(false)
        expect(s.faults).toEqual([])
    })

    test('ui.toast raises the toast with the mod name', async () => {
        const s = await boot()
        s.workers[0].say({ t: 'request', req: 1, method: 'ui.toast', args: ['hello'] })
        await flush()
        expect(s.toasts).toEqual(['TIDY // hello'])
    })

    test('views.refresh fires the matching onRefresh callbacks', async () => {
        const s = await boot()
        const hits: string[] = []
        const t = (viewId: string) => ({ modId: 'tidy', kind: 'page' as const, viewId })
        const off = s.rt.onRefresh(t('a'), () => hits.push('a'))
        s.rt.onRefresh(t('b'), () => hits.push('b'))
        s.workers[0].say({ t: 'request', req: 1, method: 'views.refresh', args: ['a'] })
        await flush()
        s.workers[0].say({ t: 'request', req: 2, method: 'views.refresh', args: [] })
        await flush()
        off()
        s.workers[0].say({ t: 'request', req: 3, method: 'views.refresh', args: [] })
        await flush()
        expect(hits).toEqual(['a', 'a', 'b', 'b'])
    })

    test('a reloaded mod redraws its open views, an untouched one does not', async () => {
        const s = await boot(['a', 'b'])
        const hits: string[] = []
        const t = (modId: string) => ({ modId, kind: 'page' as const, viewId: 'v' })
        s.rt.onRefresh(t('a'), () => hits.push('a'))
        s.rt.onRefresh(t('b'), () => hits.push('b'))
        await s.rt.sync(['notes/x.md'])
        await flush()
        expect(hits).toEqual([])
        await s.rt.sync(['.mods/a/index.js'])
        s.workers[2].say({ t: 'ready' })
        await flush()
        expect(hits).toEqual(['a'])
        await s.rt.sync()
        await flush()
        expect(hits).toEqual(['a'])
    })

    test('noteEvent goes to mods declaring the hook; text only with notes:read', async () => {
        const s = setup([
            entry('plain'),
            entry('reader', { permissions: ['notes:read'] }),
            entry('other', { adds: { hooks: ['note-open'] } }),
        ])
        await s.rt.sync()
        s.workers.forEach(w => w.say({ t: 'ready' }))
        s.rt.noteEvent({ kind: 'note-save', path: 'a.md', text: 'body' })
        await flush()
        expect(s.workers[0].last('hook')).toMatchObject({ hook: 'note-save', path: 'a.md' })
        expect('text' in s.workers[0].last('hook')).toBe(false)
        expect(s.workers[1].last('hook')).toMatchObject({ text: 'body' })
        expect(s.workers[2].last('hook')).toBeUndefined()
    })

    test('noteEvent tells no mod of a note in a dot folder', async () => {
        const s = await boot()
        for (const path of ['.daemon/memory/m.md', 'a/.b/c.md']) s.rt.noteEvent({ kind: 'note-save', path, text: 'body' })
        await flush()
        expect(s.workers[0].last('hook')).toBeUndefined()
        s.rt.noteEvent({ kind: 'note-save', path: 'a.md', text: 'body' })
        await flush()
        expect(s.workers[0].last('hook')).toMatchObject({ path: 'a.md' })
    })

    test('noteEvent tells a mod without notes:read of no hidden note, nor of one it cannot ask about, and keeps the order', async () => {
        const s = setup([entry('plain'), entry('reader', { permissions: ['notes:read'] })])
        await s.rt.sync()
        s.workers.forEach(w => w.say({ t: 'ready' }))
        for (const path of ['a.md', 'secret.md', 'unanswered.md', 'b.md']) s.rt.noteEvent({ kind: 'note-save', path, text: 'body' })
        await flush()
        const told = (i: number) => s.workers[i].sent.flatMap(m => (m.t === 'hook' ? [m.path] : []))
        expect(told(0)).toEqual(['a.md', 'b.md'])
        expect(told(1)).toEqual(['a.md', 'secret.md', 'unanswered.md', 'b.md'])
    })

    test('a hook that never finishes is watched like any call', async () => {
        const s = await boot()
        s.rt.noteEvent({ kind: 'note-save', path: 'a.md', text: '' })
        await flush()
        const w = s.workers[0]
        for (let i = 0; i < 3; i++) {
            w.say({ t: 'pong', n: w.last('ping')?.n ?? 0 })
            s.clock.advance(MOD_PING_MS)
        }
        expect(w.terminated).toBe(true)
        await flush()
        expect((s.faults[0].fault as { during: string }).during).toBe('note-save')
    })

    test('run ignores undeclared commands and action sends the action', async () => {
        const s = await boot()
        s.rt.run('mod:tidy:nope')
        s.rt.run('mod:ghost:add')
        expect(s.workers[0].last('command')).toBeUndefined()
        s.rt.action({ modId: 'tidy', kind: 'page', viewId: 'p' }, 'go', { k: 'v' })
        expect(s.workers[0].last('action')).toMatchObject({ viewId: 'p', action: 'go', data: { k: 'v' } })
    })

    test('dispose terminates every worker and stops the watchdog', async () => {
        const s = await boot(['a', 'b'])
        s.rt.dispose()
        expect(s.workers.every(w => w.terminated)).toBe(true)
        s.clock.advance(MOD_HANG_MS * 3)
        expect(s.faults).toEqual([])
    })
})

// ---- a real worker ----

describe('a real worker', () => {
    let rt: ModRuntime | null = null
    afterEach(() => rt?.dispose())

    test('a mod whose top level is while (true) {} is terminated and reported hung', async () => {
        const clock = new FakeClock()
        const faults: unknown[] = []
        const failures: string[] = []
        const real: Worker[] = []
        let started = false
        let killed = false
        rt = createModRuntime({
            api: {
                listMods: async () => [entry('spin')],
                readModFile: async () => 'postMessage({ t: "pong", n: -1 }); while (true) {}',
                reportModFault: async (_id: string, f: unknown) => (faults.push(f), entry('spin', {}, 'crashed')),
            } as never,
            runAppCommand: () => {},
            openPath: () => {},
            toast: () => {},
            failureToast: m => failures.push(m),
            clock,
            publish: () => {},
            makeWorker: source => {
                const w = new Worker(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })))
                real.push(w)
                const like: WorkerLike = {
                    postMessage: m => w.postMessage(m),
                    terminate: () => {
                        killed = true
                        w.terminate()
                    },
                    onmessage: null,
                    onerror: null,
                }
                w.onmessage = e => {
                    started = true
                    like.onmessage?.({ data: e.data })
                }
                w.onerror = e => like.onerror?.({ message: e.message })
                return like
            },
        })
        await rt.sync()
        expect(real).toHaveLength(1)
        for (let i = 0; i < 200 && !started; i++) await new Promise(r => setTimeout(r, 10))
        expect(started).toBe(true)
        clock.advance(MOD_HANG_MS + MOD_PING_MS)
        await flush()
        expect(faults).toEqual([{ kind: 'hung', message: 'no answer within 10 seconds', during: 'load' }])
        expect(failures).toEqual(['SPIN was switched off // it stopped answering'])
        expect(killed).toBe(true)
    })
})
