// app/src/mods/modRuntime.ts: runs every `on` mod that does not wait for the person, each in its own dedicated worker, and watches
// them. A worker that throws or stops answering is terminated, its contributions are dropped, and
// the fault is reported to core, which switches the mod off. No JSX, no component.
import type { api } from '../api'
import {
    MOD_HANG_MS,
    MOD_PERMISSIONS,
    MOD_PING_MS,
    PERMISSION_LABELS,
    parseModCommandId,
    type HostToWorker,
    type ModContributions,
    type ModFault,
    type ModListEntry,
    type ModManifest,
    type ModViewContent,
    type ModViewSource,
    type ModViewTarget,
    type WorkerToHost,
    MOD_FILE_CHANGED,
    MOD_FILE_UNTOLD,
} from '../../../core/src/mods/types'
import { contributionsFor } from './contributions'
import { iconLibraryState, loadIconLibrary } from '../icons/iconLibrary'
import { isIconName } from '../icons/registry'
import { isPlainPath } from './modOpenPath'
import { callHost, LeftOutError } from './hostApi'
import { commandNow, forCommand, forModCommand, keepCommand } from '../outsideCommand'
import type { NoteEvent } from './noteEvents'
import { workerSource } from './workerBootstrap'

export type WorkerLike = {
    postMessage(m: HostToWorker): void
    terminate(): void
    onmessage: ((e: { data: WorkerToHost }) => void) | null
    onerror: ((e: { message: string }) => void) | null
}
export type ModClock = {
    now(): number
    every(ms: number, fn: () => void): () => void
    after(ms: number, fn: () => void): () => void
}
export type ModHostDeps = {
    api: Pick<
        typeof api,
        | 'listMods'
        | 'readModFile'
        | 'openNotes'
        | 'openNote'
        | 'reportModFault'
        | 'modFetch'
        | 'read'
        | 'write'
        | 'tree'
    >
    runAppCommand(id: string): void
    openPath(path: string): void
    toast(message: string): void
    failureToast(message: string): void
    makeWorker(source: string): WorkerLike
    clock: ModClock
    publish(list: ModListEntry[], c: ModContributions): void
}
export type ModRuntime = ModViewSource & {
    /** Re-read GET /mods; start, stop or reload workers to match. `changed` holds vault paths
     *  from a server change; a running mod with a changed file under its folder reloads. */
    sync(changed?: readonly string[]): Promise<void>
    noteEvent(e: NoteEvent): void
    dispose(): void
}

/** One thing the host is waiting on a worker for. The clock for it stops while the host serves
 *  the mod's own requests: `pausedAt` is the mod's paused total when the wait began. */
type Wait = { start: number; pausedAt: number; during: string }
/** `by`: the command from outside that had it made (outsideCommand.ts). */
type Call = { resolve(v: unknown): void; reject(e: Error): void; wait: Wait; by?: string }
type Running = {
    id: string
    entry: ModListEntry
    manifest: ModManifest
    /** Started without the notes hidden from ai, and so until it starts anew. */
    limited: boolean
    /** What it was told when it asked for a hidden note. A handler that throws one of these is no fault. */
    refused: Set<string>
    /** The notes whose text it asked for and did not get (hostApi.ts). */
    blank: Set<string>
    worker: WorkerLike
    gone: boolean
    ready: boolean
    readyWait: Wait | null
    pingWait: Wait | null
    pingSeq: number
    callSeq: number
    calls: Map<number, Call>
    /** Requests of this mod the host is serving now. */
    serving: number
    pauseStart: number
    pausedTotal: number
}

/** How long until a mod is started again whose files could not be judged. */
const RETRY_MS = 15_000

/** One that waits for the person is on, and does not run. */
const runs = (e: ModListEntry): boolean => e.state === 'on' && !e.waits

/** Whether the mod is given every note, hidden ones too, and so only the files that the person agreed to. */
const readsAll = (manifest: ModManifest, limited: boolean): boolean => manifest.permissions.includes('notes:read') && !limited

