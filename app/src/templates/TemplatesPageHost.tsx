// app/src/templates/TemplatesPageHost.tsx: the templates page's container (PaneContent routes
// `::templates` here). It holds the list of tabs; each tab's component does its own loading and saving.
import type { Component } from 'solid-js'
import CronTemplates from '../daemon/CronTemplates'
import TemplatesPage, { type TemplatesPageTab } from './TemplatesPage'
import { setTemplatesTab, templatesTab, type TemplatesTabId } from './templatesTab'

const TABS: readonly (TemplatesPageTab & { id: TemplatesTabId })[] = [
    { id: 'crons', label: 'crons', component: CronTemplates },
]

export type TemplatesPageHostProps = { class?: string }

const TemplatesPageHost: Component<TemplatesPageHostProps> = props => (
    <TemplatesPage
        tabs={TABS}
        tab={templatesTab()}
        onTab={id => setTemplatesTab(id as TemplatesTabId)}
        class={props.class}
    />
)

export default TemplatesPageHost
