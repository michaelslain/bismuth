// app/src/daemon/DaemonLogRow.tsx
// One daemon log event: the mono `time  who  what  note  duration` line (activityLine.ts formats it;
// the note says why it ran, why it failed or what it reported),
// which is a button that unfolds the event's detail underneath — the second-precision time, kind,
// exact duration and cause (logDetail.ts), the log file the event lives in, any detail text the
// daemon wrote (error output), and actions on that log: `[ open ]` the file, `[ copy path ]`, and
// `[ delete ]` this entry. Hovering a closed line shows an `[x]` past the duration that deletes it
// too. A delete is immediate; the caller's undo toast brings the entry back. Only the line toggles; clicks
// inside the detail never collapse it, so its text can be selected. The actions stop their click:
// the log box (DaemonSection) opens the section on any click it cannot trace to an item still
// inside it, and the confirm swap unmounts the button that was clicked.
// A row of a run that recorded its changes (`event.run`, a RunSource to read it from) shows `4 files`
// before the duration when closed and, opened, loads the run and draws its changes block
// (RunChanges.tsx) after the daemon's text and before the log actions.
import { createEffect, createSignal, Show, untrack } from 'solid-js'
import type { ActivityEvent } from '../../../core/src/daemonActivity'
import activityLine from './activityLine'
import { clockTime } from './logDays'
import { detailMeta, logPath } from './logDetail'
import PlainButton from '../ui/PlainButton'
import Text from '../ui/Text'
import TextButton from '../ui/TextButton'
import CloseButton from '../ui/CloseButton'
import RowActions from '../ui/RowActions'
import RunChanges from './RunChanges'
import { closedFiles, runBlock, type RunSource } from './runChangesText'
import styles from './DaemonLogRow.module.css'

export type DaemonLogRowProps = {
    event: ActivityEvent
    now: Date
    /** Opened log: the time cell is a clock (`HH:MM`) under a day label. */
    clock?: boolean
    expanded: boolean
    onToggle: () => void
    /** Opens the log file this event lives in. Omitted → no `[ open ]`. */
    onOpenLog?: () => void
    /** Copies that log file's path. Omitted → no `[ copy path ]`. */
    onCopyPath?: () => void
    /** Removes this event from its log file; the row stays in its confirm state until it settles.
     *  Omitted → no `[ delete ]`. */
    onDelete?: () => Promise<void>
    /** Where this event's run is read from and put back through. Omitted → no changes block. */
    runs?: RunSource
    /** The run is still going: its changes show, with no `[ put back ]`. */
    live?: boolean
    /** Opens a changed file (vault-relative). Omitted → no `[ open ]` under a diff. */
    onOpenFile?: (path: string) => void
    class?: string
}

