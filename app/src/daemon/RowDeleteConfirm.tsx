// The confirm step a row's Delete opens in the row itself: `delete` and `cancel`.
import type { Component } from 'solid-js'
import TextButton from '../ui/TextButton'

export type RowDeleteConfirmProps = {
    /** The delete is in flight. */
    busy: boolean
    onConfirm: () => void
    onCancel: () => void
}

const RowDeleteConfirm: Component<RowDeleteConfirmProps> = props => (
    <>
        <TextButton
            danger
            disabled={props.busy}
            aria-busy={props.busy}
            onClick={e => {
                e.stopPropagation()
                props.onConfirm()
            }}
        >
            {props.busy ? '…' : 'delete'}
        </TextButton>
        <TextButton
            disabled={props.busy}
            onClick={e => {
                e.stopPropagation()
                props.onCancel()
            }}
        >
            cancel
        </TextButton>
    </>
)

export default RowDeleteConfirm
