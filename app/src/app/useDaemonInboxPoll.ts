import { createMemo, createEffect, onCleanup, untrack } from 'solid-js'
import { settings } from '../settings'
import { lastChange } from '../serverVersion'
import { anyWorking } from '../daemon/daemonInboxApi'
import {
    daemonSnapshot,
    refreshDaemonSnapshot,
} from '../daemon/daemonSnapshotStore'

export type DaemonInboxPollDeps = {
    refreshInbox: () => Promise<unknown>
}

// Daemon inbox: unlike the graph-mode poll that used to live here, this one isn't gated on
// which tab is showing — the toolbar inbox badge needs to stay live regardless (plan §3, §6).
// 30s normally, tightened to ~5s while any page is mid-run so a just-approved action's
// done/failed status shows up promptly. Reading anyWorking() here (tracked) re-arms the
// interval whenever it flips.
// `fast` is a memo so the effect re-arms only when the boolean flips, never on a new snapshot
// object; the tick runs untracked so its own writes cannot feed back into the effect.
export function useDaemonInboxPoll(deps: DaemonInboxPollDeps): void {
    const { refreshInbox } = deps
    const daemonPollFast = createMemo(
        () => anyWorking() || daemonSnapshot().crons.some(c => c.running),
    )
    createEffect(() => {
        if (!settings.daemon.enabled) return
        // The snapshot rides the same timer so the status bar's daemon readout tracks the
        // daemon page's (both read daemonSnapshotStore).
        const fast = daemonPollFast()
        const tick = () => {
            void refreshInbox()
            void refreshDaemonSnapshot()
        }
        untrack(tick)
        const t = setInterval(tick, fast ? 5000 : 30000)
        onCleanup(() => clearInterval(t))
    })

    // Also refresh right away on any structural vault change (a new/edited page under
    // .daemon/pages/*.md bumps `tree` — see server.ts's DAEMON_PAGE_RE) instead of waiting out
    // the poll interval above.
    createEffect(() => {
        const c = lastChange()
        if (c.version === 0) return
        if (!settings.daemon.enabled) return
        if (c.dirty?.tree === false && c.dirty?.graph === false) return
        void refreshInbox()
    })
}
