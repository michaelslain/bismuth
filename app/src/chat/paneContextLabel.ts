// app/src/chat/paneContextLabel.ts
// Pure: the human label the chat preamble's `Active pane:` line carries for a sentinel content id
// (graph, daemon inbox, terminal, export screen). Null for files, empty panes and chats — those
// are either reported as `Active file:` or are nothing worth telling the model.
import {
    CHAT_PREFIX,
    CRONS_TAB,
    DAEMON_LOG_TAB,
    EXPORT_PREFIX,
    GRAPH_TAB,
    INBOX_TAB,
    SERVICES_TAB,
    TERMINAL_PREFIX,
} from '../tabIds'

const GRAPH_MODE_LABELS: Record<string, string> = {
    '2nd': '2nd brain',
    '3rd': '3rd brain',
    both: 'both brains',
}

/** Prefix of the export-screen pane label; core/src/chat.ts matches it. */
export const EXPORT_PANE_LABEL = 'export options for '

export function paneContextLabel(
    content: string,
    graphMode?: string,
    graphLocal?: boolean,
): string | null {
    if (content === GRAPH_TAB) {
        if (!graphMode) return 'knowledge graph'
        const brain = GRAPH_MODE_LABELS[graphMode] ?? graphMode
        return `knowledge graph (${brain}${graphLocal ? ', local' : ''})`
    }
    if (content === INBOX_TAB) return 'daemon inbox'
    if (content === CRONS_TAB) return 'daemon crons'
    if (content === SERVICES_TAB) return 'daemon services'
    if (content === DAEMON_LOG_TAB) return 'daemon log'
    if (content.startsWith(TERMINAL_PREFIX)) return 'terminal'
    if (content.startsWith(EXPORT_PREFIX))
        return `${EXPORT_PANE_LABEL}${content.slice(EXPORT_PREFIX.length)}`
    if (content.startsWith(CHAT_PREFIX)) return null
    return null
}
