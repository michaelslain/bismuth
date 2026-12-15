// Sample runs and a live RunSource for the daemon log's changes stories (dev-only, Storybook). NOT a
// story file: the `*.stories.*` glob skips underscore-prefixed files. The source holds real state, so
// a story's put back and redo flip the view they draw, and the text a host would toast is kept in
// `message()` for the story to show.
import { createSignal } from 'solid-js'
import type {
    DiffHunk,
    RunFileView,
    RunView,
    UndoResult,
} from '../../../core/src/daemonRuns/types'
import type { ActivityEvent } from '../../../core/src/daemonActivity'
import { putBackMessage, redoMessage, type RunSource } from './runChangesText'

const MIN = 60 * 1000
const at = (minAgo: number) => new Date(Date.now() - minAgo * MIN).toISOString()

/** A hunk from `' text'` / `'+text'` / `'-text'` lines. */
export function hunk(oldStart: number, newStart: number, ...lines: string[]): DiffHunk {
    return {
        oldStart,
        newStart,
        lines: lines.map(l => ({
            kind: l[0] === '+' ? 'add' : l[0] === '-' ? 'del' : 'same',
            text: l.slice(1),
        })),
    }
}

/** A changed file whose counts come from its hunks. */
export function fileView(
    path: string,
    change: RunFileView['change'],
    hunks: DiffHunk[],
    extra: Partial<RunFileView> = {},
): RunFileView {
    const lines = hunks.flatMap(h => h.lines)
    return {
        area: path.startsWith('.daemon/memory/') ? 'memory' : 'vault',
        path,
        change,
        added: lines.filter(l => l.kind === 'add').length,
        removed: lines.filter(l => l.kind === 'del').length,
        hunks,
        ...extra,
    }
}

const planMd = fileView('projects/plan.md', 'edited', [
    hunk(
        3,
        3,
        ' ## this week',
        '-- [ ] draft the launch post',
        '+- [x] draft the launch post [done 2026-12-12]',
        '+- [ ] send the draft to sam',
        ' - [ ] book flights',
    ),
    hunk(
        21,
        22,
        ' ## notes',
        '+the venue wants a final headcount by friday, so the invite list has to close before the weekend.',
        ' ',
    ),
])
const weekNote = fileView(
    'notes/weekly/2026-w50.md',
    'added',
    [
        hunk(
            1,
            1,
            '+# week 50',
            '+',
            '+- shipped the daemon undo spec',
            '+- two meetings moved to next week',
            '+- the housing note is still oversized',
        ),
    ],
)
const indexMd = fileView('notes/weekly/index.md', 'edited', [
    hunk(1, 1, ' # weekly notes', ' ', '+- [[2026-w50]]', ' - [[2026-w49]]'),
])
const oldDraft = fileView('inbox/old-draft.md', 'deleted', [
    hunk(1, 0, '-an old draft that nothing links to', '-and one more line'),
])
const memoryFile = fileView('.daemon/memory/people/sam.md', 'edited', [
    hunk(4, 4, ' prefers short emails', '+replies fastest before 10am'),
])
const logo = fileView('assets/logo.png', 'added', [], { binary: true })
const bigNote = fileView(
    'archive/2025/long-running-project-with-a-deeply-nested-folder-name/research/interviews/transcripts/session-14-summary.md',
    'edited',
    [hunk(8, 8, ' the second interview ran long', '-and was cut', '+and was cut short by a fire drill')],
)
const truncatedNote = fileView(
    'notes/huge-import.md',
    'edited',
    [hunk(1, 1, '-first line', '+first line, rewritten', ' second line')],
    { truncated: true },
)

const base = (id: string, over: Partial<RunView>): RunView => ({
    id,
    kind: 'cron',
    name: 'weekly-notes',
    startedAt: at(42),
    endedAt: at(41),
    files: [],
    others: [],
    ...over,
})

/** The runs the stories draw, by id. */
export const RUNS: Record<string, RunView> = {
    four: base('four', { files: [weekNote, indexMd, planMd, memoryFile] }),
    one: base('one', { files: [weekNote] }),
    left: base('left', { files: [weekNote, indexMd, planMd, memoryFile] }),
    others: base('others', {
        files: [weekNote, indexMd],
        others: [planMd, fileView('journal/2026-12-14.md', 'edited', [hunk(2, 2, '+written by hand while it ran')])],
    }),
    mixed: base('mixed', { files: [planMd, weekNote, oldDraft, logo, truncatedNote] }),
    none: base('none', {}),
    unrecorded: base('unrecorded', { unrecorded: 'no-repo' }),
    live: base('live', { endedAt: undefined, files: [weekNote, indexMd] }),
    interrupted: base('interrupted', { endedAt: undefined, startedAt: at(180), files: [weekNote, planMd] }),
    long: base('long', { files: [bigNote, weekNote] }),
    // As the server answers after a reload: the put back's own record says what it left.
    reloaded: base('reloaded', {
        files: [weekNote, indexMd, planMd, memoryFile],
        undoneAt: at(5),
        left: [
            { path: 'projects/plan.md', reason: 'conflict' },
            { path: 'notes/weekly/2026-w50.md', reason: 'moved' },
        ],
    }),
    // A redo that left one file: the others changed again, and the run can be put back again.
    partial: base('partial', {
        files: [weekNote, indexMd, planMd, memoryFile],
        undoneAt: at(5),
        partial: true,
        left: [{ path: 'projects/plan.md', reason: 'edited' }],
    }),
    many: base('many', {
        files: Array.from({ length: 40 }, (_, i) =>
            fileView(`notes/batch/note-${String(i + 1).padStart(2, '0')}.md`, i % 7 === 0 ? 'added' : 'edited', [
                hunk(1, 1, ` title ${i + 1}`, `-old line ${i}`, `+new line ${i}`),
            ]),
        ),
    }),
    page: base('page', { kind: 'page', name: 'reply-drafts', files: [indexMd, planMd] }),
}

