// app/src/chat/ChatProcessChange.tsx — ChatProcessChange.module.css is the ONLY importer.
// The background process that an agent's command would change: its name, then the settings in its file, with the command
// it runs, in full ink, since a yes is a yes to that. Part of a permission prompt, so it draws no surface.
import type { Component } from 'solid-js'
import type { ProcessAsk } from '../../../core/src/chat/frames'
import Text from '../ui/Text'
import ChatToolInput from './ChatToolInput'
import styles from './ChatProcessChange.module.css'

export type ChatProcessChangeProps = {
    change: ProcessAsk
    class?: string
}

const ChatProcessChange: Component<ChatProcessChangeProps> = props => (
    <div class={`${styles['chat-process-change']} ${props.class ?? ''}`}>
        <Text as="div" inherit weight="bold" class={styles['chat-process-name']}>
            {props.change.name}
        </Text>
        <ChatToolInput bare maxHeight={160} text={props.change.definition} />
    </div>
)

export default ChatProcessChange
