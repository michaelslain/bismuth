// app/src/daemon/DaemonLogPage.tsx
// The daemon log page (`::daemon-log`): what the daemon did, newest first. Owns the log poll and the
// run source an opened row reads its changes from; a live run's changes reload with the poll.
import { createSignal, type Component } from 'solid-js'
import type { ActivityEvent } from '../../../core/src/daemonActivity'
import { api } from '../api'
import { settings } from '../settings'
import { copyText } from '../ui/copyText'
import { pushFailureToast, pushToast } from '../ui/toastStore'
import { pushUndoToast } from '../undoToast'
import { vaultRoot } from '../vaultRoot'
import { tickClock } from './clock'
import { createDaemonPoll } from './createDaemonPoll'
import { createDaemonRunStore } from './daemonRunStore'
import { reuseEqual } from './snapshotEquality'
import DaemonLog from './DaemonLog'
import DaemonListPage from './DaemonListPage'

export type DaemonLogPageProps = { onOpen: (path: string) => void }

const LOG_POLL_MS = 5000
const LOG_LIMIT = 500

const DaemonLogPage: Component<DaemonLogPageProps> = props => {
    const enabled = () => settings.daemon.enabled
    const [events, setEvents] = createSignal<ActivityEvent[]>()
    const [failed, setFailed] = createSignal(false)
    const runs = createDaemonRunStore({
        api,
        toastUndo: pushUndoToast,
        toast: msg => void pushToast(msg),
        toastFail: pushFailureToast,
    })

    const load = async () => {
        try {
            const next = await api.daemonLogs({ limit: LOG_LIMIT })
            setEvents(prev => (prev ? reuseEqual(prev, next) : next))
            setFailed(false)
            runs.refreshLive()
        } catch {
            setFailed(true) // the previous log stays
        } finally {
            tickClock()
        }
    }
    createDaemonPoll(enabled, LOG_POLL_MS, load)

    // The ABSOLUTE path, so it pastes into any chat or terminal.
    const copyPath = async (path: string) => {
        const vault = await vaultRoot()
        copyText(vault ? `${vault}/${path}` : path, {
            ok: 'Copied path',
            fail: "Couldn't copy path",
        })
    }
    // Immediate, with an undo toast that writes the removed line back (every delete in the app).
    const deleteEntry = async (e: ActivityEvent): Promise<void> => {
        try {
            const line = await api.deleteDaemonLogEntry(e)
            if (e.file)
                pushUndoToast(`deleted log entry: ${e.name || e.kind}`, async () => {
                    await api.restoreDaemonLogEntry(e.file!, line)
                    await load()
                })
        } catch (err) {
            pushFailureToast((err as Error).message || "couldn't delete the log entry", err)
        }
        await load()
    }

    return (
        <DaemonListPage
            icon="List"
            title="daemon log"
            enabled={enabled()}
            loaded={events() !== undefined}
            failed={failed()}
        >
            <DaemonLog
                events={events() ?? []}
                runs={runs}
                onOpen={props.onOpen}
                onCopyPath={path => void copyPath(path)}
                onDelete={deleteEntry}
            />
        </DaemonListPage>
    )
}

export default DaemonLogPage
