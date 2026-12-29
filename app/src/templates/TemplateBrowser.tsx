// app/src/templates/TemplateBrowser.tsx: pick a template from a wall of small pages, each with its
// words and its button beside it, and a search over them. It knows nothing about what a template
// becomes: the caller gives the items, the button's word and what pressing it does.
import { createMemo, createSignal, For, Show, type Component } from 'solid-js'
import SearchBar from '../ui/SearchBar'
import TabScope from '../ui/TabScope'
import Text from '../ui/Text'
import TemplateEntry from './TemplateEntry'
import { matchTemplates, orderTemplates, type TemplateItem } from './templateItems'
import styles from './TemplateBrowser.module.css'

export type TemplateBrowserProps = {
    items: readonly TemplateItem[]
    /** The kinds of use, in the order the wall runs through them. */
    groups: readonly string[]
    /** The button's word, such as `add`. */
    actionLabel: string
    /** A rejection leaves the button usable; the caller reports it. */
    onAction: (item: TemplateItem) => void | Promise<void>
    added?: (id: string) => boolean
    onRemove?: (item: TemplateItem) => void | Promise<void>
    /** False for an added template that must not be removed here. Every one can be by default. */
    removable?: (id: string) => boolean
    class?: string
}

const TemplateBrowser: Component<TemplateBrowserProps> = props => {
    const [query, setQuery] = createSignal('')
    const [busy, setBusy] = createSignal<readonly string[]>([])
    const hits = createMemo(() => matchTemplates(orderTemplates(props.items, props.groups), query()))

    let last: Promise<void> = Promise.resolve()
    /** Presses run one after another, so two quick ones both happen; a template that is still waiting or
     *  running takes no second press. */
    const run = (id: string, act: () => void | Promise<void>) => {
        if (busy().includes(id)) return
        setBusy(ids => [...ids, id])
        last = last.then(async () => {
            try {
                await act()
            } catch {
                // The caller reports the failure; the button comes back below.
            } finally {
                setBusy(ids => ids.filter(x => x !== id))
            }
        })
    }
    const removable = (id: string) => !!props.onRemove && (props.removable?.(id) ?? true)

    return (
        <div
            class={[styles.browser, props.class].filter(Boolean).join(' ')}
            data-testid="template-browser"
        >
            <TabScope>
                <SearchBar
                    class={styles.search}
                    value={query()}
                    onInput={q => setQuery(q)}
                    placeholder="find a template"
                    aria-label="find a template"
                />
                <Show
                    when={hits().length > 0}
                    fallback={
                        <Text size="ui" tone="muted">
                            no template for that
                        </Text>
                    }
                >
                    <div class={styles.wall}>
                        <For each={hits()}>
                            {t => (
                                <TemplateEntry
                                    item={t}
                                    actionLabel={props.actionLabel}
                                    onAction={() => run(t.id, () => props.onAction(t))}
                                    added={props.added?.(t.id)}
                                    onRemove={
                                        removable(t.id)
                                            ? () => run(t.id, () => props.onRemove?.(t))
                                            : undefined
                                    }
                                    busy={busy().includes(t.id)}
                                />
                            )}
                        </For>
                    </div>
                </Show>
            </TabScope>
        </div>
    )
}

export default TemplateBrowser
