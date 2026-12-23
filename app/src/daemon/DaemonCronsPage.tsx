// app/src/daemon/DaemonCronsPage.tsx
// The crons page (`::crons`): every scheduled or file-change job, with run, on/off and delete. There
// is no "new" here: a cron comes from the templates page (`[browse templates]`) or from asking the
// daemon.
import { type Component } from 'solid-js'
import { api } from '../api'
import { settings } from '../settings'
import { openTemplates } from '../templates/templatesTab'
import TextButton from '../ui/TextButton'
import { createDaemonPoll } from './createDaemonPoll'
import { runDaemonAction } from './runDaemonAction'
import {
    SNAPSHOT_POLL_MS,
    daemonSnapshot,
    daemonSnapshotFailed,
    daemonSnapshotLoaded,
    pollDaemonSnapshot,
} from './daemonSnapshotStore'
import DaemonCrons from './DaemonCrons'
import DaemonListPage from './DaemonListPage'

export type DaemonCronsPageProps = { onOpen: (path: string) => void }

const DaemonCronsPage: Component<DaemonCronsPageProps> = props => {
    const enabled = () => settings.daemon.enabled
    createDaemonPoll(enabled, SNAPSHOT_POLL_MS, pollDaemonSnapshot)
    const crons = () => daemonSnapshot().crons
    return (
        <DaemonListPage
            icon="Repeat"
            title="crons"
            readout={crons().length > 0 ? `${crons().filter(c => c.enabled).length} on` : ''}
            enabled={enabled()}
            loaded={daemonSnapshotLoaded()}
            failed={daemonSnapshotFailed()}
            actions={
                <TextButton onClick={() => openTemplates('crons', props.onOpen)}>
                    browse templates
                </TextButton>
            }
        >
            <DaemonCrons
                crons={crons()}
                daemonRunning={daemonSnapshot().daemon.running}
                onOpen={props.onOpen}
                onRun={name => void runDaemonAction(() => api.runCron(name), "couldn't run the cron")}
                onToggle={(name, on) =>
                    void runDaemonAction(
                        () => api.setCronEnabled(name, on),
                        "couldn't update the cron",
                    )
                }
                onDelete={name =>
                    runDaemonAction(() => api.deleteCron(name), "couldn't delete the cron")
                }
            />
        </DaemonListPage>
    )
}

export default DaemonCronsPage
