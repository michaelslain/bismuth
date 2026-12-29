// daemon/src/daemon/reactCron.ts
// A schedule cron with `reactTo: tasks, events` also runs a while after the person stops changing a task or an event.
// What counts as a change is read from the files (core/src/planFacts.ts), not from the watcher: an edit that leaves
// every dated task and every event as it was starts nothing.
//
// Per cron, `.daemon/state/cron-seen.json` holds the prints the last run started from. A run is due while the vault
// prints otherwise. That one comparison is made when the timer ends, when a run ends and when the daemon starts, so a
// change made during a run or while the daemon was off is found then. What the run itself wrote is taken over into
// the saved prints when it ends, so it does not start the next one.
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseJsonObj } from '../../../core/src/daemonState.ts'
import { readRun } from '../../../core/src/daemonRuns/store.ts'
import { buildDenyPaths } from '../../../core/src/visibility.ts'
import {
    factsDiffer,
    isDeniedPath,
    planFacts,
    plannedCalendars,
    type AgendaKind,
    type PlanFacts,
} from '../lib/corePlanFacts.js'
import { isOwner } from '../lib/owner'
import { writeOwn } from '../lib/ownFolder.ts'
import { enqueueWrite } from '../lib/writeQueue'
import type { VaultContext } from '../lib/config.ts'

/** Seconds of quiet before a change starts a run, when the cron names none. */
export const DEFAULT_SETTLE_SECS = 180

/** The part of a cron this module goes by. */
export type ReactJob = { file: string; reactTo: AgendaKind[]; settle: number }

/** What the module calls out to; tests swap these. */
export const reactSeams = { owner: isOwner, facts: planFacts, secondMs: 1000 }

type Watch = {
    /** The prints as they are now, kept up with every burst. */
    live?: PlanFacts
    timer?: ReturnType<typeof setTimeout>
    /** The wait has ended and nothing has been decided about it yet. */
    due?: boolean
    /** From `beforeRun` until `afterRun` has looked: what changes meanwhile is left to `afterRun`. */
    running?: boolean
    /** The last run may have caused what is left to look at, so one more run settles it. */
    followUp?: boolean
}

/** The vaults that are watched, each with what starts a cron there. */
const vaults = new Map<string, (file: string) => Promise<void>>()
const watches = new Map<string, Watch>()
/** One look at a cron's files at a time. */
const queues = new Map<string, Promise<unknown>>()

const keyOf = (ctx: VaultContext, job: ReactJob) => `${ctx.root}::${job.file}`

function watchOf(key: string): Watch {
    let w = watches.get(key)
    if (!w) watches.set(key, (w = {}))
    return w
}

function inTurn<T>(key: string, work: () => Promise<T>): Promise<T> {
    const next = (queues.get(key) ?? Promise.resolve()).then(work, work)
    const settled = next.catch(() => {})
    queues.set(key, settled)
    void settled.then(() => {
        if (queues.get(key) === settled) queues.delete(key)
    })
    return next
}

// ── the saved prints ────────────────────────────────────────────────────────

type Seen = { kinds: string; facts: PlanFacts }

const stateDir = (ctx: VaultContext) => join(ctx.root, '.daemon', 'state')
const seenFile = (ctx: VaultContext) => join(stateDir(ctx), 'cron-seen.json')
const kindsOf = (job: ReactJob) => [...job.reactTo].sort().join()

async function loadSeen(ctx: VaultContext): Promise<Record<string, Seen>> {
    const raw = await readFile(seenFile(ctx), 'utf-8').catch(() => '')
    return (parseJsonObj(raw) ?? {}) as Record<string, Seen>
}

/** The prints the cron's last run started from. None for a new cron, or for one that watches something else now. */
async function seenBy(ctx: VaultContext, job: ReactJob): Promise<PlanFacts | undefined> {
    const all = await loadSeen(ctx)
    const seen = Object.hasOwn(all, job.file) ? all[job.file] : undefined
    return seen?.kinds === kindsOf(job) && seen.facts && typeof seen.facts === 'object' ? seen.facts : undefined
}

/** Drop what is saved for crons whose file is gone, so one that is added again starts afresh. */
export async function forgetRemoved(ctx: VaultContext): Promise<void> {
    const gone = (file: string) => !existsSync(join(ctx.cronsDir, `${file}.md`))
    for (const file of Object.keys(await loadSeen(ctx)).filter(gone)) {
        const key = `${ctx.root}::${file}`
        clearTimeout(watches.get(key)?.timer)
        watches.delete(key)
    }
    await enqueueWrite(seenFile(ctx), async () => {
        const all = await loadSeen(ctx)
        const kept = Object.fromEntries(Object.entries(all).filter(([file]) => !gone(file)))
        if (Object.keys(kept).length < Object.keys(all).length)
            writeOwn(ctx, stateDir(ctx), seenFile(ctx), JSON.stringify(kept))
    })
}

