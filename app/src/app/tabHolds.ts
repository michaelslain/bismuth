// Whether a pane holds work that closing its tab would end or lose, read from where that work lives
// while the pane is in the background: only the tab on screen is mounted.
import { chatHolds } from '../chat/chatHolds'
import { chatSession } from '../chat/chatSessions'
import { recallChatSession } from '../chat/chatSessionStore'
import { hasPendingEdit } from '../editor/pendingEdit'
import { feedbackInterviewChatId } from '../feedback/feedbackInterviewState'
import { anyReplyDraft, replyDraft } from '../inboxReplyDrafts'
import { mergeMatch } from '../running/mergeMatches'
import { ANNOTATE_PREFIX, CHAT_PREFIX, FEEDBACK_TAB, INBOX_TAB, TERMINAL_PREFIX } from '../tabIds'

function chatTabHolds(chatId: string): boolean {
    const s = chatSession(chatId)
    return !!s && chatHolds(s, recallChatSession(chatId) !== null)
}

export function tabHolds(content: string): boolean {
    if (content.startsWith(TERMINAL_PREFIX)) return true
    if (content.startsWith(CHAT_PREFIX)) return chatTabHolds(content.slice(CHAT_PREFIX.length))
    if (content === FEEDBACK_TAB) return feedbackInterviewChatId() !== null
    if (content === INBOX_TAB) return anyReplyDraft()
    const path = content.startsWith(ANNOTATE_PREFIX) ? content.slice(ANNOTATE_PREFIX.length) : content
    return (
        !!mergeMatch(path) ||
        replyDraft(path).trim() !== '' ||
        hasPendingEdit(typeof localStorage === 'undefined' ? undefined : localStorage, path)
    )
}
