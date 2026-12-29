import { createMemo, createEffect, onCleanup, untrack } from 'solid-js'
import { settings } from '../settings'
import { lastChange } from '../serverVersion'
import { anyWorking } from '../daemon/daemonInboxApi'
import {
    daemonSnapshot,
    refreshDaemonSnapshot,
} from '../daemon/daemonSnapshotStore'

const FAST_MS = 5000

export type DaemonInboxPollDeps = {
    refreshInbox: () => Promise<unknown>
}

// Daemon inbox: unlike the graph-mode poll that used to live here, this one isn't gated on
// which tab is showing — the toolbar inbox badge needs to stay live regardless (plan §3, §6).
// 30s normally, tightened to ~5s while any page is mid-run so a just-approved action's
// done/failed status shows up promptly.
// `daemonPollFast` is a memo so the effect re-arms only when the boolean flips, never on a new
// snapshot object; each first read runs untracked so its own writes cannot feed back into the effect.
export function useDaemonInboxPoll(deps: DaemonInboxPollDeps): void {
    const { refreshInbox } = deps
    const daemonPollFast = createMemo(
        () => anyWorking() || daemonSnapshot().crons.some(c => c.running),
    )
    createEffect(() => {
        if (!settings.daemon.enabled) return
        const fast = daemonPollFast()
        untrack(() => void refreshInbox())
        const t = setInterval(() => void refreshInbox(), fast ? FAST_MS : 30000)
        onCleanup(() => clearInterval(t))
    })

    // The snapshot is read at the fast pace always, so the menu bar crystal and the status bar
    // show a job soon after it starts. The read is a few small files.
    createEffect(() => {
        if (!settings.daemon.enabled) return
        untrack(() => void refreshDaemonSnapshot())
        const t = setInterval(() => void refreshDaemonSnapshot(), FAST_MS)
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
