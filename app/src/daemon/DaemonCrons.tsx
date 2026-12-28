// app/src/daemon/DaemonCrons.tsx
// The crons list: every enabled cron, attention first, then one `show N disabled` line that expands
// the disabled ones in place. Takes data + callbacks only (no `api`/`pushToast`/store imports; the
// host wires those). The tone comes from cronStatus.ts (`cronTone`): the
// enabled/running/failed/idle base key, with killed counting as failed, and cronFrequency.ts words
// the schedule. `statusFor` here is the human-readable text ('ok 4m ago', 'failed 2h ago', not
// colour alone). The dot only glows 'running' while the daemon PROCESS itself is up
// (`daemonRunning`): a cron cannot be live if the machine daemon is down, so a stale `running` flag
// falls back to whatever the cron last did (failed/ok/idle).
import { createMemo, createSignal, For, Show } from 'solid-js'
import type { DaemonCron } from '../../../core/src/daemonGraph'
import type { MenuItem } from '../ui/ContextMenu'
import { relTimeISO } from '../relTime'
import TextButton from '../ui/TextButton'
import DaemonRow from './DaemonRow'
import DaemonMoreLine from './DaemonMoreLine'
import { cronTone } from './cronStatus'
import cronFrequency from './cronFrequency'
import { cronNeedsAttention, attentionFirst } from './daemonAttention'
import { createRowDelete } from './createRowDelete'
import { now } from './clock'
import DaemonEmptyLine from './DaemonEmptyLine'
import styles from './DaemonCrons.module.css'

export type DaemonCronsProps = {
    crons: DaemonCron[]
    daemonRunning: boolean
    onOpen: (file: string) => void
    onRun: (name: string) => void
    onToggle: (name: string, enabled: boolean) => void
    onDelete: (name: string) => Promise<void>
    class?: string
}

function statusFor(cron: DaemonCron, daemonRunning: boolean): string {
    const tone = cronTone(cron, daemonRunning)
    if (tone === 'off') return 'off'
    if (tone === 'running') return 'running'
    if (tone === 'failed')
        return `failed ${relTimeISO(cron.lastFired!.timestamp, now())}`
    if (tone === 'ok')
        return `ok ${relTimeISO(cron.lastFired!.timestamp, now())}`
    return 'never'
}

/** A file-change cron has no cron expression to summarize — show what it watches instead. */
function metaFor(cron: DaemonCron): string {
    if (cron.on === 'file-change')
        return cron.watch ? `on change: ${cron.watch}` : 'on change'
    const times = cron.schedule ? cronFrequency(cron.schedule) : ''
    return times && cron.reactTo?.length ? `${times}, on changes` : times
}

function DaemonCrons(props: DaemonCronsProps) {
    const row = createRowDelete(name => props.onDelete(name))
    // Enabled crons sort attention first; disabled ones always go last, summarised by one
    // `show N disabled` line that expands them in place.
    const sorted = createMemo(() =>
        attentionFirst(
            props.crons.filter(c => c.enabled),
            c => cronNeedsAttention(c, props.daemonRunning),
        ),
    )
    const disabled = createMemo(() => props.crons.filter(c => !c.enabled))
    const [showDisabled, setShowDisabled] = createSignal(false)
    const disabledEl = () => (
        <Show when={disabled().length > 0}>
            <DaemonMoreLine
                label={
                    showDisabled()
                        ? 'hide disabled'
                        : `show ${disabled().length} disabled`
                }
                onOpen={() => setShowDisabled(v => !v)}
            />
            <Show when={showDisabled()}>
                {listEl(disabled(), 'daemon-crons-disabled')}
            </Show>
        </Show>
    )
    function menuItems(cron: DaemonCron): MenuItem[] {
        const toggle: MenuItem = cron.enabled
            ? {
                  label: 'Disable',
                  icon: 'PowerOff',
                  onSelect: () => props.onToggle(cron.name, false),
              }
            : {
                  label: 'Enable',
                  icon: 'Power',
                  onSelect: () => props.onToggle(cron.name, true),
              }
        return [
            {
                label: 'Run now',
                icon: 'Play',
                disabled: cron.running,
                onSelect: () => props.onRun(cron.name),
            },
            { ...toggle, separatorBefore: true },
            row.deleteItem(cron.name, cron.running),
        ]
    }

    const rowActions = (cron: DaemonCron) => {
        if (row.confirming(cron.name)) return row.confirmEl(cron.name)
        return (
            <>
                <TextButton
                    disabled={cron.running}
                    onClick={e => {
                        e.stopPropagation()
                        props.onRun(cron.name)
                    }}
                >
                    run
                </TextButton>
                <TextButton
                    onClick={e => {
                        e.stopPropagation()
                        props.onToggle(cron.name, !cron.enabled)
                    }}
                >
                    {cron.enabled ? 'off' : 'on'}
                </TextButton>
            </>
        )
    }

    const listEl = (crons: DaemonCron[], testid: string) => (
        <div class={styles.cronsList} data-testid={testid}>
            <For each={crons}>
                {cron => (
                    <DaemonRow
                        name={cron.name}
                        tone={cronTone(cron, props.daemonRunning)}
                        status={statusFor(cron, props.daemonRunning)}
                        meta={metaFor(cron)}
                        dim={!cron.enabled}
                        onOpen={() =>
                            props.onOpen(
                                `.daemon/crons/${cron.file}.md`,
                            )
                        }
                        onContextMenu={e => row.openMenu(menuItems(cron), e)}
                        actions={rowActions(cron)}
                        confirming={row.confirming(cron.name)}
                    />
                )}
            </For>
        </div>
    )
    return (
        <div class={props.class}>
            <Show
                when={props.crons.length > 0}
                fallback={
                    <DaemonEmptyLine data-testid="daemon-crons-empty">
                        no crons yet // ask the daemon
                    </DaemonEmptyLine>
                }
            >
                <Show when={sorted().length > 0}>
                    {listEl(sorted(), 'daemon-crons')}
                </Show>
                {disabledEl()}
            </Show>
            {row.menuEl()}
        </div>
    )
}

export default DaemonCrons
