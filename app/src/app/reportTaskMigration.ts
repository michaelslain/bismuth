import { api } from '../api'
import { sleep } from '../debounce'
import { migrationPollDelays } from '../migrationPoll'
import { plural } from '../plural'
import { pushToast, pushFailureToast } from '../ui/ToastHost'

// Report the boot-time task-syntax migration (core/src/taskMigrateRun.ts). It rewrites this
// vault's emoji task lines to bracket fields once, automatically, after taking a local git
// snapshot — the user chose that over a confirmation prompt, so these toasts are the ONLY
// thing that tells them it happened. `ran: null` is "not finished", not "nothing happened".
//
// Polls with exponential backoff (migrationPoll.ts: 2s, 4s, 8s, 16s by default, capped at a
// total ~60s budget) rather than a single fixed retry — the server's migration scan now
// starts only once its own tree build has settled (core/src/server.ts's boot warm-up chain),
// so on a large vault the report can still be `ran: null` well past one retry. Once the
// budget is exhausted with no result, this gives up silently: an old core with no migration
// endpoint at all would otherwise poll forever.
//
// Three outcomes are worth a toast, and only the first is good news. A BLOCKED run means the
// snapshot failed, so nothing was converted and nothing will be until it can be — silence
// there would leave a vault whose every date and priority is invisible to the app with no
// message anywhere. SKIPPED notes are still un-migrated for a per-file reason and have lost
// their fields until someone acts. Detail goes to the console, because a toast that named
// files would be unreadable and a console warning alone is invisible in a bundled app.
export async function reportTaskMigration(): Promise<void> {
    const poll = async (): Promise<Awaited<
        ReturnType<typeof api.taskMigration>
    > | null> => {
        try {
            return await api.taskMigration()
        } catch {
            return null // an older core, or the server is not up yet
        }
    }
    let report = await poll()
    if (report === null) return // nothing to report either way
    if (report.ran === null) {
        for (const delay of migrationPollDelays()) {
            await sleep(delay)
            const next = await poll()
            if (next === null) return
            report = next
            if (report.ran !== null) break
        }
        if (report.ran === null) return // budget exhausted — give up silently
    }
    if (report.blocked) {
        console.warn(
            `task migration: blocked — a vault snapshot could not be taken: ${report.snapshotError ?? 'unknown error'}`,
        )
        pushFailureToast(
            'Task syntax could not be converted — a vault snapshot failed, so nothing was changed',
        )
        return
    }
    if (report.ran)
        pushToast(
            `Converted ${plural(report.changed, 'task line', 'task lines')} in ${plural(
                report.files.length,
                'note',
                'notes',
            )} to the bracket syntax${report.snapshot ? ' // snapshot taken' : ''}`,
        )
    if (report.flagged.length > 0) {
        for (const f of report.flagged)
            console.warn(
                `task migration: could not convert ${f.file}:${f.line + 1} — ${f.text}`,
            )
        pushFailureToast(
            `${plural(report.flagged.length, 'line', 'lines')} could not be converted — see the console`,
        )
    }
    for (const s of report.skipped)
        console.warn(
            `task migration: left ${s.file} un-migrated (${s.reason})${s.error ? `: ${s.error}` : ''}`,
        )
    // Only worth a toast when this boot actually did (or tried to do) something. An
    // `unreadable` entry is recorded before anything can know whether the file even held
    // legacy syntax — it could not be read — so a permanently unreadable note (owned by
    // another user in a shared vault, or evicted by iCloud "optimize storage") would
    // otherwise toast on every single launch of an already-migrated vault, forever, which
    // destroys exactly the signal this is for. The console loop above stays unconditional.
    if (report.skipped.length > 0 && (report.ran || report.blocked))
        pushToast(
            `${plural(report.skipped.length, 'note was', 'notes were')} left un-migrated — see the console`,
        )
}
