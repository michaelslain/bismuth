// What a non-owner caller (a chat's sandboxed shell, through the agent app key) sees of the app's
// windows. The app shows the person every file, hidden or not; an agent's view of it drops what
// visibility.ts hides from that agent, the same way every other route does. PURE: the caller
// supplies `hidden`, which answers for a pane's content (a vault path or a `::` page id).
import type {
    UiReply,
    UiTabSummary,
    UiTabsSnapshot,
    UiWindowInfo,
} from './uiControl'

/** True when `content` names a file the caller may not see. */
export type HiddenContent = (content: string) => boolean

/** Pages that show one file, as `<prefix><vault path>` (app/src/tabIds.ts: EXPORT_PREFIX,
 *  ANNOTATE_PREFIX). */
const FILE_PAGE_PREFIXES = ['::export:', '::annotate:']

/** The vault file a pane's content shows: the path itself, the file of a page that shows one, or
 *  undefined for a page that shows none (graph, chat, terminal). */
export function fileOfContent(content: string): string | undefined {
    if (!content.startsWith('::')) return content
    const prefix = FILE_PAGE_PREFIXES.find(p => content.startsWith(p))
    return prefix ? content.slice(prefix.length) : undefined
}

/** The tab without its hidden panes, or undefined when none is left. A tab named after a hidden
 *  pane takes the name of its first visible one. */
function redactTab(tab: UiTabSummary, hidden: HiddenContent): UiTabSummary | undefined {
    const leaves = tab.leaves.filter(l => !hidden(l.content))
    if (leaves.length === 0) return undefined
    if (leaves.length === tab.leaves.length) return tab
    const named = leaves.some(l => l.label === tab.label)
    return { ...tab, label: named ? tab.label : leaves[0]!.label, leaves }
}

/** A `list-tabs` snapshot as the caller may see it. */
export function redactTabs(snapshot: UiTabsSnapshot, hidden: HiddenContent): UiTabsSnapshot {
    const tabs = snapshot.tabs.flatMap(t => redactTab(t, hidden) ?? [])
    const activeTabId = tabs.some(t => t.tabId === snapshot.activeTabId)
        ? snapshot.activeTabId
        : null
    return { tabs, activeTabId }
}

/** `GET /ui/windows` as the caller may see it: a window's label names its active tab, which may be
 *  hidden, so it is the bare window id. */
export function redactWindows(windows: UiWindowInfo[]): UiWindowInfo[] {
    return windows.map(w => ({ ...w, label: w.id }))
}

/** A `/ui/command` reply as the caller may see it. `list-tabs` drops hidden panes; a reply naming a
 *  hidden file (a scroll or zoom of its pane) answers as if no such pane were open. */
export function redactReply(action: string, reply: UiReply, hidden: HiddenContent): UiReply {
    if (!reply.ok || reply.result === undefined) return reply
    if (action === 'list-tabs')
        return { ...reply, result: redactTabs(reply.result as UiTabsSnapshot, hidden) }
    const r = reply.result as { content?: unknown; path?: unknown }
    const named = [r.content, r.path].filter((v): v is string => typeof v === 'string')
    if (named.some(hidden)) return { ok: false, error: 'no such pane is open' }
    return reply
}
