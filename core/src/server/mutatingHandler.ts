// core/src/server/mutatingHandler.ts

import { watchUserWrite } from '../daemonRuns/userWrites'
import type { SetKey } from '../definitionNotes'
import { error, type Handler } from '../routes/context'

export type MutatingOptions = {
    /** Whether the route notes by itself which of the paths it wrote. */
    notesOwn?: boolean
    /** For a route that changes nothing but settings of a file: those of `path`. */
    keysOf?: (body: any, path: string) => SetKey[]
}

/** The wrapper every mutating route runs through: marks the paths it writes as self-written, runs, then invalidates. */
export function createMutatingHandler(deps: {
    markSelfWritten(paths: string[]): void
    rearmSelfWritten(paths: string[]): void
    unmarkSelfWritten(paths: string[]): void
    invalidate(...paths: string[]): Promise<void>
    /** Whether the caller may not change `paths`: a note hidden from an agent's channel. Asked before
     *  anything is written, and answered with 403. */
    refuse?(req: Request, paths: string[]): Promise<boolean>
    /** The app is about to write `paths` (empty: unknown). Returns what to call once the write is
     *  over, or undefined while no run is recording: asked again during a request that takes long
     *  (a transcription, a calendar sync), so a run that starts in the middle of it knows. Left out
     *  where nothing records what a person saved (daemon run recording). */
    userWrite?(req: Request, paths: string[]): (() => void) | undefined
    /** Runs `run`, which writes `paths`, and notes what the person changes. `keysOf` gives the settings of a path where
     *  nothing else is changed. */
    noting?(req: Request, paths: string[], run: () => Promise<Response> | Response, keysOf?: (path: string) => SetKey[]): Promise<Response>
}) {
    const { markSelfWritten, rearmSelfWritten, unmarkSelfWritten, invalidate } =
        deps
    return function mutatingHandler(
        run: (req: Request, url: URL) => Promise<Response> | Response,
        pathOf?: (body: any) => string | string[] | undefined,
        /** The paths `refuse` is asked about, where they are not the ones written: a route that keeps
         *  a store of its own under `.daemon` names none and checks what the caller named itself. */
        gatedOf: (paths: string[]) => string[] = paths => paths,
        { notesOwn = false, keysOf }: MutatingOptions = {},
    ): Handler {
        return async (req, url) => {
            // Tee the body so we can both read it for path extraction and pass it to run.
            const cloned = req.clone()
            let paths: string[] = []
            let body: any
            if (pathOf) {
                try {
                    body = await cloned.json()
                    const p = pathOf(body)
                    if (typeof p === 'string') paths = [p]
                    else if (Array.isArray(p)) paths = p
                } catch {
                    // body wasn't JSON — that's fine, we just won't know the path
                }
            }
            const gated = gatedOf(paths)
            if (gated.length && (await deps.refuse?.(req, gated))) return error('forbidden', 403)
            const { userWrite } = deps
            const endUserWrite = userWrite && watchUserWrite(() => userWrite(req, paths))
            try {
                // Mark BEFORE run() performs the actual write, closing the race where the OS
                // watcher could notice the write before we've recorded it as self-written. This
                // means the mark is made on INTENT, not on confirmed success — run() can still
                // reject (EEXIST, a 404 on a stale path, ordinary validation failures, not just
                // exotic ones) with nothing written at all, so both failure shapes must take the
                // mark back off before returning: a throw (unmarkSelfWritten in the catch) AND a
                // route that returns an error Response directly instead of throwing (the status
                // check below) — several mutating routes do the latter on their everyday failure
                // paths (a 404 on set-property/delete-property, a 400 on set-setting, and others),
                // and run() resolves normally for those, so the catch alone would miss them.
                markSelfWritten(paths)
                let res: Response
                try {
                    const work = () => run(req, url)
                    res = await (deps.noting && !notesOwn ? deps.noting(req, paths, work, keysOf && (path => keysOf(body, path))) : work())
                } catch (e) {
                    unmarkSelfWritten(paths)
                    throw e
                }
                // Same reasoning as the catch above, for the non-throwing failure shape: nothing
                // was written (or shouldn't be trusted to have been), so the mark comes back off.
                // Fail-safe in the direction that matters — if a route ever returns >=400 after a
                // write genuinely landed, unmarking only costs one redundant invalidation wave (the
                // pre-existing, pre-Task-5 behaviour), never a lost external change.
                //
                // Otherwise (a genuine write): RE-arm now that run() has actually resolved, rather
                // than trusting the mark() made before it — some routes (a /move whose destination
                // takes a while to settle, e.g. a large tree) take longer than the debounce to
                // finish, and the original mark would already have expired by the time the watcher
                // notices the write, letting the echo through as a second, spurious invalidation.
                // NOTE: only extends paths STILL marked — see selfWriteMarks.ts's rearm() for why a
                // batch write (several paths marked together) must not resurrect one the watcher
                // already consumed while a LATER path in the same batch was still being written.
                if (res.status >= 400) unmarkSelfWritten(paths)
                else {
                    rearmSelfWritten(paths)
                }
                await invalidate(...paths)
                return res
            } finally {
                endUserWrite?.()
            }
        }
    }
}
