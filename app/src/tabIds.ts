// app/src/tabIds.ts
// Sentinel content ids that aren't real note paths. No real path begins with "::".
import { previewKind } from './preview/previewKind'
import { MODS_TAB, MOD_PAGE_PREFIX } from '../../core/src/mods/types'

export { MODS_TAB, MOD_PAGE_PREFIX }

// NOTE: there is no ::search sentinel anymore — search is the Cmd+O switcher takeover (#8:
// "the search tab and the cmd+o should be the same thing"). Persisted "::search" tabs from
// older builds are migrated to ::graph on restore (see LEGACY_CONTENT_IDS in panes.ts).
export const EMPTY_PANE = '::empty'
// The Knowledge Graph as a first-class tab (the "Open graph view" / "New tab" commands open this).
export const GRAPH_TAB = '::graph'
// Embedded terminal session: TERMINAL_PREFIX + "<uuid>".
export const TERMINAL_PREFIX = '::term:'
// Export options screen for a file: EXPORT_PREFIX + "<file path>".
export const EXPORT_PREFIX = '::export:'
// Chat session with Claude Code: CHAT_PREFIX + "<chat id>".
export const CHAT_PREFIX = '::chat:'
// What the daemon does, one page per list, each one tab like GRAPH_TAB: the pages it wrote for you, its scheduled
// jobs, its background processes, and its activity log.
export const INBOX_TAB = '::inbox'
export const CRONS_TAB = '::crons'
export const SERVICES_TAB = '::services'
export const DAEMON_LOG_TAB = '::daemon-log'
// The feedback page — feedback for Bismuth's developer, written or drawn out by an interview
// (app/src/feedback/). One tab; its interview chat is retained by App while open.
export const FEEDBACK_TAB = '::feedback'
// The templates page: ready-made things to add, one tab per kind (app/src/templates/). One tab.
export const TEMPLATES_TAB = '::templates'
// RETIRED: the old ANNOTATE surface's content id, ANNOTATE_PREFIX + "<file path>". Nothing creates
// one any more (images/PDFs are drawn on in place in their preview), but a tab persisted before
// that change can still carry it, so PaneContent routes it to the file's preview and the label
// and icon below read as that file's.
export const ANNOTATE_PREFIX = '::annotate:'

// The app's "settings page" is the single hidden `.settings` file (YAML) opened as an ordinary
// file tab (there is no ::settings sentinel). We treat it as a first-class app: shown as "settings"
// with a gear icon rather than a raw filename.
export const SETTINGS_FILE = '.settings'
export function isSettingsFile(content: string): boolean {
    return content === SETTINGS_FILE || content.endsWith('/' + SETTINGS_FILE)
}

export function isSentinel(content: string): boolean {
    return content.startsWith('::')
}

// Panes that already ARE a chat with the daemon: Cmd+K quick ask
// does nothing over them, since a popover chat on top of a chat is redundant.
export function isChatSurface(content: string | null): boolean {
    return content !== null && content.startsWith(CHAT_PREFIX)
}

// Chat tabs are labeled by an injected provider (tabIds stays framework-free): App wires it to
// the per-session conversation title (chatTitles) with the daemon's identity name as fallback,
// so precedence is title > daemon persona > "Chat". Because the provider reads signals, any
// JSX/memo calling contentLabel stays reactive to both. Receives the full content id
// ("::chat:<id>") so it can key the title lookup.
let chatLabelProvider: ((content: string) => string | null) | null = null
export function setChatLabelProvider(
    fn: (content: string) => string | null,
): void {
    chatLabelProvider = fn
}

// Chat tabs also get an injected ICON provider (same seam/reasoning as the label provider above):
// App wires it to the tab's resolved daemon-vs-user origin (app/src/chatOrigin.ts), so the tab bar +
// pane header show a distinct glyph for a chat bound to a DAEMON session (a cron chat opened from
// History's daemon scope) vs one the user started. Falls back to the plain chat icon when unset/null
// (a brand-new tab, or before App has wired it).
let chatIconProvider: ((content: string) => string | null) | null = null
export function setChatIconProvider(
    fn: (content: string) => string | null,
): void {
    chatIconProvider = fn
}

// Mod page tabs get an injected label + icon provider (same seam as the chat ones): App wires it to
// the running mods' pages. Undefined falls back to the page id / the Wrench icon.
let modPageLabelProvider: ((content: string) => string | undefined) | null = null
export function setModPageLabelProvider(fn: (content: string) => string | undefined): void {
    modPageLabelProvider = fn
}
let modPageIconProvider: ((content: string) => string | undefined) | null = null
export function setModPageIconProvider(fn: (content: string) => string | undefined): void {
    modPageIconProvider = fn
}

