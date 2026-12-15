// app/src/daemon/RunChanges.tsx
// The changes block of an opened daemon log row: what a run did to the vault's files. A first line
// (`4 files changed` + `[ put back ]`, or `changes put back` + `[ redo ]`), one warning line per
// file a put back left alone, then a row per file: a chevron, the path (clipped from the left, the
// file name whole), `new` or `deleted`, `+12` `-3`. A file row unfolds its diff (several can be
// open); files that changed while the run went, not by it, follow under a muted heading. Pure
// display over a RunView: the host owns put back, redo and the toasts. Every press inside stops its
// click, so it never folds the row or opens the log section (DaemonSection opens on any click it
// cannot trace to an item inside it).
import { createSignal, For, Show, type Component } from 'solid-js'
import type { RunFileView, RunView, UndoResult } from '../../../core/src/daemonRuns/types'
import DiffView from '../ui/DiffView'
import DisclosureChevron from '../ui/DisclosureChevron'
import PlainButton from '../ui/PlainButton'
import Text from '../ui/Text'
import TextButton from '../ui/TextButton'
import {
    changeWord,
    changedHeadline,
    leftLine,
    notRecordedLine,
    OTHERS_HEADING,
    partlyRecordedLine,
    PUT_BACK_DONE,
    splitPath,
} from './runChangesText'
import styles from './RunChanges.module.css'

export type RunChangesProps = {
    view: RunView
    /** Files the last put back or redo left alone, each with why. */
    left?: UndoResult['left']
    /** A put back or redo is running: its button is disabled. */
    busy?: boolean
    /** Omitted → no `[ put back ]` (a run still going). */
    onPutBack?: () => void
    /** Omitted → no `[ redo ]`. */
    onRedo?: () => void
    /** Opens a vault path; omitted → no `[ open ]` under a diff. */
    onOpen?: (path: string) => void
    class?: string
}

const RunChanges: Component<RunChangesProps> = props => {
    const [open, setOpen] = createSignal<ReadonlySet<string>>(new Set())
    const toggle = (key: string) =>
        setOpen(s => {
            const next = new Set(s)
            if (!next.delete(key)) next.add(key)
            return next
        })

    const stop = (e: Event) => e.stopPropagation()
    const undone = () => props.view.undoneAt !== undefined
    const leftWhy = () => new Map((props.view.left ?? props.left ?? []).map(l => [l.path, l]))

    const fileRow = (f: RunFileView, group: string) => {
        const key = `${group}:${f.path}`
        const isOpen = () => open().has(key)
        const parts = () => splitPath(f.path)
        const word = () => changeWord(f.change)
        const why = () => leftWhy().get(f.path)
        const putBack = () =>
            group === 'files' && undone() && !props.view.partial && why() === undefined
        return (
            <div class={styles.file} data-testid="run-file">
                <PlainButton
                    class={styles['file-line']}
                    data-put-back={putBack() ? '' : undefined}
                    aria-expanded={isOpen()}
                    title={f.path}
                    onClick={e => {
                        e.stopPropagation()
                        toggle(key)
                    }}
                >
                    <DisclosureChevron open={isOpen()} class={styles.chevron} />
                    <Text as="div" size="micro" inherit class={styles.path}>
                        <Text as="span" size="micro" inherit class={styles.dir}>
                            <bdi>{parts().dir}</bdi>
                        </Text>
                        <Text as="span" size="micro" inherit class={styles.name}>
                            {parts().name}
                        </Text>
                    </Text>
                    <Show when={word()}>
                        {w => (
                            <Text
                                as="span"
                                size="micro"
                                tone="muted"
                                class={styles.word}
                            >
                                {w()}
                            </Text>
                        )}
                    </Show>
                    <Show when={f.added > 0}>
                        <Text as="span" size="micro" inherit class={styles.added}>
                            +{f.added}
                        </Text>
                    </Show>
                    <Show when={f.removed > 0}>
                        <Text as="span" size="micro" inherit class={styles.removed}>
                            -{f.removed}
                        </Text>
                    </Show>
                </PlainButton>
                <Show when={why()}>
                    {l => (
                        <Text
                            as="span"
                            size="micro"
                            tone="warning"
                            class={styles.why}
                        >
                            {leftLine(l())}
                        </Text>
                    )}
                </Show>
                <Show when={isOpen()}>
                    <div class={styles.diff}>
                        <DiffView
                            hunks={f.hunks}
                            binary={f.binary}
                            truncated={f.truncated}
                        />
                        <Show when={props.onOpen && f.change !== 'deleted'}>
                            <TextButton
                                class={styles.open}
                                onClick={e => {
                                    e.stopPropagation()
                                    props.onOpen?.(f.path)
                                }}
                            >
                                open {parts().name}
                            </TextButton>
                        </Show>
                    </div>
                </Show>
            </div>
        )
    }

    return (
        <div
            class={`${styles.changes} ${props.class ?? ''}`}
            data-testid="run-changes"
            onClick={stop}
        >
            <Show
                when={notRecordedLine(props.view) === null}
                fallback={
                    <Text as="span" size="micro" tone="muted">
                        {notRecordedLine(props.view)}
                    </Text>
                }
            >
                <div class={styles.head}>
                    <Text
                        as="span"
                        size="micro"
                        tone={props.view.files.length === 0 ? 'muted' : 'default'}
                    >
                        {undone() && !props.view.partial
                            ? PUT_BACK_DONE
                            : changedHeadline(props.view.files.length)}
                    </Text>
                    <Show when={undone() && props.onRedo}>
                        {redo => (
                            <TextButton
                                disabled={props.busy}
                                onClick={e => {
                                    e.stopPropagation()
                                    redo()()
                                }}
                            >
                                redo
                            </TextButton>
                        )}
                    </Show>
                    <Show
                        when={
                            (!undone() || props.view.partial) &&
                            props.view.files.length > 0 &&
                            props.onPutBack
                        }
                    >
                        {putBack => (
                            <TextButton
                                disabled={props.busy}
                                onClick={e => {
                                    e.stopPropagation()
                                    putBack()()
                                }}
                            >
                                put back
                            </TextButton>
                        )}
                    </Show>
                </div>
                <For each={props.view.files}>{f => fileRow(f, 'files')}</For>
                <Show when={props.view.others.length > 0}>
                    <Text as="span" size="micro" tone="muted" class={styles.others}>
                        {OTHERS_HEADING}
                    </Text>
                    <For each={props.view.others}>{f => fileRow(f, 'others')}</For>
                </Show>
                <Show when={partlyRecordedLine(props.view)}>
                    {line => (
                        <Text as="span" size="micro" tone="muted" class={styles.others}>
                            {line()}
                        </Text>
                    )}
                </Show>
            </Show>
        </div>
    )
}

export default RunChanges
