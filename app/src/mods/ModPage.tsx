// app/src/mods/ModPage.tsx: a pane showing one mod page: the view bar, then the mod's HTML in a
// ModFrame. It reads the running mods through `ModViewSource`, never the runtime.
import { type Component, createEffect, createMemo, createSignal, For, on, onCleanup, Show } from 'solid-js'
import {
    parseModPageContentId,
    type ModPageContribution,
    type ModViewContent,
    type ModViewSource,
    type ModViewTarget,
} from '../../../core/src/mods/types'
import IconButton from '../ui/IconButton'
import Text from '../ui/Text'
import ViewBar, { Crumb } from '../ui/ViewBar'
import ModFrame from './ModFrame'
import { FALLBACK_PAGE_ICON, iconOr } from './contributions'
import { watchView } from './modView'
import styles from './ModPage.module.css'

export type ModPageProps = {
    /** null: no mod page with this id is on. */
    page: ModPageContribution | null
    contentId: string
    source: ModViewSource | null
    network: boolean
    onOpen: (path: string) => void
    class?: string
}


const ModPage: Component<ModPageProps> = props => {
    // undefined: still asking the mod. null: the mod cannot answer.
    const [content, setContent] = createSignal<ModViewContent | null | undefined>(undefined)
    const parsed = createMemo(() => parseModPageContentId(props.contentId))
    // Equal by id: a republish of the same page (new objects) must not reload the frame.
    const target = createMemo(
        (): ModViewTarget | null => {
            const page = props.page
            return page ? { modId: page.modId, kind: 'page', viewId: page.pageId } : null
        },
        undefined,
        { equals: (a, b) => a?.modId === b?.modId && a?.viewId === b?.viewId },
    )
    const title = () => props.page?.title ?? parsed()?.pageId ?? props.contentId
    const modName = () => props.page?.modName ?? parsed()?.modId ?? ''

    createEffect(
        on([() => props.source, target], ([source, t]) => {
            setContent(undefined)
            if (!source || !t) return
            onCleanup(watchView(source, t, setContent))
        }),
    )

    // Off when the page or source is missing, or the mod cannot answer (crashed, handler failed).
    const isOff = () => props.page === null || props.source === null || content() === null

    return (
        <div class={props.class ? `${styles['mod-page']} ${props.class}` : styles['mod-page']}>
            <ViewBar
                identity={<Crumb icon={iconOr(props.page?.icon, FALLBACK_PAGE_ICON)}>{title()}</Crumb>}
                locus={
                    <Text as="span" size="ui" tone="faint">
                        {modName()}
                    </Text>
                }
                actions={
                    <Show when={!isOff()}>
                        <For each={props.page?.actions ?? []}>
                            {a => (
                                <IconButton
                                    icon={iconOr(a.icon)}
                                    label={a.label}
                                    onClick={() => props.source?.run(a.id)}
                                />
                            )}
                        </For>
                    </Show>
                }
            />
            <div class={styles.body}>
                <Show when={isOff()}>
                    <Text as="div" size="ui" tone="muted" class={styles.off}>
                        {modName() || 'this mod'} is off{' '}
                        <Text as="span" size="ui" tone="faint">
                            //
                        </Text>{' '}
                        switch it on in the mods page
                    </Text>
                </Show>
                <Show when={content()}>
                    <ModFrame
                        content={content() ?? null}
                        network={props.network}
                        onAction={(action, data) => {
                            const t = target()
                            if (t) props.source?.action(t, action, data)
                        }}
                        onOpen={props.onOpen}
                    />
                </Show>
            </div>
        </div>
    )
}

export default ModPage