const message = (e: unknown): string =>
    e instanceof Error ? e.message : typeof e === 'string' ? e : String(e)

export function createModRuntime(deps: ModHostDeps): ModRuntime {
    const { clock } = deps
    const running = new Map<string, Running>()
    const refreshers: { t: ModViewTarget; cb: () => void }[] = []
    /** Ids whose fault is still on its way to core: a sync in that gap must not restart them. */
    const reporting = new Set<string>()
    let current: ModListEntry[] = []
    let previouslyOn: Set<string> | null = null
    let disposed = false
    let lastTick = clock.now()
    let queue: Promise<void> = Promise.resolve()

    // ---- the clock of one mod ----

    const pausedNow = (m: Running, now: number): number =>
        m.pausedTotal + (m.serving > 0 ? now - m.pauseStart : 0)
    const newWait = (m: Running, during: string): Wait => {
        const now = clock.now()
        return { start: now, pausedAt: pausedNow(m, now), during }
    }
    const elapsed = (m: Running, w: Wait, now: number): number =>
        now - w.start - (pausedNow(m, now) - w.pausedAt)
    const restart = (m: Running, w: Wait, now: number): void => {
        w.start = now
        w.pausedAt = pausedNow(m, now)
    }

    // ---- faults ----

    function stop(m: Running, why: string): void {
        if (m.gone) return
        m.gone = true
        running.delete(m.id)
        try {
            m.worker.terminate()
        } catch {
            // already gone
        }
        const calls = [...m.calls.values()]
        m.calls.clear()
        for (const c of calls) c.reject(new Error(why))
    }

    function publish(): void {
        const c = contributionsFor(current)
        deps.publish(current, c)
        // An icon name outside the app's own icons is kept until the icon library lands; publish
        // again then, so a name the library lacks falls back in the palette and toolbar too.
        const icons = [...c.commands, ...c.toolbar, ...c.pages].map(x => x.icon)
        if (iconLibraryState() !== 'loaded' && icons.some(i => !isIconName(i)))
            void loadIconLibrary().then(() => deps.publish(current, contributionsFor(current)))
    }

    function report(
        entry: ModListEntry,
        kind: ModFault['kind'],
        text: string,
        during: string,
    ): void {
        const fault = { kind, message: text, during }
        reporting.add(entry.id)
        current = current.map(e =>
            e.id === entry.id
                ? {
                      ...e,
                      state: 'crashed',
                      enabled: false,
                      lastFault: { ...fault, at: new Date().toISOString() },
                  }
                : e,
        )
        publish()
        deps.api
            .reportModFault(entry.id, fault)
            .then(updated => {
                current = current.map(e => (e.id === updated.id ? updated : e))
                publish()
            })
            .catch(() => {})
            .finally(() => reporting.delete(entry.id))
        deps.failureToast(
            kind === 'hung'
                ? `${entry.name} was switched off // it stopped answering`
                : `${entry.name} was switched off // it threw: ${text}`,
        )
    }

    /** The worker threw or hung. Only the first fault of a worker counts. */
    function fail(m: Running, kind: ModFault['kind'], text: string, during: string): void {
        if (m.gone || (kind === 'threw' && m.ready && [...m.refused].some(r => text.includes(r)))) return
        stop(m, kind === 'hung' ? `${m.entry.name} stopped answering` : text)
        report(m.entry, kind, text, during)
    }

    const duringNow = (m: Running): string =>
        !m.ready ? 'load' : ([...m.calls.values()][0]?.wait.during ?? 'background work')

    // ---- the watchdog ----

    function tick(): void {
        if (disposed) return
        const now = clock.now()
        const late = now - lastTick - MOD_PING_MS > MOD_PING_MS
        lastTick = now
        for (const m of [...running.values()]) {
            if (late) {
                if (m.serving > 0) m.pauseStart = now
                if (m.readyWait) restart(m, m.readyWait, now)
                if (m.pingWait) restart(m, m.pingWait, now)
                for (const c of m.calls.values()) restart(m, c.wait, now)
                continue
            }
            if (m.readyWait && elapsed(m, m.readyWait, now) >= MOD_HANG_MS) {
                fail(m, 'hung', `no answer within ${MOD_HANG_MS / 1000} seconds`, 'load')
                continue
            }
            const stuck = [...m.calls.values()].find(c => elapsed(m, c.wait, now) >= MOD_HANG_MS)
            if (stuck) {
                fail(m, 'hung', `no answer within ${MOD_HANG_MS / 1000} seconds`, stuck.wait.during)
                continue
            }
            if (m.pingWait && elapsed(m, m.pingWait, now) >= MOD_HANG_MS) {
                fail(m, 'hung', `no answer within ${MOD_HANG_MS / 1000} seconds`, 'background work')
                continue
            }
            if (m.ready && !m.pingWait) {
                m.pingWait = newWait(m, 'background work')
                send(m, { t: 'ping', n: ++m.pingSeq })
            }
        }
    }
    const stopTicking = clock.every(MOD_PING_MS, tick)

    // ---- talking to a worker ----

    function send(m: Running, msg: HostToWorker): void {
        try {
            m.worker.postMessage(msg)
        } catch (e) {
            fail(m, 'threw', message(e), duringNow(m))
        }
    }

    function call(
        m: Running,
        build: (call: number) => HostToWorker,
        during: string,
    ): Promise<unknown> {
        return new Promise((resolve, reject) => {
            const id = ++m.callSeq
            m.calls.set(id, { resolve, reject, wait: newWait(m, during), by: commandNow() })
            send(m, build(id))
        })
    }

    function fireRefresh(modId: string, viewId?: string): void {
        for (const r of [...refreshers]) {
            if (r.t.modId === modId && (viewId === undefined || r.t.viewId === viewId)) r.cb()
        }
    }

    /** Says once for each note when what the mod would have written is not saved. */
    function noteRefused(m: Running, e: LeftOutError): void {
        if (m.gone || m.refused.has(e.message)) return
        m.refused.add(e.message)
        if (e.unsaved) deps.failureToast(`${m.entry.name} // ${e.message}`)
    }

    /** The command from outside that the mod works for: a request does not say which call it is for, so that is told only while
     *  all that go on are of one command. */
    function commandOf(m: Running): string | undefined {
        const all = new Set(Array.from(m.calls.values(), c => c.by))
        return all.size === 1 ? [...all][0] : undefined
    }

    function serve(m: Running, msg: Extract<WorkerToHost, { t: 'request' }>): void {
        const now = clock.now()
        if (m.serving++ === 0) m.pauseStart = now
        const ctx = {
            manifest: m.manifest,
            limited: m.limited,
            blank: m.blank,
            deps,
            refresh: (viewId?: string) => fireRefresh(m.id, viewId),
        }
        // anything but a note that the mod writes may have the app save what the person typed
        const forIt = msg.method === 'notes.write' ? forModCommand : forCommand
        forIt(commandOf(m), () => callHost(ctx, msg.method, msg.args))
            .then(
                value => ({ t: 'reply', req: msg.req, ok: true, value }) as const,
                async e => {
                    if (e instanceof LeftOutError) noteRefused(m, e)
                    else if (message(e).includes(MOD_FILE_UNTOLD)) m.refused.add(message(e))
                    // one of its files was changed since it started: it starts anew, without the hidden notes
                    else if (msg.method === 'mod.readFile' && message(e).includes(MOD_FILE_CHANGED)) await runtime.sync().catch(() => {})
                    return { t: 'reply', req: msg.req, ok: false, error: message(e) } as const
                },
            )
            .then(reply => {
                if (--m.serving === 0) m.pausedTotal += clock.now() - m.pauseStart
                if (!m.gone) send(m, reply)
            })
    }

    function onWorkerMessage(m: Running, msg: WorkerToHost): void {
        if (m.gone || !msg) return
        switch (msg.t) {
            case 'ready':
                m.ready = true
                m.readyWait = null
                // a new worker is up: every open view of this mod draws again
                fireRefresh(m.id)
                break
            case 'pong':
                if (m.pingWait && msg.n === m.pingSeq) m.pingWait = null
                break
            case 'done': {
                const c = m.calls.get(msg.call)
                if (!c) break
                m.calls.delete(msg.call)
                if (msg.ok) {
                    c.resolve(msg.value)
                } else {
                    c.reject(new Error(msg.error))
                    fail(m, 'threw', msg.error, c.wait.during)
                }
                break
            }
            case 'request':
                serve(m, msg)
                break
            case 'fault':
                fail(m, 'threw', msg.message, duringNow(m))
                break
        }
    }

    // ---- starting and stopping ----

    let stopRetry: (() => void) | undefined
    function retryLater(): void {
        stopRetry?.()
        if (!disposed) stopRetry = clock.after(RETRY_MS, () => void runtime.sync().catch(retryLater))
    }

    async function start(entry: ModListEntry, manifest: ModManifest, isSecond = false): Promise<void> {
        const read = () => deps.api.readModFile(entry.id, manifest.entry, readsAll(manifest, !!entry.limited))
        let source: string
        try {
            // a save of the file can be halfway: read once more
            source = await read().catch(read)
        } catch (e) {
            // switched off, or changed, since the list was made: no fault of the mod
            const now = (await deps.api.listMods().catch(() => [])).find(x => x.id === entry.id)
            if (disposed) return
            if (now && (!runs(now) || !isSecond)) {
                current = current.map(x => (x.id === now.id ? now : x))
                if (runs(now) && now.manifest) await start(now, now.manifest, true)
                return
            }
            // no fault of the mod either: it is started once that can be told
            if (message(e).includes(MOD_FILE_UNTOLD)) {
                retryLater()
                return
            }
            report(entry, 'threw', `could not read ${manifest.entry}: ${message(e)}`, 'load')
            return
        }
        if (disposed) return
        let worker: WorkerLike
        try {
            worker = deps.makeWorker(workerSource(source))
        } catch (e) {
            report(entry, 'threw', message(e), 'load')
            return
        }
        const m: Running = {
            id: entry.id,
            entry,
            manifest,
            limited: !!entry.limited,
            refused: new Set(),
            blank: new Set(),
            worker,
            gone: false,
            ready: false,
            readyWait: null,
            pingWait: null,
            pingSeq: 0,
            callSeq: 0,
            calls: new Map(),
            serving: 0,
            pauseStart: 0,
            pausedTotal: 0,
        }
        m.readyWait = newWait(m, 'load')
        running.set(m.id, m)
        worker.onmessage = e => onWorkerMessage(m, e.data)
        worker.onerror = e => fail(m, 'threw', e.message || 'error', duringNow(m))
        send(m, { t: 'init', manifest })
    }

    function toastText(e: ModListEntry): string {
        const labels = MOD_PERMISSIONS.filter(p => e.permissions.includes(p)).map(
            p => PERMISSION_LABELS[p],
        )
        return labels.length
            ? `${e.name} is on // may ${labels.join(', ')}`
            : `${e.name} is on // touches nothing outside itself`
    }

    async function doSync(changed?: readonly string[]): Promise<void> {
        const list = await deps.api.listMods()
        if (disposed) return
        current = list.map(e =>
            reporting.has(e.id) && e.state === 'on' ? { ...e, state: 'crashed' as const } : e,
        )
        const want = new Map<string, ModListEntry>()
        for (const e of current) if (runs(e) && e.valid && e.manifest) want.set(e.id, e)
        for (const [id, m] of [...running]) {
            const e = want.get(id)
            const touched = !!e && !!changed?.some(p => p.startsWith(`${e.dir}/`))
            if (!e || touched || m.limited !== !!e.limited) stop(m, 'stopped')
            else m.entry = e
        }
        for (const e of want.values()) {
            if (disposed) return
            if (!running.has(e.id) && e.manifest) await start(e, e.manifest)
        }
        const on = new Set(current.filter(runs).map(e => e.id))
        const fresh = previouslyOn === null ? [] : current.filter(e => on.has(e.id) && !previouslyOn!.has(e.id))
        previouslyOn = on
        if (disposed) return
        publish()
        if (fresh.length === 1) deps.toast(toastText(fresh[0]))
        else if (fresh.length > 1) deps.toast(`${fresh.length} mods are on // ${fresh.map(e => e.name).join(', ')}`)
    }

    // ---- what the surfaces and the editor call ----

    /** The events told so far to the mods that are kept from hidden notes: each waits for an answer from core, and they keep their order. */
    let told: Promise<void> = Promise.resolve()

    function tellNote(m: Running, e: NoteEvent, withText: boolean): void {
        if (m.gone) return
        call(
            m,
            id => ({ t: 'hook', call: id, hook: e.kind, path: e.path, ...(withText ? { text: e.text } : {}) }),
            e.kind,
        ).catch(() => {})
    }

    const runtime: ModRuntime = {
        sync(changed) {
            const next = queue.then(() => doSync(changed))
            queue = next.catch(() => {})
            return next
        },
        noteEvent(e) {
            // a mod reaches no dot folder by `notes.read` either
            if (!isPlainPath(e.path)) return
            const hooked = [...running.values()].filter(m => m.manifest.adds.hooks?.includes(e.kind))
            const [all, others] = [true, false].map(is => hooked.filter(m => readsAll(m.manifest, m.limited) === is))
            for (const m of all) tellNote(m, e, true)
            if (others.length === 0) return
            // told only what core judged: a note hidden from ai not even by name, and what cannot be told counts as hidden
            const forIt = keepCommand()
            const judged = deps.api.openNote(e.path).catch(() => null)
            told = told.then(async () => {
                const note = await judged
                // gone since: its own text could have hidden it
                if (!note || note.hidden || (note.text === null && e.text !== '')) return
                forIt(() => {
                    for (const m of others) tellNote(m, { ...e, text: note.text ?? '' }, m.manifest.permissions.includes('notes:read'))
                })
            })
        },
        dispose() {
            stopRetry?.()
            if (disposed) return
            disposed = true
            stopTicking()
            for (const m of [...running.values()]) stop(m, 'stopped')
            refreshers.length = 0
        },
        render(t) {
            const m = running.get(t.modId)
            if (!m) return Promise.reject(new Error(`${t.modId} is not running`))
            return call(
                m,
                id => ({ t: 'render', call: id, kind: t.kind, viewId: t.viewId }),
                `render of ${t.kind} ${t.viewId}`,
            ) as Promise<ModViewContent>
        },
        action(t, action, data) {
            const m = running.get(t.modId)
            if (!m) return
            call(
                m,
                id => ({ t: 'action', call: id, kind: t.kind, viewId: t.viewId, action, data }),
                `action ${action}`,
            ).catch(() => {})
        },
        run(commandId) {
            const parsed = parseModCommandId(commandId)
            const m = parsed && running.get(parsed.modId)
            if (!parsed || !m) return
            if (!m.manifest.adds.commands?.some(c => c.id === parsed.localId)) return
            call(m, id => ({ t: 'command', call: id, id: parsed.localId }), `command ${parsed.localId}`).catch(
                () => {},
            )
        },
        onRefresh(t, cb) {
            const r = { t, cb }
            refreshers.push(r)
            return () => {
                const i = refreshers.indexOf(r)
                if (i >= 0) refreshers.splice(i, 1)
            }
        },
    }
    return runtime
}
