// app/src/daemon/DaemonInboxPage.tsx
// The inbox page (`::inbox`): every page the daemon has written for you. The pages come from the
// store App polls (daemonInboxApi.ts); mounting refreshes it once.
import { onMount, type Component } from 'solid-js'
import { settings } from '../settings'
import { inboxPages, inboxPagesFailed, inboxPagesLoaded, refreshDaemonPages } from './daemonInboxApi'
import { needsYouCount } from './daemonInboxLogic'
import { now } from './clock'
import DaemonInbox from './DaemonInbox'
import DaemonListPage from './DaemonListPage'

export type DaemonInboxPageProps = { onOpen: (path: string) => void }

const DaemonInboxPage: Component<DaemonInboxPageProps> = props => {
    const refresh = () => void refreshDaemonPages()
    onMount(() => {
        if (settings.daemon.enabled) refresh()
    })
    const waiting = () => needsYouCount(inboxPages(), now())
    return (
        <DaemonListPage
            icon="Inbox"
            title="inbox"
            readout={waiting() > 0 ? `${waiting()} ${waiting() === 1 ? 'needs' : 'need'} you` : ''}
            enabled={settings.daemon.enabled}
            loaded={inboxPagesLoaded()}
            failed={inboxPagesFailed()}
        >
            <DaemonInbox pages={inboxPages()} onOpen={props.onOpen} onChanged={refresh} />
        </DaemonListPage>
    )
}

export default DaemonInboxPage
