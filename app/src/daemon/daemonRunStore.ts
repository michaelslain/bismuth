// app/src/daemon/daemonRunStore.ts
// The daemon log's RunSource over the real api: one shared store, so a run's block in the box's log
// and in the opened log always show the same state. A finished run is fetched once; a live one is
// fetched again by `refreshLive()` (the page's poll); a put back or redo reloads its run. A record
// the server does not have (404) is `null`; any other failed fetch is not cached, so the next load
// asks again. The toasts are the host's, handed in as `toastUndo` / `toastFail`.
import { createSignal, untrack } from 'solid-js'
import type { api as realApi } from '../api'
import type { RunView, UndoResult } from '../../../core/src/daemonRuns/types'
import { putBackMessage, redoMessage, type RunSource } from './runChangesText'

/** The text `GET /daemon/run` answers a 404 with; the transport keeps the text, not the status. */
export const NO_SUCH_RUN = 'no such run'

export type DaemonRunStoreDeps = {
    api: Pick<typeof realApi, 'daemonRun' | 'undoDaemonRun' | 'redoDaemonRun'>
    toastUndo: (msg: string, undo: () => Promise<void>) => void
    /** A plain toast: a put back that left every file has nothing to undo. */
    toast: (msg: string) => void
    toastFail: (msg: string, e: unknown) => void
}

export type DaemonRunStore = RunSource & {
    /** Fetches every loaded run that has not ended again. */
    refreshLive: () => void
}

const reason = (e: unknown) => (e as Error)?.message || 'something went wrong'

export function createDaemonRunStore(deps: DaemonRunStoreDeps): DaemonRunStore {
    const [views, setViews] = createSignal<Record<string, RunView | null>>({})
    const [lefts, setLefts] = createSignal<Record<string, UndoResult['left']>>({})
    const [busy, setBusy] = createSignal<Record<string, boolean>>({})
    const inflight = new Set<string>()
    // Every id a row asked for, so a load that failed is asked again on the next live refresh.
    const asked = new Set<string>()

    const fetchView = async (id: string): Promise<void> => {
        if (inflight.has(id)) return
        inflight.add(id)
        try {
            const v = await deps.api.daemonRun(id)
            setViews(all => ({ ...all, [id]: v }))
        } catch (e) {
            if (reason(e).includes(NO_SUCH_RUN)) setViews(all => ({ ...all, [id]: null }))
        } finally {
            inflight.delete(id)
        }
    }

    const load = (id: string) => {
        asked.add(id)
        if (id in untrack(views) || inflight.has(id)) return
        void fetchView(id)
    }

    const refreshLive = () => {
        for (const [id, v] of Object.entries(untrack(views)))
            if (v && !v.endedAt) void fetchView(id)
        for (const id of asked) if (!(id in untrack(views))) void fetchView(id)
    }

    /** The call itself, then the run's fresh view. Throws the server's reason. */
    const perform = async (id: string, verb: 'undo' | 'redo') => {
        if (untrack(busy)[id]) return null
        setBusy(b => ({ ...b, [id]: true }))
        try {
            const res = await (verb === 'undo' ? deps.api.undoDaemonRun(id) : deps.api.redoDaemonRun(id))
            setLefts(l => ({ ...l, [id]: res.left }))
            const known = untrack(views)[id]
            try {
                const v = await deps.api.daemonRun(id)
                setViews(all => ({ ...all, [id]: v }))
                return {
                    total: v.files.length,
                    left: res.left.length,
                    reversible: verb === 'redo' || v.undoneAt !== undefined,
                }
            } catch {
                // It worked; only the reload failed. The next live refresh fetches it again.
                void fetchView(id)
                const total = known?.files.length ?? res.changed.length + res.left.length
                return {
                    total,
                    left: res.left.length,
                    reversible: verb === 'redo' || res.left.length < total,
                }
            }
        } catch (e) {
            // The run may have moved on under us (already put back): show what is true now.
            void fetchView(id)
            throw e
        } finally {
            setBusy(b => ({ ...b, [id]: false }))
        }
    }

    const putBack = async (id: string, quiet = false): Promise<void> => {
        const r = await perform(id, 'undo')
        if (!r || quiet) return
        const msg = putBackMessage(r.total, r.left)
        if (r.reversible) deps.toastUndo(msg, () => redo(id, true))
        else deps.toast(msg)
    }
    const redo = async (id: string, quiet = false): Promise<void> => {
        const r = await perform(id, 'redo')
        if (r && !quiet)
            deps.toastUndo(redoMessage(r.total, r.left), () => putBack(id, true))
    }

    return {
        view: id => views()[id],
        left: id => views()[id]?.left ?? lefts()[id] ?? [],
        load,
        busy: id => busy()[id] ?? false,
        putBack: id =>
            void putBack(id).catch(e => deps.toastFail(`couldn't put back // ${reason(e)}`, e)),
        redo: id =>
            void redo(id).catch(e => deps.toastFail(`couldn't bring back // ${reason(e)}`, e)),
        refreshLive,
    }
}
