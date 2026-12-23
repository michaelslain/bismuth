// app/src/InboxMessageHeader.tsx
// The top of an inbox page, as a mail client heads a message: the subject, and when it came at the
// trailing edge. The page already sits under `daemon / inbox`, so the sender is not named again; the
// scheduled job it came from is the time's hover name. In the note column, so the subject starts
// where the words under it start.
import type { Component } from 'solid-js'
import type { DaemonPage } from '../../core/src/daemonPages'
import { pageSender } from './inboxPageMeta'
import { relTimeISO } from './relTime'
import { now } from './daemon/clock'
import Heading from './ui/Heading'
import Text from './ui/Text'
import styles from './InboxMessageHeader.module.css'

export type InboxMessageHeaderProps = {
    page: Pick<DaemonPage, 'title' | 'source' | 'createdAt' | 'deliverAt'>
    class?: string
}

const InboxMessageHeader: Component<InboxMessageHeaderProps> = props => {
    const sender = () => pageSender(props.page)
    return (
        <div
            class={`${styles['inbox-message-header']} ${props.class ?? ''}`}
            data-testid="inbox-message-header"
        >
            <div class={styles.column}>
                <Heading level={1} register="chrome" class={styles.subject}>
                    {props.page.title}
                </Heading>
                <Text
                    as="span"
                    size="ui"
                    tone="faint"
                    class={styles.when}
                    data-tooltip={sender() ? `from ${sender()}` : undefined}
                >
                    {relTimeISO(props.page.deliverAt ?? props.page.createdAt, now())}
                </Text>
            </div>
        </div>
    )
}

export default InboxMessageHeader