const saveSeen = (ctx: VaultContext, job: ReactJob, facts: PlanFacts): Promise<void> =>
    enqueueWrite(seenFile(ctx), async () => {
        const all = await loadSeen(ctx)
        all[job.file] = { kinds: kindsOf(job), facts }
        writeOwn(ctx, stateDir(ctx), seenFile(ctx), JSON.stringify(all))
    })

/** Throws when what is hidden from the daemon cannot be told: nothing is read then. */
const scan = async (ctx: VaultContext, job: ReactJob, only?: string[]): Promise<PlanFacts> =>
    reactSeams.facts(ctx.root, job.reactTo, await buildDenyPaths(ctx.root, 'daemon'), only)

/** `facts` without the files that were hidden since: their names are not kept, and hiding one is no change. */
async function withoutHidden(ctx: VaultContext, facts: PlanFacts): Promise<PlanFacts> {
    const deny = await buildDenyPaths(ctx.root, 'daemon')
    const left = Object.entries(facts).filter(([p]) => !isDeniedPath(deny, p))
    return left.length < Object.keys(facts).length ? Object.fromEntries(left) : facts
}

// ── watching ────────────────────────────────────────────────────────────────

/** From now on a change in this vault may start `run`. */
export function startReacting(ctx: VaultContext, run: (file: string) => Promise<void>): void {
    vaults.set(ctx.root, run)
}

/** Forget this vault, or all of them; no timer is left. */
export function stopReacting(ctx?: VaultContext): void {
    for (const [key, w] of watches) {
        if (ctx && !key.startsWith(`${ctx.root}::`)) continue
        clearTimeout(w.timer)
        watches.delete(key)
    }
    if (ctx) vaults.delete(ctx.root)
    else vaults.clear()
}

/** Call the wait off, one that has just ended and is about to be looked at included. */
function disarm(w: Watch): void {
    clearTimeout(w.timer)
    w.timer = undefined
    w.due = false
}

/** Start the wait, or start it over. */
function arm(ctx: VaultContext, job: ReactJob): void {
    const run = vaults.get(ctx.root)
    if (!run) return
    const w = watchOf(keyOf(ctx, job))
    disarm(w)
    w.timer = setTimeout(() => {
        w.timer = undefined
        w.due = true
        void run(job.file).catch(err => console.error(`[cron:${ctx.name}] "${job.file}" change not looked at:`, err))
    }, job.settle * reactSeams.secondMs)
}

const isNote = (p: string) => /\.md$|\.base\.jsonl$/i.test(p)
const inDotFolder = (p: string) => p !== '.settings' && p.split('/').some(part => part.startsWith('.'))

/**
 * Look at a burst of changed `paths` (undefined: at the whole vault) for one cron, and start its wait when a task or an
 * event it watches changed. The first look at a new cron only notes how things are.
 */
export function noteChanges(ctx: VaultContext, job: ReactJob, paths?: string[]): Promise<void> {
    const key = keyOf(ctx, job)
    const touched = paths?.filter(p => !inDotFolder(p))
    if (touched?.length === 0) return Promise.resolve()
    return inTurn(key, async () => {
        if (!(await reactSeams.owner())) return
        const saved = await seenBy(ctx, job)
        const seen = saved && (await withoutHidden(ctx, saved))
        if (seen && seen !== saved) await saveSeen(ctx, job, seen)
        const w = watchOf(key)
        const was = w.live
        // a folder that was moved, or `.settings`, which says what is hidden, can change any file's print
        if (!seen || !was || !touched || !touched.every(isNote)) w.live = await scan(ctx, job)
        else {
            const now = await scan(ctx, job, touched)
            w.live = { ...was }
            for (const p of touched) {
                if (now[p] === undefined) delete w.live[p]
                else w.live[p] = now[p]
            }
        }
        if (!seen) return saveSeen(ctx, job, w.live)
        if (!factsDiffer(w.live, seen)) {
            // put back as it was: nothing is left to look at
            disarm(w)
        } else if (!was || factsDiffer(w.live, was) || (!touched && !w.timer)) arm(ctx, job)
    })
}

/** Whether the wait that ended is to start a run: a task or an event is other than when the cron's last run started.
 *  Not while a run, or the look at what it left, is under way, nor when that look called the wait off: a wait that the
 *  run's own edits started can end between the run and the look, where the prints still differ. */
