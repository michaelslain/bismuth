// app/src/chat/ChatOutsidePlace.tsx — ChatOutsidePlace.module.css is the ONLY importer.
// Where a write outside the vault would land: the exact file in full ink, then in muted ink the link that takes it
// there, or the folder it is in when the command names the place itself. Part of a permission prompt, so it draws no surface.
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
            {props.place.link === undefined
                ? `named in the command, in the folder ${props.place.folder}`
                : props.place.folder
                  ? `${props.place.link} is a link in your vault to ${props.place.folder}`
                  : `${props.place.link} is a link in your vault that leads there`}
        </Text>
    </div>
)

export default ChatOutsidePlace