/** What a put back leaves alone, per run, in the order the toast counts them. */
export const LEFT_ON_PUT_BACK: Record<string, UndoResult['left']> = {
    left: [
        { path: 'projects/plan.md', reason: 'conflict' },
        { path: 'notes/weekly/2026-w50.md', reason: 'edited' },
    ],
}

/** What a redo leaves alone, per run. */
export const LEFT_ON_REDO: Record<string, UndoResult['left']> = {
    left: [{ path: 'projects/plan.md', reason: 'edited' }],
}

export type FixtureRunSource = RunSource & {
    /** The toast text the last put back or redo would have shown, or ''. */
    message: () => string
    /** Lets a held load finish (see `hold`). */
    release: () => void
}

/** A RunSource over `RUNS` (or `runs`) with live state. `hold` keeps every run unloaded until
 *  `release()`, so a story can show the loading line. `null` in `runs` = no record. */
export function fixtureRunSource(
    opts: {
        runs?: Record<string, RunView | null>
        leftOnPutBack?: Record<string, UndoResult['left']>
        leftOnRedo?: Record<string, UndoResult['left']>
        hold?: boolean
    } = {},
): FixtureRunSource {
    const table = opts.runs ?? RUNS
    const leftTable = opts.leftOnPutBack ?? LEFT_ON_PUT_BACK
    const redoTable = opts.leftOnRedo ?? LEFT_ON_REDO
    const [views, setViews] = createSignal<Record<string, RunView | null | undefined>>({})
    const [lefts, setLefts] = createSignal<Record<string, UndoResult['left']>>({})
    const [busy, setBusy] = createSignal<Record<string, boolean>>({})
    const [message, setMessage] = createSignal('')
    const [held, setHeld] = createSignal(opts.hold ?? false)
    const asked = new Set<string>()
    const load = (id: string) => {
        asked.add(id)
        if (held() || id in views()) return
        setViews(v => ({ ...v, [id]: table[id] ?? null }))
    }
    const flip = (id: string, undo: boolean) => {
        const v = views()[id]
        if (!v) return
        const left = (undo ? leftTable[id] : redoTable[id]) ?? []
        setLefts(l => ({ ...l, [id]: left }))
        // A put back that left every file changed nothing, so the run is not put back; a redo that
        // left some leaves it put back, with its other files changed again.
        const everything = undo && left.length >= v.files.length
        const next: RunView = { ...v, undoneAt: undefined, left: undefined, partial: undefined }
        if (undo && !everything) {
            next.undoneAt = new Date().toISOString()
            if (left.length > 0) next.left = left
        } else if (!undo && left.length > 0) {
            next.undoneAt = v.undoneAt
            next.left = left
            next.partial = true
        }
        setViews(all => ({ ...all, [id]: next }))
        setMessage(
            undo
                ? putBackMessage(v.files.length, left.length)
                : redoMessage(v.files.length, left.length),
        )
        setBusy(b => ({ ...b, [id]: false }))
    }
    return {
        view: id => views()[id],
        left: id => views()[id]?.left ?? lefts()[id] ?? [],
        load,
        busy: id => busy()[id] ?? false,
        putBack: id => flip(id, true),
        redo: id => flip(id, false),
        message,
        release: () => {
            setHeld(false)
            asked.forEach(load)
        },
    }
}

/** A finished `weekly-notes` event carrying run `id` and a file count. */
export function runEvent(
    id: string,
    minAgo: number,
    over: Partial<ActivityEvent> = {},
): ActivityEvent {
    const v = RUNS[id]
    return {
        ts: at(minAgo),
        kind: v?.kind ?? 'cron',
        name: v?.name ?? 'weekly-notes',
        event: 'finished',
        outcome: 'success',
        durationMs: 8400,
        run: id,
        files: v ? v.files.length : undefined,
        file: `activity-${new Date().toISOString().slice(0, 10)}.jsonl`,
        ...over,
    }
}
