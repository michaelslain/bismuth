// app/src/templates/TemplateEntry.tsx: one template on the wall: its page as a small sheet and, beside
// it, its name, what it does, when it runs and the button. An added one says so beside its name.
import { createEffect, createMemo, on, Show, type Component } from 'solid-js'
import Text from '../ui/Text'
import TextButton from '../ui/TextButton'
import type { TemplateItem } from './templateItems'
import TemplateSheet from './TemplateSheet'
import styles from './TemplateEntry.module.css'

export type TemplateEntryProps = {
    item: TemplateItem
    /** The button's word, such as `add`. */
    actionLabel: string
    onAction: (item: TemplateItem) => void
    /** The template is in use: its button gives way to `remove`, or to none without `onRemove`. */
    added?: boolean
    onRemove?: (item: TemplateItem) => void
    /** An action on it is running: a press does nothing. */
    busy?: boolean
    class?: string
}

/** A press this soon after the last one, or after the word changed, is the same press again: it would
 *  undo the first. */
const AGAIN_MS = 600

const TemplateEntry: Component<TemplateEntryProps> = props => {
    let repeating = false
    let settled = -AGAIN_MS
    // A memo, so only a change counts: the daemon's list is read again every few seconds.
    const added = createMemo(() => !!props.added)
    createEffect(on(added, () => void (settled = performance.now()), { defer: true }))
    const press = (e: MouseEvent) => {
        // A click with no `detail` came from the keyboard: a held key sends one per repeat.
        const held = repeating && e.detail === 0
        if (props.busy || held || performance.now() - settled < AGAIN_MS) return
        settled = performance.now()
        if (props.added) props.onRemove?.(props.item)
        else props.onAction(props.item)
    }
    const word = () => (props.added ? 'remove' : props.actionLabel)
    return (
        <div
            class={[styles.entry, props.class].filter(Boolean).join(' ')}
            role="group"
            aria-label={props.item.name}
            data-testid="template-entry"
            data-template={props.item.id}
        >
            <TemplateSheet text={props.item.example} foldKey={`template:${props.item.id}`} />
            <div class={styles.words}>
                <div class={styles.head}>
                    <Text as="span" register="prose" size="lead" weight="bold">
                        {props.item.name}
                    </Text>
                    <Show when={props.added}>
                        <Text as="span" size="micro" tone="muted" data-testid="template-added">
                            added
                        </Text>
                    </Show>
                </div>
                <Text as="div" register="prose" tone="muted">
                    {props.item.does}
                </Text>
                <Show when={props.item.meta}>
                    <Text as="div" size="micro" tone="faint">
                        {props.item.meta}
                    </Text>
                </Show>
                <Show when={!props.added || props.onRemove}>
                    {/* One button for both words and never `disabled`, so a press from the keyboard keeps
                        the focus here; a held key counts once. */}
                    <TextButton
                        class={styles.action}
                        danger={props.added ? 'hover' : undefined}
                        aria-busy={props.busy}
                        aria-label={`${word()}: ${props.item.name}`}
                        onKeyDown={e => void (repeating = e.repeat)}
                        // before the one click a held Space sends, which counts
                        onKeyUp={() => void (repeating = false)}
                        onBlur={() => void (repeating = false)}
                        onClick={press}
                    >
                        {word()}
                    </TextButton>
                </Show>
            </div>
        </div>
    )
}

export default TemplateEntry
