// app/src/bases/MergeMethodToggle.tsx
// The display panel's `merge by` row: what matches the pages when a newer version of this pdf is
// merged in. It starts on the `pdfMerge.method` setting; a pick is this pdf's own.
import type { Component } from 'solid-js'
import type { MergeMethod } from '../../../core/src/pdfMergePlan'
import SegmentedToggle from '../ui/SegmentedToggle'

export type MergeMethodToggleProps = {
    method: MergeMethod
    onMethod: (method: MergeMethod) => void
}

const MergeMethodToggle: Component<MergeMethodToggleProps> = props => (
    <SegmentedToggle<MergeMethod>
        options={[
            { id: 'algorithm', label: 'algorithm', title: 'compares the ink of the pages, on this machine' },
            { id: 'ai', label: 'ai', title: 'ai looks at both versions, for pages moved or left out' },
        ]}
        value={props.method}
        onChange={props.onMethod}
    />
)

export default MergeMethodToggle
