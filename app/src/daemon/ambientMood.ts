// The daemon's mood where no daemon chat is open: the menu bar icon and the jot panel.
import { settings } from '../settings'
import { deriveMood, type DaemonMood } from './daemonFaceModel'
import { anyWorking, dueCount } from './daemonInboxApi'
import { hasRecentFailure } from './daemonPageModel'
import { daemonSnapshot } from './daemonSnapshotStore'

/** Tracks the snapshot and the inbox. The half-hour a failure counts for is measured at each read,
 *  so it ends with the next snapshot that changes. */
export function ambientMood(): DaemonMood {
    const snap = daemonSnapshot()
    return deriveMood({
        enabled: settings.daemon.enabled,
        running: snap.daemon.running,
        cronsRunning: snap.crons.filter(c => c.running).length,
        recentFailure: hasRecentFailure(snap.crons, Date.now()),
        inboxDue: dueCount(),
        inboxWorking: anyWorking(),
        chatBusy: false,
        composing: false,
    })
}
