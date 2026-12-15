// app/src/templates/TemplatesPage.tsx: the templates page (`::templates`): a ViewBar naming it, a
// column of tabs, one per kind of template, and the open tab's browser filling the rest. Each tab
// brings its own content; the tabs show once there are two.
import { Show, type Component } from 'solid-js'
import { Dynamic } from 'solid-js/web'
import ViewBar, { Crumb } from '../ui/ViewBar'
import TemplateKinds from './TemplateKinds'
import styles from './TemplatesPage.module.css'

export type TemplatesPageTab = {
    id: string
    label: string
    /** Given the page's `onOpen`, for a tab whose action makes a file to show. */
    component: Component<{ onOpen?: (path: string) => void; class?: string }>
}

export type TemplatesPageProps = {
    tabs: readonly TemplatesPageTab[]
    tab: string
    onTab: (id: string) => void
    /** Opens a vault path, such as a note a tab just made. */
    onOpen?: (path: string) => void
    class?: string
}

const TemplatesPage: Component<TemplatesPageProps> = props => {
    const current = () => props.tabs.find(t => t.id === props.tab) ?? props.tabs[0]
    return (
        <div
            class={[styles.page, props.class].filter(Boolean).join(' ')}
            data-testid="templates-page"
        >
            <ViewBar identity={<Crumb icon="Layers">templates</Crumb>} />
            <div class={styles.body}>
                <Show when={props.tabs.length > 1}>
                    <TemplateKinds kinds={props.tabs} value={current()?.id ?? ''} onChange={props.onTab} />
                </Show>
                <div class={styles.content}>
                    <Dynamic component={current()?.component} onOpen={props.onOpen} />
                </div>
            </div>
        </div>
    )
}

export default TemplatesPage
