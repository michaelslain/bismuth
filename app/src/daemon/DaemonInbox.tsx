// app/src/daemon/DaemonInbox.tsx
// The inbox list: a flat list over the pages the daemon has written (core/src/daemonPages.ts).
// The open rows come first (due, failed, working, then scheduled, each group in its own sort, with no group
// headings), then every resolved (done/dismissed) row under a faint `resolved` label. `pages` is a
// prop: whoever renders the list owns the poll and passes the result down.
import { createMemo, For, Show } from 'solid-js'
import type { DaemonPage } from '../../../core/src/daemonPages'
import {
    dueSorted,
    failedSorted,
    scheduledSorted,
    resolvedSorted,
    workingSorted,
} from './daemonInboxLogic'
import InboxRow from './InboxRow'
import Text from '../ui/Text'
import { now } from './clock'
import DaemonEmptyLine from './DaemonEmptyLine'
import styles from './DaemonInbox.module.css'

export type DaemonInboxProps = {
    pages: DaemonPage[]
    onOpen: (path: string) => void
    onChanged: () => void
    class?: string
}

/** The same pages in the same order: a tick that moves nothing leaves the rows mounted. */
const sameRows = (a: DaemonPage[], b: DaemonPage[]) =>
    a.length === b.length && a.every((p, i) => p === b[i])

function DaemonInbox(props: DaemonInboxProps) {
    const due = createMemo(() => dueSorted(props.pages, now()), undefined, {
        equals: sameRows,
    })
    const failed = createMemo(() => failedSorted(props.pages))
    const working = createMemo(() => workingSorted(props.pages))
    const scheduled = createMemo(
        () => scheduledSorted(props.pages, now()),
        undefined,
        { equals: sameRows },
    )
    const resolved = createMemo(() => resolvedSorted(props.pages))
    const open = createMemo(() => [...due(), ...failed(), ...working(), ...scheduled()])
    const rows = (pages: DaemonPage[]) => (
        <For each={pages}>
            {p => (
                <InboxRow
                    page={p}
                    onOpen={props.onOpen}
                    onChanged={props.onChanged}
                />
            )}
        </For>
    )

    return (
        <div
            data-testid="daemon-inbox"
            class={`${styles.inbox} ${props.class ?? ''}`}
        >
            <Show
                when={open().length > 0}
                fallback={<DaemonEmptyLine>nothing needs you</DaemonEmptyLine>}
            >
                {rows(open())}
            </Show>
            <Show when={resolved().length > 0}>
                <Text size="ui" tone="muted" class={styles['resolved-label']}>
                    resolved
                </Text>
                {rows(resolved())}
            </Show>
        </div>
    )
}

export default DaemonInbox
