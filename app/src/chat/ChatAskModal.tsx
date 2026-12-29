// app/src/chat/ChatAskModal.tsx — ChatAskModal.module.css is the ONLY importer.
// The question an agent waits on before it changes a background process, over whatever the person is looking at: what it
// wants, the process with the settings in its file, and the command. Closed without an answer, the question stays in the chat.
import { Show, type Component } from 'solid-js'
import type { ProcessAsk } from '../../../core/src/chat/frames'
import FormModal from '../ui/FormModal'
import ModalBody from '../ui/ModalBody'
import ModalFooter from '../ui/ModalFooter'
import ModalHeader from '../ui/ModalHeader'
import Text from '../ui/Text'
import TextButton from '../ui/TextButton'
import ChatFullAutoHint from './ChatFullAutoHint'
import ChatProcessChange from './ChatProcessChange'
import ChatToolInput from './ChatToolInput'
import styles from './ChatAskModal.module.css'

export type ChatAskModalProps = {
    change: ProcessAsk
    /** The whole command that a yes lets run. */
    command: string
    /** The name of the chat that asks. */
    chat: string
    /** The setting that stops these questions is on, but the person did not turn it on. */
    isUnconfirmed?: boolean
    onAnswer: (behavior: 'allow' | 'deny') => void
    onClose: () => void
    class?: string
}

const ChatAskModal: Component<ChatAskModalProps> = props => (
    <FormModal width={520} overPopovers class={props.class} label={`${props.change.what}?`} onClose={props.onClose}>
        <ModalHeader title={`${props.change.what}?`} subtitle={props.chat} onClose={props.onClose} />
        <ModalBody>
            <div
                class={styles['chat-ask']}
                // It opens while the person may be typing, so the focus goes to the text: a key meant for the note answers nothing.
                tabindex="-1"
                ref={el => queueMicrotask(() => el.focus())}
            >
                <ChatProcessChange change={props.change} />
                <div>
                    <Text as="div" inherit tone="muted">
                        the agent runs:
                    </Text>
                    <ChatToolInput bare maxHeight={160} tone="muted" text={props.command} />
                </div>
                <Show when={props.isUnconfirmed}>
                    <ChatFullAutoHint />
                </Show>
            </div>
        </ModalBody>
        <ModalFooter>
            <TextButton danger onClick={() => props.onAnswer('deny')}>
                deny
            </TextButton>
            <TextButton primary onClick={() => props.onAnswer('allow')}>
                allow
            </TextButton>
        </ModalFooter>
    </FormModal>
)

export default ChatAskModal
