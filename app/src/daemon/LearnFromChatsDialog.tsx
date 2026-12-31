import type { Component } from 'solid-js'
import Modal from '../ui/Modal'
import ModalHeader from '../ui/ModalHeader'
import ModalBody from '../ui/ModalBody'
import ModalFooter from '../ui/ModalFooter'
import Text from '../ui/Text'
import TextButton from '../ui/TextButton'
import styles from './LearnFromChatsDialog.module.css'

export type LearnFromChatsDialogProps = {
    /** The ai the chats are sent to, by the name of its program. */
    ai: string
    onYes: () => void
    onNo: () => void
    className?: string
}

// Asks whether the daemon may learn from chats (`daemon.saveSessions`). Escape and `x` are a no. A
// press on the backdrop does nothing: it opens unprompted, and a stray click must not answer it.
const LearnFromChatsDialog: Component<LearnFromChatsDialogProps> = props => (
    <Modal
        onClose={props.onNo}
        closeOnBackdrop={false}
        label="learn from your chats?"
        panelClass={[styles.panel, props.className].filter(Boolean).join(' ')}
    >
        <ModalHeader title="learn from your chats?" onClose={props.onNo} />
        <ModalBody>
            <div class={styles.stack}>
                <Text size="ui">
                    once an hour, what is new in this vault's chats is sent to{' '}
                    {props.ai}, the ai your daemon runs on. it keeps the facts:
                    what you like, what you decide, what you are working on.
                </Text>
                <Text size="ui" tone="muted">
                    left out: private chats, chats hidden from the daemon, chats
                    that hold a hidden note, and chats with a local model. it
                    counts toward that ai's usage limit, more the more you chat.
                </Text>
                <Text size="ui" tone="muted">
                    yes also turns on the dream, the hourly run that folds your
                    changed notes into memory. change it any time in .settings:
                    daemon.saveSessions
                </Text>
            </div>
        </ModalBody>
        <ModalFooter>
            <TextButton onClick={props.onNo}>no</TextButton>
            <TextButton primary onClick={props.onYes}>
                yes, learn from chats
            </TextButton>
        </ModalFooter>
    </Modal>
)

export default LearnFromChatsDialog
