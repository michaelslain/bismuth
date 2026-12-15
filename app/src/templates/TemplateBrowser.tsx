// app/src/templates/TemplateBrowser.tsx: pick a template. The names sit in an index across the top
// and the picked one is spelled out under them. It knows nothing about what a template becomes: the
// caller gives the items, the button's word and what pressing it does. A narrow pane has no room for
// both parts, so it shows the names, or the one you opened.
import { createMemo, createSignal, Show, type Component } from 'solid-js'
import TabScope from '../ui/TabScope'
import TextButton from '../ui/TextButton'
import TemplateDetail from './TemplateDetail'
import TemplateIndex from './TemplateIndex'
import { groupTemplates, matchTemplates, type TemplateItem } from './templateItems'
import styles from './TemplateBrowser.module.css'

export type TemplateBrowserProps = {
    items: readonly TemplateItem[]
    /** The headings, in order. */
    groups: readonly string[]
    /** The button's word, such as `add`. */
    actionLabel: string
    /** A rejection leaves the button usable; the caller reports it. */
    onAction: (item: TemplateItem) => void | Promise<void>
    added?: (id: string) => boolean
    onRemove?: (item: TemplateItem) => void | Promise<void>
    /** False for an added template that must not be removed here. Every one can be by default. */
    removable?: (id: string) => boolean
    /** What a template's own text is called, such as `instructions`. */
    sourceLabel?: string
    class?: string
}

const TemplateBrowser: Component<TemplateBrowserProps> = props => {
    const [query, setQuery] = createSignal('')
    const [id, setId] = createSignal<string>()
    const [opened, setOpened] = createSignal(false)
    const [busy, setBusy] = createSignal(false)
    const hits = createMemo(() =>
        groupTemplates(matchTemplates(props.items, query()), props.groups).flatMap(g => g.items),
    )
    // A search that drops the picked one shows its first hit, and clearing it brings the pick back.
    const picked = createMemo(() => hits().find(t => t.id === id()) ?? hits()[0])

    const run = async (act: (() => void | Promise<void>) | undefined) => {
        if (!act || busy()) return
        setBusy(true)
        try {
            await act()
        } catch {
            // The caller reports the failure; the button comes back below.
        } finally {
            setBusy(false)
        }
    }
    const removable = (t: TemplateItem) => !!props.onRemove && (props.removable?.(t.id) ?? true)

    return (
        <div
            class={[styles.browser, props.class].filter(Boolean).join(' ')}
            data-testid="template-browser"
        >
            <TabScope>
                <TemplateIndex
                    class={[styles.index, opened() ? styles.away : ''].filter(Boolean).join(' ')}
                    items={hits()}
                    groups={props.groups}
                    query={query()}
                    onQuery={setQuery}
                    picked={picked()?.id}
                    onPick={(next, open) => {
                        setId(next)
                        if (open) setOpened(true)
                    }}
                    added={props.added}
                />
                <div class={[styles.pane, opened() ? '' : styles.away].filter(Boolean).join(' ')}>
                    <TextButton quiet class={styles.back} onClick={() => setOpened(false)}>
                        all templates
                    </TextButton>
                    <Show when={picked()?.id} keyed>
                        <TemplateDetail
                            item={picked()!}
                            actionLabel={props.actionLabel}
                            onAction={t => void run(() => props.onAction(t))}
                            added={props.added?.(picked()!.id)}
                            onRemove={
                                removable(picked()!)
                                    ? t => void run(() => props.onRemove?.(t))
                                    : undefined
                            }
                            busy={busy()}
                            sourceLabel={props.sourceLabel}
                        />
                    </Show>
                </div>
            </TabScope>
        </div>
    )
}

export default TemplateBrowser
