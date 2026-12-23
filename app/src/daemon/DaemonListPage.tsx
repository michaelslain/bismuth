// app/src/daemon/DaemonListPage.tsx
// The frame of a daemon page that is one list (inbox, crons, services, log): a ViewBar naming it,
// with one readout and the page's own actions, over the scrolling list. With the daemon off it says
// how to wake it instead.
import { Show, type Component, type JSX } from 'solid-js'
import ViewBar, { Crumb } from '../ui/ViewBar'
import BarLabel from '../ui/BarLabel'
import EmptyState from '../ui/EmptyState'
import DaemonEmptyLine from './DaemonEmptyLine'
import styles from './DaemonListPage.module.css'

export type DaemonListPageProps = {
    /** The page's icon, the same one its tab wears. */
    icon: string
    title: string
    /** The one fact at the bar's right end, e.g. `3 need you`. Empty or omitted draws none. */
    readout?: string
    enabled: boolean
    /** False until the page's first read has landed: it says so instead of claiming an empty list. */
    loaded?: boolean
    /** The last read failed. Shown only while nothing has been read yet: later the old list stays. */
    failed?: boolean
    actions?: JSX.Element
    children: JSX.Element
    class?: string
}

const DaemonListPage: Component<DaemonListPageProps> = props => (
    <div
        class={[styles.page, props.class].filter(Boolean).join(' ')}
        data-testid="daemon-list-page"
        data-page={props.title}
    >
        <ViewBar
            identity={<Crumb icon={props.icon}>{props.title}</Crumb>}
            readouts={
                <Show when={props.enabled && props.readout}>{r => <BarLabel long={r()} />}</Show>
            }
            actions={<Show when={props.enabled}>{props.actions}</Show>}
        />
        <div class={styles.body}>
            <Show
                when={props.enabled}
                fallback={
                    <EmptyState fill>set daemon.enabled: true in .settings to wake it</EmptyState>
                }
            >
                <Show
                    when={props.loaded !== false}
                    fallback={
                        <DaemonEmptyLine>
                            {props.failed
                                ? "couldn't read the daemon, trying again"
                                : 'reading the daemon'}
                        </DaemonEmptyLine>
                    }
                >
                    {props.children}
                </Show>
            </Show>
        </div>
    </div>
)

export default DaemonListPage
