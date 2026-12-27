// What is running in the background now, as one list, whatever kind of work it is. Pure: the sources
// (chats, transcriptions, merges, saves) are read by the caller, and this says what each one is called,
// what it belongs to and in which order they are listed.
import { isCompanionable } from '../../../core/src/fileKinds'
import type { TranscribeJobState } from '../../../core/src/transcribeJobTypes'

export type RunningKind = 'chat' | 'transcribe' | 'merge' | 'save'

export type RunningJob = {
    /** Stable while the work runs, so a row stays the same row as its numbers move. */
    id: string
    kind: RunningKind
    /** The name of the thing the work belongs to: a chat's title, a file's name. */
    name: string
    /** What a click opens: a file's path or a page's content id. */
    open: string
    /** How far it is, 0 to 1. Absent when that is not known. */
    share?: number
}

export type RunningSources = {
    /** The content ids of the chats writing a reply, with the name each goes by. */
    chats: readonly { content: string; name: string }[]
    transcriptions: readonly TranscribeJobState[]
    merges: readonly { file: string; done: number; total: number }[]
    /** Paths whose save is taking long. */
    saves: readonly string[]
}

const fileName = (path: string) => path.split('/').pop() || path

/** Undefined until something is counted: `0 of 0` is not a share. */
const shareOf = (done: number, total: number): number | undefined => (total > 0 ? Math.min(1, done / total) : undefined)

/** What a saved file is part of: the ink of a PDF or an image is a file of its own (`<file>.draw`), and
 *  its page is where the person drew. */
const savedThing = (path: string): string => {
    const drawnOn = path.replace(/\.draw$/i, '')
    return drawnOn !== path && isCompanionable(drawnOn) ? drawnOn : path
}

const file = (kind: RunningKind, path: string, share?: number): RunningJob => ({
    id: `${kind}:${path}`,
    kind,
    name: fileName(path),
    open: path,
    ...(share === undefined ? {} : { share }),
})

/** Everything running: the work that says how far it is first, then chats, then saves, which are gone soonest. */
export function runningWork(s: RunningSources): RunningJob[] {
    const listed = new Set<string>()
    return [
        ...s.merges.map(m => file('merge', m.file, shareOf(m.done, m.total))),
        ...s.transcriptions
            .filter(j => j.state === 'running')
            .map(j => {
                const row = file('transcribe', j.file, shareOf(j.pages.filter(p => p.status === 'done' || p.status === 'failed').length, j.pages.length))
                // the app and a terminal can read one file at once: two rows, told apart by when they began
                if (listed.has(row.id)) row.id += `:${j.startedAt}`
                listed.add(row.id)
                return row
            }),
        ...s.chats.map(c => ({ id: `chat:${c.content}`, kind: 'chat' as const, name: c.name, open: c.content })),
        // two saves of one file are one row
        ...[...new Set(s.saves.map(savedThing))].map(p => file('save', p)),
    ]
}

const VERB: Record<Exclude<RunningKind, 'chat'>, string> = { transcribe: 'transcribing', merge: 'merging', save: 'saving' }

/** `merging thesis.pdf`, `chat working // garden plan`. */
export const runningWords = (j: Pick<RunningJob, 'kind' | 'name'>): string =>
    j.kind === 'chat' ? `chat working // ${j.name}` : `${VERB[j.kind]} ${j.name}`

export const runningPercent = (share: number): string => `${Math.floor(share * 100)}%`
