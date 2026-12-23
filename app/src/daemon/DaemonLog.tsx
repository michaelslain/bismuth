// app/src/daemon/DaemonLog.tsx
// The activity log list: one DaemonLogRow per event, grouped under day labels (logDays.ts), newest
// first as `events` already arrives (api.daemonLogs()). A row's line unfolds its detail (one open at
// a time, kept open across re-polls by logDetail.ts's `eventKey`); from there the row acts on the
// log file the event lives in: `[ open ]` it, `[ copy path ]`, or `[ delete ]` the entry. With a
// `runs` source an opened row of a recorded run shows what the run changed, and its put back
// (DaemonLogRow, RunChanges).
import { createMemo, createSignal, For, Show } from 'solid-js'
import type { ActivityEvent } from '../../../core/src/daemonActivity'
import DaemonLogRow from './DaemonLogRow'
import Text from '../ui/Text'
import { groupByDay } from './logDays'
import { eventKey, logPath } from './logDetail'
import { runIsLive, type RunSource } from './runChangesText'
import { now } from './clock'
import DaemonEmptyLine from './DaemonEmptyLine'
import styles from './DaemonLog.module.css'

export type DaemonLogProps = {
    events: ActivityEvent[]
    /** Opens a vault path — here an event's log file. Omitted → no `[ open ]`. */
    onOpen?: (path: string) => void
    /** Copies an event's log file path (vault-relative). Omitted → no `[ copy path ]`. */
    onCopyPath?: (path: string) => void
    /** Removes one event from its log file. Omitted → no `[ delete ]`. */
    onDelete?: (e: ActivityEvent) => Promise<void>
    /** Where an opened row's run (its recorded changes) is read from and put back through. Omitted
     *  → no changes block. The same `onOpen` opens a changed file. */
    runs?: RunSource
    class?: string
}

function DaemonLog(props: DaemonLogProps) {
    // Today's midnight: the labels change with the day, so a tick within it rebuilds no row.
    const today = createMemo(() => new Date(now()).setHours(0, 0, 0, 0))
    const [openKey, setOpenKey] = createSignal<string | null>(null)

    const days = createMemo(() => groupByDay(props.events, new Date(today())))

    const row = (e: ActivityEvent) => {
        const key = eventKey(e)
        const path = logPath(e)
        return (
            <DaemonLogRow
                event={e}
                now={new Date(today())}
                clock
                expanded={openKey() === key}
                onToggle={() => setOpenKey(k => (k === key ? null : key))}
                onOpenLog={
                    path && props.onOpen ? () => props.onOpen!(path) : undefined
                }
                onCopyPath={
                    path && props.onCopyPath
                        ? () => props.onCopyPath!(path)
                        : undefined
                }
                onDelete={
                    path && props.onDelete ? () => props.onDelete!(e) : undefined
                }
                runs={props.runs}
                live={runIsLive(props.events, e)}
                onOpenFile={props.onOpen}
            />
        )
    }

    return (
        <div
            data-testid="daemon-log"
            class={`${styles.log} ${props.class ?? ''}`}
        >
            <Show
                when={props.events.length > 0}
                fallback={<DaemonEmptyLine>nothing logged yet</DaemonEmptyLine>}
            >
                <For each={days()}>
                    {d => (
                        <>
                            <Text
                                size="micro"
                                tone="muted"
                                class={styles['log-day']}
                            >
                                {d.label}
                            </Text>
                            <For each={d.events}>{e => row(e)}</For>
                        </>
                    )}
                </For>
            </Show>
        </div>
    )
}

export default DaemonLog
