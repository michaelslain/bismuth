import type { Component, JSX } from 'solid-js'
import { TabScopeContext } from './tabScopeContext'
import { isPlainTab, nextStop, tabStopsIn } from './focusStops'
import styles from './TabScope.module.css'

export type TabScopeProps = {
    children: JSX.Element
    class?: string
}

/**
 * A form's Tab boundary: Tab / Shift+Tab move through the fields and buttons inside it in DOM
 * order and wrap at the ends, so focus never leaves by Tab. Focusable primitives inside render
 * `tabindex=0` (see tabScopeContext.ts); outside any scope they render -1.
 * Layout-neutral (`display: contents`).
 */
const TabScope: Component<TabScopeProps> = props => {
    const onKeyDown: JSX.EventHandler<HTMLDivElement, KeyboardEvent> = e => {
        if (!isPlainTab(e)) return
        const root = e.currentTarget
        const active = (root.getRootNode() as Document | ShadowRoot).activeElement
        const target = nextStop(
            tabStopsIn(root),
            active instanceof HTMLElement ? active : null,
            e.shiftKey,
        )
        // An empty scope still holds focus: Tab never leaves it.
        e.preventDefault()
        target?.focus()
    }
    return (
        <TabScopeContext.Provider value={true}>
            <div
                data-tab-scope=""
                class={`${styles['tab-scope']} ${props.class ?? ''}`}
                onKeyDown={onKeyDown}
            >
                {props.children}
            </div>
        </TabScopeContext.Provider>
    )
}

export default TabScope
