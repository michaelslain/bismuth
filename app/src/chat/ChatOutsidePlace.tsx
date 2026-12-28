// app/src/chat/ChatOutsidePlace.tsx — ChatOutsidePlace.module.css is the ONLY importer.
// Where a write that a link leads out of the vault would land: the exact file in full ink, then in muted ink the
// link that takes it there. Part of a permission prompt, so it draws no surface.
import type { Component } from 'solid-js'
import type { OutsidePlace } from '../../../core/src/chat/frames'
import Text from '../ui/Text'
import styles from './ChatOutsidePlace.module.css'

export type ChatOutsidePlaceProps = {
    place: OutsidePlace
    class?: string
}

const ChatOutsidePlace: Component<ChatOutsidePlaceProps> = props => (
    <div class={`${styles['chat-outside-place']} ${props.class ?? ''}`}>
        <Text as="div" inherit weight="bold" class={styles['chat-outside-path']}>
            {props.place.landing}
        </Text>
        <Text as="div" inherit tone="muted" class={styles['chat-outside-path']}>
            {props.place.link}
            {props.place.folder
                ? ` is a link in your vault to ${props.place.folder}`
                : ' is a link in your vault that leads there'}
        </Text>
    </div>
)

export default ChatOutsidePlace
