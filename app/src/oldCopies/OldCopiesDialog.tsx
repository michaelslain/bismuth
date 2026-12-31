// Asks whether to keep or delete the old copies of a note or folder that was just hidden, and lists where they are.
// Closing it keeps them, since a delete is for good.
import { For, Show, type Component } from 'solid-js'
import type { OldCopies } from '../../../core/src/oldCopies/types'
import FormModal from '../ui/FormModal'
import ListRow from '../ui/ListRow'
import ModalBody from '../ui/ModalBody'
import ModalFooter from '../ui/ModalFooter'
import ModalHeader from '../ui/ModalHeader'
import RowList from '../ui/RowList'
import Text from '../ui/Text'
import TextButton from '../ui/TextButton'
import { amount, askedName, deleteLabel, outcome, placeName, span } from './askText'
import styles from './OldCopiesDialog.module.css'

export type OldCopiesDialogProps = {
    copies: OldCopies
    /** A delete is running. */
    deleting?: boolean
    onKeep: () => void
    onDelete: () => void
    className?: string
}

const OldCopiesDialog: Component<OldCopiesDialogProps> = props => {
    const keep = () => {
        if (!props.deleting) props.onKeep()
    }
    // It opens by itself, maybe while the person types: a key that was meant for the note must not press a button.
    let places: HTMLDivElement | undefined
    queueMicrotask(() => places?.focus())
    return (
        <FormModal onClose={keep} label="old copies" width={460} class={props.className}>
            <ModalHeader title={`old copies of ${askedName(props.copies)}`} onClose={keep} />
            <ModalBody>
                <div ref={places} tabindex={-1} class={styles.places}>
                    <RowList>
                        <For each={props.copies.places}>
                            {p => (
                                <ListRow
                                    trailing={
                                        <div class={styles.facts}>
                                            <Text size="ui" tone="muted" class={styles.amount}>
                                                {amount(p)}
                                            </Text>
                                            <Text size="ui" tone="muted" class={styles.when}>
                                                {span(p)}
                                            </Text>
                                        </div>
                                    }
                                >
                                    <Text size="ui">{placeName(p)}</Text>
                                </ListRow>
                            )}
                        </For>
                    </RowList>
                </div>
                <Text as="div" size="ui" tone="muted">
                    {outcome(props.copies)}
                </Text>
            </ModalBody>
            <ModalFooter
                leading={
                    <TextButton danger disabled={props.deleting} onClick={() => props.onDelete()}>
                        <Show when={props.deleting} fallback={deleteLabel(props.copies)}>
                            deleting…
                        </Show>
                    </TextButton>
                }
            >
                <TextButton primary disabled={props.deleting} onClick={keep}>
                    keep
                </TextButton>
            </ModalFooter>
        </FormModal>
    )
}

export default OldCopiesDialog
