import { createEffect, createSignal, on, Show, type Component } from 'solid-js'
import type { Row } from '../../../core/src/bases/types'
import Text from '../ui/Text'
import TextButton from '../ui/TextButton'
import { acceptRow, ignoreRow, type IgnoreVerb } from './linkFixActions'
import styles from './LinkFixCell.module.css'

export type LinkFixCellProps = {
    /** A problem row (`row.linkFix` is set); any other row renders nothing. */
    row: Row
    /** On a kanban card: the cell ends one tile in from the card's edge, where its text starts
     *  one tile in from the left (the card's gutter). */
    card?: boolean
    class?: string
}

/**
 * The `fix` cell of a broken-and-lonely-notes row: the fix as a sentence and the buttons that
 * act on it, visible without hovering. `link to Kant [ accept ] [ refuse ]`, `no fix yet
 * [ ignore ]`, `leave as it is [ ignore ]`, and `ignored [ restore ]` once ignored. A press
 * disables both buttons while it runs and, after a success, until the row changes or leaves the
 * base through the refetch the server's write triggers.
 */
const LinkFixCell: Component<LinkFixCellProps> = props => {
    const [busy, setBusy] = createSignal(false)
    const handle = () => props.row.linkFix
    const fix = () => handle()?.fix
    const sentence = (): string | undefined => {
        const s = props.row.note.fix
        return typeof s === 'string' && s ? s : undefined
    }
    const acceptable = () => {
        const f = fix()
        return !!f && f.kind !== 'leave'
    }
    const text = (): string => {
        if (handle()?.ignored) return 'ignored'
        return sentence() ?? 'no fix yet'
    }
    // A success stays busy: the refetch removes the row, and a second press before then would send a
    // second write. A row that stays (ignored rows shown, an undo that brings it back) changes its
    // `linkFix` value, which is what frees the buttons again.
    const state = () => {
        const h = handle()
        return `${h?.id}|${h?.ignored}|${h?.fix ? JSON.stringify(h.fix) : ''}`
    }
    createEffect(on(state, () => setBusy(false), { defer: true }))
    const run = async (work: () => Promise<boolean>) => {
        setBusy(true)
        let ok = false
        try {
            ok = await work()
        } finally {
            if (!ok) setBusy(false)
        }
    }
    const ignore = (verb: IgnoreVerb) => run(() => ignoreRow(props.row, verb))
    // The cell's presses are its own: a card, a kanban face or a row behind it must not start an
    // edit, a drag or an open. `stopPropagation` does not stop pointerdown or dblclick.
    const own = (e: Event) => e.stopPropagation()

    return (
        <Show when={handle()}>
            <Text
                as="span"
                inherit
                class={[styles.cell, props.card && styles.card, props.class].filter(Boolean).join(' ')}
                onClick={own}
                onDblClick={own}
                onPointerDown={own}
                onContextMenu={own}
            >
                <Text
                    as="span"
                    size="inherit"
                    tone={acceptable() && !handle()?.ignored ? 'default' : 'muted'}
                    class={styles.sentence}
                >
                    {text()}
                </Text>
                <Text as="span" inherit class={styles.buttons}>
                    <Show
                        when={!handle()?.ignored}
                        fallback={
                            <TextButton disabled={busy()} onClick={() => void ignore('restored')}>
                                restore
                            </TextButton>
                        }
                    >
                        <Show
                            when={acceptable()}
                            fallback={
                                <TextButton disabled={busy()} onClick={() => void ignore('ignored')}>
                                    ignore
                                </TextButton>
                            }
                        >
                            <TextButton
                                primary
                                disabled={busy()}
                                onClick={() => void run(() => acceptRow(props.row))}
                            >
                                accept
                            </TextButton>
                            <TextButton disabled={busy()} onClick={() => void ignore('refused')}>
                                refuse
                            </TextButton>
                        </Show>
                    </Show>
                </Text>
            </Text>
        </Show>
    )
}

export default LinkFixCell
