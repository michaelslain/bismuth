// app/src/daemon/DaemonServicesPage.tsx
// The services page (`::services`): the daemon's background processes, with on/off and delete. A new
// one comes from asking the daemon.
import { type Component } from 'solid-js'
import { api } from '../api'
import { settings } from '../settings'
import { createDaemonPoll } from './createDaemonPoll'
import { runDaemonAction } from './runDaemonAction'
import {
    SNAPSHOT_POLL_MS,
    daemonSnapshot,
    daemonSnapshotFailed,
    daemonSnapshotLoaded,
    pollDaemonSnapshot,
} from './daemonSnapshotStore'
import DaemonProcesses from './DaemonProcesses'
import DaemonListPage from './DaemonListPage'

export type DaemonServicesPageProps = { onOpen: (path: string) => void }

const DaemonServicesPage: Component<DaemonServicesPageProps> = props => {
    const enabled = () => settings.daemon.enabled
    createDaemonPoll(enabled, SNAPSHOT_POLL_MS, pollDaemonSnapshot)
    const processes = () => daemonSnapshot().processes
    return (
        <DaemonListPage
            icon="Server"
            title="services"
            readout={processes().length > 0 ? `${processes().filter(p => p.enabled).length} on` : ''}
            enabled={enabled()}
            loaded={daemonSnapshotLoaded()}
            failed={daemonSnapshotFailed()}
        >
            <DaemonProcesses
                processes={processes()}
                daemonRunning={daemonSnapshot().daemon.running}
                onOpen={props.onOpen}
                onToggle={(name, on) =>
                    void runDaemonAction(
                        () => api.setProcessEnabled(name, on),
                        "couldn't update the service",
                    )
                }
                onDelete={name =>
                    runDaemonAction(() => api.deleteProcess(name), "couldn't delete the service")
                }
            />
        </DaemonListPage>
    )
}

export default DaemonServicesPage
