// app/src/ui/OptionRow.tsx
// A single-choice row: an icon mark, a label, and a faint sublabel on the row's trailing edge — the
// shape of a daemon crons row (name left, faint status right). Lives in a RowList and matches
// ListRow by metrics (see OptionRow.module.css).
// The "pick one of these scopes" control RecurrenceDialog hand-rolled as a bare <button>.
//
// Not TextButton (which enforces lowercase bracket labels) and not Button (documented internal-only) —
// a sentence-case, two-line, full-width choice row is a different control, so it is its own
// primitive rather than a special case of the label button.
import { For, Show, type Component } from 'solid-js'
import { Icon } from '../icons/Icon'
import { useTabStop } from './tabScopeContext'
import styles from './OptionRow.module.css'

export type OptionRowProps = {
    /** Icon name from the icon registry. */
    icon: string
    label: string
    sublabel?: string
    /** Faint columns after the label, each `ch` characters wide, so a list of rows reads as a table
     *  (in place of a sublabel). */
    cells?: { text: string; ch: number }[]
    /** Destructive tone — the mark, hover and focus ring take --danger instead of --accent. */
    danger?: boolean
    onClick: () => void
    class?: string
    /** Wins over the scope default (0 inside a TabScope, -1 outside). */
    tabindex?: number
}

const OptionRow: Component<OptionRowProps> = props => {
    const tabStop = useTabStop()
    return (
        <button
            type="button"
            tabindex={props.tabindex ?? tabStop()}
            class={styles['option-row']}
            classList={{
                [styles['danger']!]: !!props.danger,
                [props.class ?? '']: !!props.class,
            }}
            onClick={() => props.onClick()}
        >
            <span class={styles['option-ic']}>
                <Icon value={props.icon} />
            </span>
            <span class={styles['option-lab']}>{props.label}</span>
            <Show when={props.sublabel}>
                {s => <span class={styles['option-sub']}>{s()}</span>}
            </Show>
            <For each={props.cells ?? []}>
                {c => (
                    <span
                        class={styles['option-cell']}
                        style={{ 'flex-basis': `${c.ch}ch` }}
                    >
                        {c.text}
                    </span>
                )}
            </For>
        </button>
    )
}

export default OptionRow
