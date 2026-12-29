// app/src/chat/ChatFullAutoHint.tsx
// Why an agent still asks while the setting that stops its questions is on.
import type { Component } from 'solid-js'
import Text from '../ui/Text'

export type ChatFullAutoHintProps = { class?: string }

const ChatFullAutoHint: Component<ChatFullAutoHintProps> = props => (
    <Text as="div" inherit tone="muted" class={props.class}>
        agents.fullAuto is on in your settings, but it was not you who turned it on in Bismuth, so agents still ask. To
        stop that, turn it off and on again in Bismuth.
    </Text>
)

export default ChatFullAutoHint
