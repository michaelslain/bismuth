// app/src/ui/DiffView.tsx
// One file's diff as a mono console: hunks parted by a `...` line, each line a number, a `-`/`+`
// mark and the text. A removed line carries a faint danger wash, an added line a faint success wash,
// an unchanged line is muted context. Long lines wrap. A binary file has nothing to show, and a diff
// cut at the line cap says so on a last muted line. Pure display: no state, no clicks of its own.
import { For, Show, type Component } from 'solid-js'
import type { DiffHunk, DiffLine } from '../../../core/src/daemonRuns/types'
import Text from './Text'
import styles from './DiffView.module.css'

export type DiffViewProps = {
    hunks: DiffHunk[]
    /** Not text: the hunks are ignored and the view says there is no preview. */
    binary?: boolean
    /** The diff was cut at the line cap: a last muted line says the rest is not shown. */
    truncated?: boolean
    /** Merged onto the root, so a caller can adjust one instance without forking the component. */
    class?: string
}

type Numbered = DiffLine & { no: number }

const MARK: Record<DiffLine['kind'], string> = { same: ' ', add: '+', del: '-' }

/** A hunk's lines with the number each shows: a removed line its old number, any other its new one. */
function numbered(h: DiffHunk): Numbered[] {
    let oldNo = h.oldStart
    let newNo = h.newStart
    return h.lines.map(l => {
        if (l.kind === 'del') return { ...l, no: oldNo++ }
        if (l.kind === 'add') return { ...l, no: newNo++ }
        oldNo++
        return { ...l, no: newNo++ }
    })
}

/** Digits of the largest number shown, so the number column is one width across every hunk. */
function digits(hunks: DiffHunk[]): number {
    let max = 1
    for (const h of hunks) {
        for (const l of numbered(h)) max = Math.max(max, l.no)
    }
    return String(max).length
}

const DiffView: Component<DiffViewProps> = props => {
    return (
        <div
            class={`${styles.diff} ${props.class ?? ''}`}
            style={{ '--diff-num-w': `${digits(props.hunks)}ch` }}
            data-testid="diff-view"
        >
            <Show
                when={!props.binary}
                fallback={
                    <Text as="div" size="micro" tone="muted" class={styles.gap}>
                        not text // no preview
                    </Text>
                }
            >
                <For each={props.hunks}>
                    {(h, i) => (
                        <>
                            <Show when={i() > 0}>
                                <Text
                                    as="div"
                                    size="micro"
                                    tone="faint"
                                    class={styles.gap}
                                >
                                    ...
                                </Text>
                            </Show>
                            <For each={numbered(h)}>
                                {l => (
                                    <div class={styles.line} data-diff={l.kind}>
                                        <Text
                                            as="span"
                                            size="micro"
                                            tone="faint"
                                            class={styles.no}
                                        >
                                            {l.no}
                                        </Text>
                                        <Text
                                            as="span"
                                            size="micro"
                                            inherit
                                            class={styles.mark}
                                        >
                                            {MARK[l.kind]}
                                        </Text>
                                        <Text
                                            as="span"
                                            size="micro"
                                            inherit
                                            class={styles.text}
                                        >
                                            {l.text}
                                        </Text>
                                    </div>
                                )}
                            </For>
                        </>
                    )}
                </For>
                <Show when={props.truncated}>
                    <Text as="div" size="micro" tone="muted" class={styles.gap}>
                        the rest is not shown // open the file
                    </Text>
                </Show>
            </Show>
        </div>
    )
}

export default DiffView