// The graph tab reads "New tab" only while the graph is what a new tab opens. App injects the
// `homePage` setting's content (same seam as the chat label); unset, the graph is the home.
let homeProvider: (() => string) | null = null
export function setHomeProvider(fn: (() => string) | null): void {
    homeProvider = fn
}

// Bare note name from a vault path ("a/b/c.md" -> "c"). Config buffers (.yaml/.yml) and
// app docs (.draw/.sheet) drop their extension too, so a tab reads as a name, not a file.
function noteName(path: string): string {
    return path
        .split('/')
        .pop()!
        .replace(/\.(base\.jsonl|md|draw|sheet|ya?ml)$/, '')
}

// Human label for a pane/tab content id — used by both the tab bar and pane headers.
// `terminalIndex` lets the caller pass the 1-based position among open terminal tabs
// (terminals don't have intrinsic names), so the label can be "Terminal N".
export function contentLabel(content: string, terminalIndex?: number): string {
    // The graph as the home reads as the new tab it is (icon stays Share2).
    if (content === GRAPH_TAB) return (homeProvider?.() ?? GRAPH_TAB) === GRAPH_TAB ? 'New tab' : 'Graph'
    if (content === INBOX_TAB) return 'inbox'
    if (content === CRONS_TAB) return 'crons'
    if (content === SERVICES_TAB) return 'services'
    if (content === DAEMON_LOG_TAB) return 'daemon log'
    if (content === FEEDBACK_TAB) return 'Feedback'
    if (content === MODS_TAB) return 'mods'
    if (content === TEMPLATES_TAB) return 'templates'
    if (content.startsWith(MOD_PAGE_PREFIX))
        return modPageLabelProvider?.(content) ?? content.slice(MOD_PAGE_PREFIX.length).split(':').pop() ?? content
    if (content === EMPTY_PANE) return '' // blank header — an empty pane reads as truly empty
    if (content.startsWith(EXPORT_PREFIX))
        return `Export: ${noteName(content.slice(EXPORT_PREFIX.length))}`
    if (content.startsWith(CHAT_PREFIX))
        return chatLabelProvider?.(content) ?? 'Chat'
    if (content.startsWith(TERMINAL_PREFIX))
        return `Terminal ${terminalIndex ?? '?'}`
    // A restored (retired) annotate tab: label as the bare filename, like the preview it opens.
    if (content.startsWith(ANNOTATE_PREFIX))
        return content.slice(ANNOTATE_PREFIX.length).split('/').pop() ?? content
    if (isSettingsFile(content)) return 'settings'
    return noteName(content)
}

// icon NAME for a pane/tab content id, or undefined for plain notes / empty panes.
// Rendered before the label by the tab bar and pane headers.
export function contentIcon(content: string): string | undefined {
    if (content === GRAPH_TAB) return 'Share2'
    if (content === INBOX_TAB) return 'Inbox'
    if (content === CRONS_TAB) return 'Repeat'
    if (content === SERVICES_TAB) return 'Server'
    if (content === DAEMON_LOG_TAB) return 'List'
    if (content === FEEDBACK_TAB) return 'Megaphone'
    if (content === MODS_TAB) return 'Wrench'
    if (content === TEMPLATES_TAB) return 'Layers'
    if (content.startsWith(MOD_PAGE_PREFIX))
        return modPageIconProvider?.(content) ?? 'Wrench'
    if (content.startsWith(EXPORT_PREFIX)) return 'Download'
    if (content.startsWith(CHAT_PREFIX))
        return chatIconProvider?.(content) ?? 'MessageSquare'
    if (content.startsWith(TERMINAL_PREFIX)) return 'SquareTerminal'
    // A restored (retired) annotate tab opens the file's preview, so it wears that icon.
    if (content.startsWith(ANNOTATE_PREFIX))
        return contentIcon(content.slice(ANNOTATE_PREFIX.length))
    if (isSettingsFile(content)) return 'Settings'
    if (content.endsWith('.sheet')) return 'Table'
    if (content.endsWith('.draw')) return 'PenTool'
    // Preview tabs (images/PDFs/code/binary) get a kind-specific glyph.
    switch (previewKind(content)) {
        case 'image':
            return 'Image'
        case 'pdf':
            return 'FileText'
        case 'epub':
            return 'BookOpen'
        case 'code':
            return 'Code'
        case 'external':
            return 'File'
    }
    return undefined
}

// True for a fresh, never-renamed note ("Untitled.md" / "Untitled-<uuid>.md"). Used to
// suppress a tab icon for these — a brand-new note reads as a blank slate until it's
// actually named.
export function isUnnamedNote(content: string): boolean {
    const base = (content.split('/').pop() ?? content).replace(
        /\.(md|ya?ml|draw|sheet)$/,
        '',
    )
    return base === 'Untitled' || base.startsWith('Untitled-')
}
