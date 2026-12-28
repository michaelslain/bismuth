// app/src/chat/ProviderBar.tsx
// The model dialog's line about the connector it shows, above that connector's models: which version
// is on this computer and whether a newer one is out, then `[update]` (only when one is), `[config]`
// (its own config file, in ProviderConfigEditor) and `[terminal]` (a terminal tab already running it).
//
// The installed version shows first; the newest one is looked up after, only for the connector on
// screen. An update runs in the backend, so it goes on when the dialog closes and shows here again when
// it reopens. A backend without these routes (the in-process one) draws nothing.
import { createEffect, createSignal, on, onCleanup, Show, type Component } from 'solid-js'
import styles from './ProviderBar.module.css'
import type { ProviderStatus } from '../../../core/src/agentBackends/providerUpdates'
import { api } from '../api'
import { openProviderTerminal } from '../terminalStart'
import Band from '../ui/Band'
import ErrorText from '../ui/ErrorText'
import Text from '../ui/Text'
import TextButton from '../ui/TextButton'
import { pushToast } from '../ui/toastStore'
import ProviderConfigEditor from './ProviderConfigEditor'
import { noteProviderStatus } from './providerNotice'
import { versionNote, versionText } from './providerVersion'

export type ProviderBarProps = {
    /** The connector's backend id. */
    provider: string
    /** `[terminal]` leaves the dialog for the new tab. */
    onClose: () => void
    /** How often a running update is asked about. */
    pollMs?: number
    class?: string
}

const ProviderBar: Component<ProviderBarProps> = props => {
    const [status, setStatus] = createSignal<ProviderStatus | null>(null)
    const [checked, setChecked] = createSignal(false)
    const [editing, setEditing] = createSignal(false)
    let timer: ReturnType<typeof setTimeout> | undefined
    // Counts connectors shown, so an answer about an earlier one is dropped.
    let shown = 0

    const show = (s: ProviderStatus) => {
        // A running update does not always know the version it replaces.
        noteProviderStatus(s)
        setStatus(was => (s.updating && !s.version && was?.id === s.id ? { ...s, version: was.version } : s))
        if (s.updating) poll(s.id)
    }
    const check = async (id: string) => {
        const mine = shown
        const s = await api.provider(id, true)
        if (mine !== shown) return
        show(s)
        setChecked(!s.updating)
    }
    const poll = (id: string) => {
        const mine = shown
        clearTimeout(timer)
        timer = setTimeout(async () => {
            try {
                const s = await api.provider(id, true)
                if (mine !== shown) return
                const was = status()?.version
                show(s)
                if (s.updating) return
                setChecked(true)
                // the same version again: the backend restarted and the update never finished
                if (!s.problem && s.version && s.version !== was) pushToast(updatedText(s))
            } catch {
                // the backend restarting in the middle: ask again
                if (mine === shown) poll(id)
            }
        }, props.pollMs ?? 1000)
    }
    const updatedText = (s: ProviderStatus) =>
        `${s.label.toLowerCase()} is now ${s.version}. New chats use it.`

    createEffect(
        on(
            () => props.provider,
            async id => {
                const mine = ++shown
                clearTimeout(timer)
                setStatus(null)
                setChecked(false)
                setEditing(false)
                try {
                    const s = await api.provider(id)
                    if (mine !== shown) return
                    show(s)
                    if (s.installed && !s.updating) await check(id)
                } catch {
                    if (mine === shown) setChecked(true)
                }
            },
        ),
    )
    onCleanup(() => {
        shown++
        clearTimeout(timer)
    })

    const update = async (s: ProviderStatus) => {
        const mine = shown
        setStatus({ ...s, updating: true, problem: undefined })
        try {
            const next = await api.updateProvider(s.id)
            if (mine === shown) show(next)
        } catch (e) {
            if (mine === shown) setStatus({ ...s, problem: e instanceof Error ? e.message : String(e) })
        }
    }
    const terminal = (id: string) => {
        openProviderTerminal(id)
        props.onClose()
    }

    return (
        <Show when={status()}>
            {s => (
                <Band
                    class={`${styles.root} ${props.class ?? ''}`}
                    padBlock={!!(s().problem || (s().newer && s().fixed))}
                    data-testid="provider-bar"
                >
                    <div class={styles.line}>
                        <Text as="span" size="ui" tone="muted" class={styles.version} title={versionNote(s(), checked())}>
                            {versionText(s())}
                        </Text>
                        <Show when={s().installed}>
                            <div class={styles.actions}>
                                <Show when={s().updating || (s().newer && !s().fixed)}>
                                    <TextButton disabled={s().updating} onClick={() => void update(s())}>
                                        {s().updating ? 'updating' : 'update'}
                                    </TextButton>
                                </Show>
                                <TextButton onClick={() => setEditing(true)}>config</TextButton>
                                <TextButton onClick={() => terminal(s().id)}>terminal</TextButton>
                            </div>
                        </Show>
                    </div>
                    <Show when={s().newer && s().fixed}>
                        <Text as="div" size="ui" tone="muted">
                            {s().fixed}
                        </Text>
                    </Show>
                    <Show when={s().problem}>
                        <ErrorText>{s().problem}</ErrorText>
                    </Show>
                    <Show when={editing()}>
                        <ProviderConfigEditor
                            provider={s().id}
                            name={s().label.toLowerCase()}
                            onClose={() => setEditing(false)}
                        />
                    </Show>
                </Band>
            )}
        </Show>
    )
}

export default ProviderBar