function DaemonLogRow(props: DaemonLogRowProps) {
    const line = () => activityLine(props.event, props.now)
    const path = () => logPath(props.event)
    const hasActions = () =>
        props.onOpenLog !== undefined ||
        props.onCopyPath !== undefined ||
        props.onDelete !== undefined
    const run = () => props.event.run
    // Opening a row of a recorded run asks the source for it; whether it is already loaded is the
    // source's to know.
    createEffect(() => {
        const id = run()
        if (props.expanded && id && props.runs) untrack(() => props.runs?.load(id))
    })
    const view = () => {
        const id = run()
        return id && props.runs ? props.runs.view(id) : null
    }
    const block = () => (props.runs ? runBlock(props.event, view()) : 'none')
    // A delete is immediate; the caller's undo toast is the way back (every delete in the app).
    const [busy, setBusy] = createSignal(false)
    const remove = async () => {
        if (busy()) return
        setBusy(true)
        try {
            await props.onDelete?.()
        } finally {
            setBusy(false)
        }
    }

    return (
        <div
            class={`${styles.entry} ${props.class ?? ''}`}
            classList={{
                [styles['tone-fail']]: line().tone === 'fail',
                [styles['tone-live']]: line().tone === 'live',
                [styles['tone-ok']]: line().tone === 'ok',
            }}
            data-expanded={props.expanded ? '' : undefined}
            data-testid="daemon-log-row"
        >
            <div class={styles['line-row']} data-row-actions-host>
                <PlainButton
                    class={styles.line}
                    aria-expanded={props.expanded}
                    onClick={() => props.onToggle()}
                >
                    <Text as="span" inherit class={styles.time}>
                        {props.clock ? clockTime(props.event.ts) : line().time}
                    </Text>
                    <Text as="span" inherit class={styles.who}>
                        {line().who}
                    </Text>
                    <Text as="span" inherit class={styles.what}>
                        {line().what}
                    </Text>
                    <Text
                        as="span"
                        inherit
                        class={styles.note}
                        classList={{ [styles['note-wrap']]: props.clock }}
                        title={line().note ?? undefined}
                    >
                        {line().note ?? ''}
                    </Text>
                    <Show when={closedFiles(props.event)}>
                        {n => (
                            <Text as="span" inherit class={styles.files}>
                                {n()}
                            </Text>
                        )}
                    </Show>
                    <Text as="span" inherit class={styles.duration}>
                        {line().duration ?? ''}
                    </Text>
                </PlainButton>
                {/* The hover `[x]` floats over the line's end (RowActions), taking no width, so the
                    line runs full width at rest; an open row has the detail's own `[ delete ]`. */}
                <Show when={props.onDelete && !props.expanded}>
                    <RowActions>
                        <CloseButton
                            label="delete log entry"
                            disabled={busy()}
                            onClick={() => void remove()}
                        />
                    </RowActions>
                </Show>
            </div>
            <Show when={props.expanded}>
                <div class={styles.detail} data-testid="daemon-log-detail">
                    <Text as="span" size="micro" tone="muted">
                        {detailMeta(props.event)}
                    </Text>
                    <Show when={path()}>
                        {p => (
                            <Text as="span" size="micro" tone="muted" class={styles.path}>
                                {p()}
                            </Text>
                        )}
                    </Show>
                    <Show when={props.event.detail}>
                        {d => (
                            <Text as="span" size="micro" inherit class={styles.text}>
                                {d()}
                            </Text>
                        )}
                    </Show>
                    <Show when={block() === 'loading'}>
                        <Text as="span" size="micro" tone="muted">
                            loading changes
                        </Text>
                    </Show>
                    <Show when={block() === 'block' && view()}>
                        {v => (
                            <RunChanges
                                view={v()!}
                                left={props.runs!.left(run()!)}
                                busy={props.runs!.busy(run()!)}
                                onPutBack={
                                    props.live ? undefined : () => props.runs!.putBack(run()!)
                                }
                                onRedo={props.live ? undefined : () => props.runs!.redo(run()!)}
                                onOpen={props.onOpenFile}
                            />
                        )}
                    </Show>
                    <Show when={hasActions()}>
                        <div class={styles.actions}>
                            <Show when={props.onOpenLog}>
                                {o => (
                                    <TextButton
                                        onClick={e => {
                                            e.stopPropagation()
                                            o()()
                                        }}
                                    >
                                        open
                                    </TextButton>
                                )}
                            </Show>
                            <Show when={props.onCopyPath}>
                                {c => (
                                    <TextButton
                                        onClick={e => {
                                            e.stopPropagation()
                                            c()()
                                        }}
                                    >
                                        copy path
                                    </TextButton>
                                )}
                            </Show>
                            <Show when={props.onDelete}>
                                <TextButton
                                    danger="hover"
                                    disabled={busy()}
                                    onClick={e => {
                                        e.stopPropagation()
                                        void remove()
                                    }}
                                >
                                    delete
                                </TextButton>
                            </Show>
                        </div>
                    </Show>
                </div>
            </Show>
        </div>
    )
}

export default DaemonLogRow
