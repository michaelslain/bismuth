// app/src/mods/ModWidgets.tsx: the sidebar widgets mods add. Each is a faint title row and a frame
// exactly `rows × --row-h` tall. A widget whose mod cannot answer draws nothing.
import { type Component, createEffect, createMemo, For, on, onCleanup, Show } from 'solid-js'
import { createStore } from 'solid-js/store'
import type {
    ModViewContent,
    ModViewSource,
    ModWidgetContribution,
} from '../../../core/src/mods/types'
import Text from '../ui/Text'
import ModFrame from './ModFrame'
import { watchView } from './modView'
import styles from './ModWidgets.module.css'

export type ModWidgetsProps = {
    widgets: readonly ModWidgetContribution[]
    source: ModViewSource | null
    networkFor: (modId: string) => boolean
    onOpen: (path: string) => void
    class?: string
}

const keyOf = (w: ModWidgetContribution): string => `${w.modId}:${w.widgetId}`

const ModWidgets: Component<ModWidgetsProps> = props => {
    const [contents, setContents] = createStore<Record<string, ModViewContent | null>>({})

    // Keyed on strings: a republish of the same widgets (new objects) must not reload any frame.
    const keys = createMemo(() => props.widgets.map(keyOf), undefined, {
        equals: (a, b) => a.join('\n') === b.join('\n'),
    })
    const widgetOf = (k: string) => props.widgets.find(x => keyOf(x) === k)

    createEffect(
        on(
            [() => props.source, keys],
            ([source]) => {
                if (!source) return
                for (const w of props.widgets) {
                    const key = keyOf(w)
                    setContents(key, null)
                    onCleanup(
                        watchView(source, { modId: w.modId, kind: 'widget', viewId: w.widgetId }, c =>
                            setContents(key, c),
                        ),
                    )
                }
            },
        ),
    )

    return (
        <div class={props.class ? `${styles['mod-widgets']} ${props.class}` : styles['mod-widgets']}>
            <For each={keys()}>
                {k => {
                    const w = () => widgetOf(k)!
                    return (
                        <Show when={contents[k]}>
                            {content => (
                                <section class={styles.widget} data-mod-widget={k}>
                                    <Text as="div" size="ui" tone="faint" class={styles.title}>
                                        {w().title}
                                    </Text>
                                    <div
                                        class={styles.frame}
                                        style={{ height: `calc(var(--row-h) * ${w().rows})` }}
                                    >
                                        <ModFrame
                                            content={content()}
                                            network={props.networkFor(w().modId)}
                                            onAction={(action, data) =>
                                                props.source?.action(
                                                    { modId: w().modId, kind: 'widget', viewId: w().widgetId },
                                                    action,
                                                    data,
                                                )
                                            }
                                            onOpen={props.onOpen}
                                        />
                                    </div>
                                </section>
                            )}
                        </Show>
                    )
                }}
            </For>
        </div>
    )
}

export default ModWidgets
