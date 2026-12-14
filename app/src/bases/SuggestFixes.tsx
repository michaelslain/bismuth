import { createMemo, createSignal, onCleanup, onMount, Show, type Component } from 'solid-js'
import type { Row } from '../../../core/src/bases/types'
import { api } from '../api'
import { installedBackendIds, loadAgentAvailability } from '../chat/agentAvailability'
import { pushFailureToast, pushToast } from '../ui/toastStore'
import Text from '../ui/Text'
import TextButton from '../ui/TextButton'
import { suggestCandidates, suggestFixes } from './linkFixActions'
import styles from './SuggestFixes.module.css'

export type SuggestFixesProps = {
    /** Every row the base shows right now, across its groups. */
    rows: readonly Row[]
    /** A turn landed: the host refetches so rows fill in as they arrive. */
    onTurn?: () => void
    class?: string
}

/**
 * The bar's `suggest fixes`: asks for a fix for each visible row that has none, 20 at a time.
 * Running, it reads `stop  40/1206`. It stops on press, when the pane closes, and after a turn
 * that suggested nothing; a failure is a toast. It shows nothing when every row has a fix, or where no ai agent can run (mobile, or none
 * installed).
 */
const SuggestFixes: Component<SuggestFixesProps> = props => {
    const [running, setRunning] = createSignal(false)
    const [progress, setProgress] = createSignal({ done: 0, total: 0 })
    const candidates = createMemo(() => suggestCandidates(props.rows))
    // Where no ai agent can run, the bar shows nothing: the in-process mobile backend has no
    // `/agents/free` route (the read fails), and a desktop with no agent installed answers
    // `/links/suggest` with 503. `installedBackendIds()` is null while unknown, 'failed' on mobile.
    onMount(() => void loadAgentAvailability())
    const aiAvailable = () => {
        const ids = installedBackendIds()
        return Array.isArray(ids) && ids.length > 0
    }
    let stopped = false
    onCleanup(() => (stopped = true))

    const start = async () => {
        const ids = candidates()
        if (ids.length === 0) return
        stopped = false
        setProgress({ done: 0, total: ids.length })
        setRunning(true)
        try {
            const r = await suggestFixes(ids, {
                send: batch => api.linkSuggest(batch),
                stopped: () => stopped,
                onTurn: t => {
                    setProgress({ done: t.done, total: t.total })
                    if (t.failed > 0)
                        pushFailureToast(
                            `ai could not suggest a fix for ${t.failed} of ${t.suggested + t.failed} rows`,
                        )
                    props.onTurn?.()
                },
            })
            if (r.end === 'nothing') pushToast('ai found no fix for the rest')
        } catch (e) {
            pushFailureToast(`suggest fixes failed: ${(e as Error).message}`, e)
        } finally {
            setRunning(false)
        }
    }

    return (
        <Show when={running() || (aiAvailable() && candidates().length > 0)}>
            <Text as="span" inherit class={[styles.bar, props.class].filter(Boolean).join(' ')}>
                <TextButton
                    quiet
                    onClick={() => (running() ? (stopped = true) : void start())}
                >
                    {running() ? 'stop' : 'suggest fixes'}
                </TextButton>
                <Show when={running()}>
                    <Text as="span" size="ui" tone="muted" class={styles.count}>
                        {progress().done}/{progress().total}
                    </Text>
                </Show>
            </Text>
        </Show>
    )
}

export default SuggestFixes
