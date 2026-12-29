// app/src/chat/ChatOutsidePlace.tsx — ChatOutsidePlace.module.css is the ONLY importer.
// Where writes outside the vault would land that get there the same way: each exact file in full ink, then in muted ink
// the link that takes them there, or the folder they are in when the command names the place itself. Part of a
// permission prompt, so it draws no surface.
import { For, type Component } from 'solid-js'
import type { OutsidePlace } from '../../../core/src/chat/frames'
import Text from '../ui/Text'
import styles from './ChatOutsidePlace.module.css'

export type ChatOutsidePlaceProps = {
    /** One or more, all through the same link or in the same folder (`outsideWays`). */
    places: OutsidePlace[]
    class?: string
}

const ChatOutsidePlace: Component<ChatOutsidePlaceProps> = props => {
    const way = () => props.places[0]
    return (
        <div class={`${styles['chat-outside-place']} ${props.class ?? ''}`}>
            <For each={props.places}>
                {place => (
                    <Text as="div" inherit weight="bold" class={styles['chat-outside-path']}>
                        {place.landing}
                    </Text>
                )}
            </For>
            <Text as="div" inherit tone="muted" class={styles['chat-outside-path']}>
                {way().link === undefined
                    ? `named in the command, in the folder ${way().folder}`
                    : way().folder
                      ? `${way().link} is a link in your vault to ${way().folder}`
                      : `${way().link} is a link in your vault that leads there`}
            </Text>
        </div>
    )
}

export default ChatOutsidePlace
