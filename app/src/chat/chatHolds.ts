import type { ChatSession } from './chatSession'

/** Whether closing this chat's tab would end or lose something: it is replying or has agents or
 *  background shells out, it holds something unsent (a message still queued included), or it could not come back. A private chat is erased when it ends, and one
 *  whose conversation is not remembered (`recalled`) would reopen empty. */
export function chatHolds(
    s: Pick<
        ChatSession,
        'streaming' | 'subagents' | 'backgroundWork' | 'draft' | 'attachments' | 'isPrivate' | 'transcript'
    >,
    recalled: boolean,
): boolean {
    return (
        s.streaming() ||
        s.subagents().length > 0 ||
        s.backgroundWork() > 0 ||
        s.transcript.some(i => i.role === 'user' && !!i.queued) ||
        s.draft().trim() !== '' ||
        s.attachments().length > 0 ||
        s.isPrivate() ||
        (s.transcript.length > 0 && !recalled)
    )
}
