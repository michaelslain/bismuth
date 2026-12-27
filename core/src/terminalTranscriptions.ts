// core/src/terminalTranscriptions.ts
// The transcriptions `bismuth transcribe` runs in a terminal on this vault. Each is its own process, so
// it tells the app how far it is (POST /transcribe/running, cli/src/tellAppTranscribing.ts) and this holds
// what it last said, in memory only: a server that restarts hears from it again within a beat. Nothing here can stop
// one or answer its questions; the terminal it runs in does that.
import { pidAlive } from './daemonState'
import { onFileReplaced } from './fileId'
import { AppError } from './error'
import { checkPageFile } from './transcribe'
import type { RunningTranscription } from './transcribeJob'
import type { TerminalTranscriptionReport, TranscribePageState } from './transcribeJobTypes'

/** How often a run says it is still there, whatever its pages do. */
export const TERMINAL_BEAT_MS = 5000
/** A run unheard for this many beats is over even when its pid lives: another process may have the pid. */
const MISSED_BEATS = 6

type Run = RunningTranscription & { pid: number; heard: number }

const runs = new Map<string, Run>()

onFileReplaced((from, to) => {
    for (const r of runs.values()) if (r.fileId === from) r.fileId = to
})

const STATUSES: readonly unknown[] = ['queued', 'reading', 'done', 'failed']
const isPage = (p: unknown): p is TranscribePageState => {
    const s = p as Partial<TranscribePageState> | null
    return !!s && Number.isInteger(s.page) && STATUSES.includes(s.status)
}

/** Take what a run says about itself. True when it was not in the list before and now is. */
export function reportTerminalTranscription(root: string, r: TerminalTranscriptionReport, now = Date.now()): boolean {
    if (typeof r?.run !== 'string' || !r.run) throw new AppError('EINVAL', 'run must be a string', 400)
    if (r.ended) {
        runs.delete(r.run)
        return false
    }
    checkPageFile(r.file)
    if (!Number.isInteger(r.pid) || r.pid <= 0) throw new AppError('EINVAL', 'pid must be a process id', 400)
    if (!Array.isArray(r.pages) || !r.pages.every(isPage)) throw new AppError('EINVAL', 'pages must be a list of page states', 400)
    if (!Number.isFinite(r.startedAt)) throw new AppError('EINVAL', 'startedAt must be a time', 400)
    if (r.fileId !== null && typeof r.fileId !== 'string') throw new AppError('EINVAL', 'fileId must be a string or null', 400)
    const was = runs.get(r.run)
    runs.set(r.run, {
        root,
        // the run knows the id it began with; a save of the file since is known here
        fileId: was ? was.fileId : r.fileId,
        pid: r.pid,
        heard: now,
        state: {
            file: r.file,
            state: 'running',
            pages: r.pages.map(({ page, status }) => ({ page, status })),
            startedAt: r.startedAt,
            mathPending: [],
        },
    })
    return !was
}

/** The runs still going. One whose process died, or that went quiet, is forgotten here. */
export function terminalTranscriptions(now = Date.now()): RunningTranscription[] {
    for (const [id, run] of runs) if (!pidAlive(run.pid) || now - run.heard > TERMINAL_BEAT_MS * MISSED_BEATS) runs.delete(id)
    return [...runs.values()]
}

/** Forget every run (tests). */
export function resetTerminalTranscriptions(): void {
    runs.clear()
}
