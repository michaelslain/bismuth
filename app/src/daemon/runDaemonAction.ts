// app/src/daemon/runDaemonAction.ts
// One press on a cron or service row: do it, then re-read the snapshot so the row shows it. A failure
// is a toast and nothing more, because the rows' own handlers have no catch of their own.
import { pushFailureToast } from '../ui/toastStore'
import { pollDaemonSnapshot } from './daemonSnapshotStore'

export async function runDaemonAction(act: () => Promise<unknown>, failed: string): Promise<void> {
    try {
        await act()
        await pollDaemonSnapshot()
    } catch (e) {
        pushFailureToast((e as Error).message || failed, e)
    }
}
