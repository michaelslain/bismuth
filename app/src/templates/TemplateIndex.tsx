// app/src/templates/TemplateIndex.tsx: the names of the templates under what they are for, with a
// search over them. Names only: the picked one says the rest in TemplateDetail. Arrow keys in the
// search move the pick through the list as drawn.
import { createMemo, For, Show, type Component } from 'solid-js'
import PlainButton from '../ui/PlainButton'
import SearchBar from '../ui/SearchBar'
import Text from '../ui/Text'
import { isConfirmKey } from '../ui/widgetKeys'
import { groupTemplates, stepTemplate, type TemplateItem } from './templateItems'
import styles from './TemplateIndex.module.css'

export type TemplateIndexProps = {
    /** The templates the search left. */
    items: readonly TemplateItem[]
    /** The headings, in order. */
    groups: readonly string[]
    query: string
    onQuery: (q: string) => void
    picked: string | undefined
    /** A press or an arrow picks; `open` is true for a press or Enter, which a narrow pane takes as
     *  "show me this one". */
    onPick: (id: string, open: boolean) => void
    added?: (id: string) => boolean
    class?: string
}

const TemplateIndex: Component<TemplateIndexProps> = props => {
    const grouped = createMemo(() => groupTemplates(props.items, props.groups))
    const onKeyDown = (e: KeyboardEvent) => {
        if (isConfirmKey(e)) {
            if (props.picked) props.onPick(props.picked, true)
            return
        }
        const by = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
        if (!by) return
        e.preventDefault()
        const next = stepTemplate(
            grouped().flatMap(g => g.items),
            props.picked,
            by,
        )
        if (next) props.onPick(next, false)
    }
    return (
        <div class={[styles.index, props.class].filter(Boolean).join(' ')} data-testid="template-index">
            <SearchBar
                class={styles.search}
                value={props.query}
                onInput={q => props.onQuery(q)}
                onKeyDown={onKeyDown}
                placeholder="find a template"
                aria-label="find a template"
            />
            <Show
                when={grouped().length > 0}
                fallback={
                    <Text size="ui" tone="muted" class={styles.none}>
                        no template for that
                    </Text>
                }
            >
                <div class={styles.groups}>
                    <For each={grouped()}>
                        {g => (
                            <div class={styles.group}>
                                <Text as="div" size="ui" tone="faint" class={styles.heading}>
                                    {g.group}
                                </Text>
                                <For each={g.items}>
                                    {t => (
                                        <PlainButton
                                            class={styles.entry}
                                            data-template={t.id}
                                            aria-pressed={props.picked === t.id}
                                            onClick={() => props.onPick(t.id, true)}
                                        >
                                            <Text
                                                as="span"
                                                size="ui"
                                                tone={props.picked === t.id ? 'accent' : 'muted'}
                                                weight={props.picked === t.id ? 'bold' : undefined}
                                                class={styles.name}
                                                truncate
                                            >
                                                {t.name}
                                            </Text>
                                            <Show when={props.added?.(t.id)}>
                                                <Text as="span" size="micro" tone="muted">
                                                    added
                                                </Text>
                                            </Show>
                                        </PlainButton>
                                    )}
                                </For>
                            </div>
                        )}
                    </For>
                </div>
            </Show>
        </div>
    )
}

export default TemplateIndex
