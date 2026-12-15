// app/src/templates/TemplateDetail.tsx: one template in full, in the prose face where it is the user's
// kind of words (name, what it does, what to use it for) and mono where it is mechanism: its name with
// the button beside it,
// what it does, what to use it for, when it applies, and beside that an example in a typed box, the
// page it would be. The template's own text is folded away, when it has one.
import { createSignal, For, Show, type Component } from 'solid-js'
import CardFrame from '../bases/CardFrame'
import Disclosure from '../ui/Disclosure'
import Heading from '../ui/Heading'
import NoteProse from '../ui/NoteProse'
import Text from '../ui/Text'
import TextButton from '../ui/TextButton'
import type { TemplateItem } from './templateItems'
import styles from './TemplateDetail.module.css'

export type TemplateDetailProps = {
    item: TemplateItem
    /** The button's word, such as `add`. */
    actionLabel: string
    onAction: (item: TemplateItem) => void
    /** The template is in use: the button gives way to `added` and, with `onRemove`, `[remove]`. */
    added?: boolean
    onRemove?: (item: TemplateItem) => void
    /** An action is running: both buttons wait. */
    busy?: boolean
    /** What the template's own text is called, such as `instructions`. */
    sourceLabel?: string
    class?: string
}

const TemplateDetail: Component<TemplateDetailProps> = props => {
    const [source, setSource] = createSignal(false)
    const meta = () =>
        [props.added ? 'added' : '', props.item.meta ?? ''].filter(Boolean).join(' // ')
    return (
        <div
            class={[styles.detail, props.class].filter(Boolean).join(' ')}
            data-testid="template-detail"
            data-template={props.item.id}
        >
            <div class={styles.facts}>
                <div class={styles.head}>
                    <Heading level={1} register="prose">{props.item.name}</Heading>
                    <Show
                        when={props.added}
                        fallback={
                            <TextButton
                                primary
                                disabled={props.busy}
                                aria-busy={props.busy}
                                onClick={() => props.onAction(props.item)}
                            >
                                {props.actionLabel}
                            </TextButton>
                        }
                    >
                        <Show when={props.onRemove}>
                            <TextButton
                                danger="hover"
                                disabled={props.busy}
                                aria-busy={props.busy}
                                onClick={() => props.onRemove?.(props.item)}
                            >
                                remove
                            </TextButton>
                        </Show>
                    </Show>
                </div>
                <Text as="p" register="prose" size="lead" class={styles.does}>
                    {props.item.does}
                </Text>
                <div class={styles.uses} data-testid="template-uses">
                    <For each={props.item.uses}>
                        {use => (
                            <div class={styles.use}>
                                <Text as="span" size="ui" tone="faint" aria-hidden="true">
                                    -
                                </Text>
                                <Text as="span" register="prose" tone="muted">
                                    {use}
                                </Text>
                            </div>
                        )}
                    </For>
                </div>
                <Show when={meta()}>
                    <Text as="div" size="micro" tone="faint" data-testid="template-meta">
                        {meta()}
                    </Text>
                </Show>
                <Show when={props.item.source}>
                    <Disclosure
                        open={source()}
                        onToggle={() => setSource(v => !v)}
                        summary={props.sourceLabel ?? 'text'}
                    >
                        <Text as="div" size="ui" tone="muted" class={styles.source}>
                            {props.item.source}
                        </Text>
                    </Disclosure>
                </Show>
            </div>
            <Show when={props.item.example}>
                <CardFrame
                    typed
                    class={props.item.examplePage ? styles.page : undefined}
                    data-testid="template-example"
                >
                    <div class={styles.example}>
                        <NoteProse
                            text={props.item.example!}
                            foldKey={`template:${props.item.id}`}
                        />
                    </div>
                </CardFrame>
            </Show>
        </div>
    )
}

export default TemplateDetail
