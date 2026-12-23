// app/src/daemon/DaemonProcesses.tsx
// The services list (UI label "services"; the type underneath is DaemonProcess/`processes/`): every
// service, attention first. Same shape as DaemonCrons.tsx minus a schedule column and `[ run ]` (a
// background service has neither a cron expression nor a discrete "run it now" action), so its
// hover action is `[ off ]`/`[ on ]` alone; see DaemonProcesses.module.css's `.list` for the
// narrower 4-column grid. `running` on DaemonProcess is always false (core exposes no per-process
// liveness file it can trust), so "live" here means enabled AND the daemon process itself is up
// (`daemonRunning`), the rule `toneFor` applies.
import { createMemo, For, Show } from 'solid-js'
import type { DaemonProcess } from '../../../core/src/daemonGraph'
import type { MenuItem } from '../ui/ContextMenu'
import TextButton from '../ui/TextButton'
import DaemonRow, { type DaemonRowTone } from './DaemonRow'
import { processNeedsAttention, attentionFirst } from './daemonAttention'
import { createRowDelete } from './createRowDelete'
import DaemonEmptyLine from './DaemonEmptyLine'
import styles from './DaemonProcesses.module.css'

export type DaemonProcessesProps = {
    processes: DaemonProcess[]
    daemonRunning: boolean
    onOpen: (file: string) => void
    onToggle: (name: string, enabled: boolean) => void
    onDelete: (name: string) => Promise<void>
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
    const sorted = createMemo(() =>
        attentionFirst(props.processes, p => processNeedsAttention(p, props.daemonRunning)),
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
        <div class={styles.list} data-testid="daemon-processes">
            <For each={sorted()}>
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
        <div class={props.class}>
            <Show
                when={props.processes.length > 0}
                fallback={
                    <DaemonEmptyLine data-testid="daemon-processes-empty">
                        no services yet // ask the daemon
                    </DaemonEmptyLine>
                }
            >
                {listEl()}
            </Show>
            {row.menuEl()}
        </div>
    )
}

export default DaemonProcesses
