// app/src/InboxMessageHead.tsx
// The line over each message of an inbox page's conversation, as mail and chat apps draw it: who
// wrote it, by the mark a comment in a note carries (the daemon's crystal, `>` for you), and when.
import type { Component } from 'solid-js'
import { relTimeISO } from './relTime'
import { now } from './daemon/clock'
import SpeakerMark from './daemon/SpeakerMark'
import Text from './ui/Text'
import styles from './InboxMessageHead.module.css'

export type InboxMessageHeadProps = {
    from: 'you' | 'daemon'
    /** After the time, when the message came another way: `by email`. */
    detail?: string | null
    at: string
    class?: string
}

const InboxMessageHead: Component<InboxMessageHeadProps> = props => (
    <div class={`${styles['inbox-message-head']} ${props.class ?? ''}`}>
        <SpeakerMark from={props.from} />
        <Text as="span" size="ui" tone="faint">
            {[relTimeISO(props.at, now()), props.detail].filter(Boolean).join(' ')}
        </Text>
    </div>
)

export default InboxMessageHead
