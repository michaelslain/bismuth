// app/src/templates/templatesTab.ts: which tab the templates page shows. Shared, so a button
// elsewhere can open the page on its own tab, and reopening the page comes back to the last one.
import { createSignal } from 'solid-js'
import { TEMPLATES_TAB } from '../tabIds'

export type TemplatesTabId = 'notes' | 'crons'

const [templatesTab, setTemplatesTab] = createSignal<TemplatesTabId>('notes')
export { templatesTab, setTemplatesTab }

/** Opens the templates page on `tab`, through the caller's own way of opening a path. */
export function openTemplates(tab: TemplatesTabId, open: (path: string) => void): void {
    setTemplatesTab(tab)
    open(TEMPLATES_TAB)
}