export function takeDue(ctx: VaultContext, job: ReactJob): Promise<boolean> {
    const key = keyOf(ctx, job)
    return inTurn(key, async () => {
        const w = watchOf(key)
        if (!w.due || w.running) return false
        w.due = false
        const seen = await seenBy(ctx, job)
        return !!seen && factsDiffer(await scan(ctx, job), seen)
    })
}

// ── around a run ────────────────────────────────────────────────────────────

/** What a run is about to see, and what the one before it started from. */
export type RunStart = { facts: PlanFacts; before?: PlanFacts }

/** Called before the session starts. Undefined when the tasks and events could not be read. */
export function beforeRun(ctx: VaultContext, job: ReactJob): Promise<RunStart | undefined> {
    return inTurn(keyOf(ctx, job), async () => {
        try {
            const before = await seenBy(ctx, job)
            const facts = await scan(ctx, job)
            await saveSeen(ctx, job, facts)
            const w = watchOf(keyOf(ctx, job))
            w.live = facts
            w.running = true
            return { facts, before }
        } catch (err) {
            console.error(`[cron:${ctx.name}] "${job.file}" tasks and events not read:`, err)
            return undefined
        }
    })
}

/** Which of the changes between `start` and `end` the run made. A calendar that holds planned blocks is told apart by
 *  its prints already (they leave the blocks out), so what is left there is as good as always the person's. Where that
 *  is not sure, one more run looks at it, and never a second. */
export function settleAfterRun(
    start: PlanFacts,
    end: PlanFacts,
    by: { own: Set<string>; others: Set<string>; planned: (path: string) => boolean; recorded: boolean; followUp: boolean },
): { seen: PlanFacts; followUp: boolean } {
    const seen = { ...start }
    let followUp = false
    for (const p of new Set([...Object.keys(start), ...Object.keys(end)])) {
        if (start[p] === end[p]) continue
        const name = p.normalize('NFC') // the form a run record names files in
        const mine = by.own.has(name) && !by.others.has(name)
        const unsure = !by.recorded || (mine && by.planned(p))
        if (unsure ? by.followUp : mine) {
            if (end[p] === undefined) delete seen[p]
            else seen[p] = end[p]
        } else if (unsure) followUp = true
    }
    return { seen, followUp }
}

/** `before` with the files that a run alone changed as the run left them: `start` is what the run saw, `seen` that with
 *  its own changes. */
function takeOver(before: PlanFacts, start: PlanFacts, seen: PlanFacts): PlanFacts {
    const out = { ...before }
    for (const p of new Set([...Object.keys(start), ...Object.keys(seen)])) {
        if (seen[p] === start[p] || before[p] !== start[p]) continue
        if (seen[p] === undefined) delete out[p]
        else out[p] = seen[p]
    }
    return out
}

/** Called once a run has ended and its record is closed: takes over what the run wrote, and starts the wait again when
 *  the person changed something meanwhile. What a run that failed had to look at stays to be looked at: the next change,
 *  the schedule or a daemon start finds it. No wait starts for it here, so a failing run is not repeated. */
export function afterRun(
    ctx: VaultContext,
    job: ReactJob,
    start: RunStart | undefined,
    runId: string | undefined,
    failed: boolean,
): Promise<void> {
    const key = keyOf(ctx, job)
    return inTurn(key, async () => {
        if (!start) return
        const w = watchOf(key)
        w.running = false
        const end = await scan(ctx, job)
        const facts = await withoutHidden(ctx, start.facts)
        const record = runId ? await readRun(ctx.daemonDir, runId).catch(() => null) : null
        const names = (files: { area: string; path: string }[] = []) =>
            new Set(files.filter(f => f.area === 'vault').map(f => f.path))
        const own = names(record?.files)
        const others = names(record?.others)
        const recorded = !!record && !record.unrecorded
        const { seen, followUp } = settleAfterRun(facts, end, {
            own,
            others,
            planned: await plannedCalendars(ctx.root),
            recorded,
            followUp: w.followUp === true,
        })
        w.live = end
        // The run's own edits may have started a wait, so it is called off. One starts again for what the person changed,
        // also when the prints cannot be saved.
        if (failed && start.before) {
            const before = await withoutHidden(ctx, start.before)
            disarm(w)
            try {
                await saveSeen(ctx, job, takeOver(before, facts, seen))
            } finally {
                // what the person changed meanwhile was not in front of the run that failed
                if (recorded && !followUp && factsDiffer(end, seen)) arm(ctx, job)
            }
            return
        }
        w.followUp = followUp
        disarm(w)
        try {
            await saveSeen(ctx, job, seen)
        } finally {
            if (factsDiffer(end, seen)) arm(ctx, job)
        }
    })
}
