// app/src/daemon/DaemonProcesses.tsx
// Presentational services panel — the "services" facet's panel (UI label "services"; the type
// underneath is still DaemonProcess/`processes/`). Same shape as DaemonCrons.tsx minus a
// schedule column and `[ run ]` (a background service has neither a cron expression nor a
// discrete "run it now" action), so its hover action is `[ off ]`/`[ on ]` alone — see
// DaemonProcesses.module.css's `.list` for the narrower 4-column grid. `running` on DaemonProcess is always false (core exposes no per-process
// liveness file it can trust), so "live" here means enabled AND the daemon process itself is up
// (`daemonRunning`) — the same rule this file's own `toneFor` has always applied.
import { createMemo, For, Show } from 'solid-js'
import type { DaemonProcess } from '../../../core/src/daemonGraph'
import type { MenuItem } from '../ui/ContextMenu'
import TextButton from '../ui/TextButton'
import Text from '../ui/Text'
import DaemonSection from './DaemonSection'
import DaemonRow, { type DaemonRowTone } from './DaemonRow'
import DaemonMoreLine from './DaemonMoreLine'
import { processNeedsAttention, attentionFirst } from './daemonAttention'
import type { RowLimit } from './daemonRowBudget'
import { createRowDelete } from './createRowDelete'
import styles from './DaemonProcesses.module.css'

export type DaemonProcessesProps = {
    /** 'box' (default): the capped list inside its DaemonSection box. 'full': every row, no box
     *  of its own — the opened section's DaemonTakeover supplies the heading. */
    variant?: 'box' | 'full'
    /** Opens this section full screen — the box heading, its open button and its more-line call it. */
    onOpenSection?: () => void
    processes: DaemonProcess[]
    daemonRunning: boolean
    onOpen: (file: string) => void
    onToggle: (name: string, enabled: boolean) => void
    onDelete: (name: string) => Promise<void>
    limit?: RowLimit
    class?: string
}

function toneFor(process: DaemonProcess, daemonRunning: boolean): DaemonRowTone {
    if (!process.enabled) return 'off'
    return daemonRunning ? 'running' : 'idle'
}

function statusFor(process: DaemonProcess): string {
    return process.enabled ? 'on' : 'off'
}

function DaemonProcesses(props: DaemonProcessesProps) {
    const row = createRowDelete(name => props.onDelete(name))
    const full = () => props.variant === 'full'
    const sorted = createMemo(() =>
        attentionFirst(props.processes, p => processNeedsAttention(p, props.daemonRunning)),
    )
    const limited = createMemo(
        () => !full() && props.limit !== undefined && sorted().length > props.limit,
    )
    const shown = createMemo(() =>
        full() || props.limit === undefined
            ? sorted()
            : sorted().slice(0, props.limit),
    )

    function menuItems(process: DaemonProcess): MenuItem[] {
        const toggle: MenuItem = process.enabled
            ? {
                  label: 'Disable',
                  icon: 'PowerOff',
                  onSelect: () => props.onToggle(process.name, false),
              }
            : {
                  label: 'Enable',
                  icon: 'Power',
                  onSelect: () => props.onToggle(process.name, true),
              }
        return [toggle, row.deleteItem(process.name)]
    }

    const rowActions = (process: DaemonProcess) => {
        if (row.confirming(process.name)) return row.confirmEl(process.name)
        return (
            <TextButton
                onClick={e => {
                    e.stopPropagation()
                    props.onToggle(process.name, !process.enabled)
                }}
            >
                {process.enabled ? 'off' : 'on'}
            </TextButton>
        )
    }

    const listEl = () => (
        <div
            class={styles.list}
            data-variant={props.variant}
            data-testid={full() ? 'daemon-processes-full' : undefined}
        >
            <For each={shown()}>
                {process => (
                    <DaemonRow
                        name={process.name}
                        tone={toneFor(process, props.daemonRunning)}
                        status={statusFor(process)}
                        dim={!process.enabled}
                        onOpen={() =>
                            props.onOpen(
                                `.daemon/processes/${process.file}.md`,
                            )
                        }
                        onContextMenu={e =>
                            row.openMenu(menuItems(process), e)
                        }
                        actions={rowActions(process)}
                        confirming={row.confirming(process.name)}
                    />
                )}
            </For>
        </div>
    )
    return (
        <Show
            when={!full()}
            fallback={
                <>
                    <Show
                        when={props.processes.length > 0}
                        fallback={
                            <Text
                                tone="muted"
                                data-testid="daemon-processes-full-empty"
                            >
                                no services yet // ask the daemon
                            </Text>
                        }
                    >
                        {listEl()}
                    </Show>
                    {row.menuEl()}
                </>
            }
        >
            <DaemonSection
                title="services"
                count={props.processes.length}
                empty="no services yet // ask the daemon"
                isEmpty={props.processes.length === 0}
                onOpen={props.onOpenSection}
                class={props.class}
            >
                <Show when={props.processes.length > 0}>
                    {listEl()}
                    <Show when={limited()}>
                        <DaemonMoreLine
                            label={`+${sorted().length - (props.limit as number)} more`}
                            onOpen={props.onOpenSection}
                        />
                    </Show>
                </Show>
                {row.menuEl()}
            </DaemonSection>
        </Show>
    )
}

export default DaemonProcesses
