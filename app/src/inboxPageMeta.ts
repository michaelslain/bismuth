// app/src/inboxPageMeta.ts
// Pure text for an inbox page's chrome: the ViewBar readout, the draft's sender, and the transcript
// status phrases.
import type { DaemonPage } from '../../core/src/daemonPages'
import { STATUS_WORD } from './daemon/daemonInboxLogic'
import { relTimeISO } from './relTime'
import { now } from './daemon/clock'

/** The ViewBar readout: the page's status word. Sender and time are in the message header. */
export function inboxPageReadouts(page: Pick<DaemonPage, 'status'>): string[] {
    return [STATUS_WORD[page.status]]
}

/** The action bar's left-hand phrase for a page's status. */
export function actionBarPhrase(
    page: Pick<DaemonPage, 'status' | 'daemonNote' | 'pressedAt' | 'replying'>,
): string {
    switch (page.status) {
        case 'pending':
            return 'waiting on you'
        case 'working':
            return page.replying ? 'reading your reply…' : 'working…'
        case 'failed':
            return `failed // ${page.daemonNote || 'the daemon could not finish'}`
        case 'done':
            return page.daemonNote ? `done // ${page.daemonNote}` : 'done'
        case 'dismissed':
            return page.pressedAt
                ? `dismissed // ${relTimeISO(page.pressedAt, now())}`
                : 'dismissed'
    }
}

/** Can the page be answered in words right now? The same states a button press accepts. */
export function canReply(page: Pick<DaemonPage, 'status'>): boolean {
    return page.status === 'pending' || page.status === 'failed'
}

/** The reply field's placeholder: what typing does in this state. */
export function replyPlaceholder(page: Pick<DaemonPage, 'status'>): string {
    return page.status === 'failed'
        ? 'reply to try again'
        : 'reply'
}

/** The line above the chips: why the page failed. (The daemon's questions are in the thread.) */
export function actionBarNote(
    page: Pick<DaemonPage, 'status' | 'daemonNote'>,
): string | null {
    if (page.status === 'failed') return actionBarPhrase({ ...page, pressedAt: undefined })
    return null
}

/** What sent the page: its source without the `cron:` prefix. */
export function pageSender(page: Pick<DaemonPage, 'source'>): string | null {
    return page.source ? page.source.replace(/^cron:/, '') : null
}
