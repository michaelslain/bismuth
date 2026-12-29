// The intro's last slide control, under the wordmark: which vault to open, a folder of the person's own or the
// sample vault (ui/SegmentedToggle). The slide's body and the footer's button follow it.
import type { Component } from 'solid-js'
import SegmentedToggle from '../ui/SegmentedToggle'
import type { FirstVault } from './introSample'
import styles from './FirstVaultChoice.module.css'

export type FirstVaultChoiceProps = {
    value: FirstVault
    onChange: (value: FirstVault) => void
    class?: string
}

const FirstVaultChoice: Component<FirstVaultChoiceProps> = props => (
    <div class={[styles.root, props.class ?? ''].filter(Boolean).join(' ')}>
        <SegmentedToggle
            options={[
                { id: 'own' as const, label: 'your folder' },
                { id: 'sample' as const, label: 'sample vault' },
            ]}
            value={props.value}
            onChange={props.onChange}
        />
    </div>
)

export default FirstVaultChoice
