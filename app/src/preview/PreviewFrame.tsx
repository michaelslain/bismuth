// app/src/preview/PreviewFrame.tsx
// The preview tab's view bar, whichever way the file is read: name and place on the left, the reading
// tools on the right (preview/ReadingTools). The viewer (PreviewBar) and the reader (BookView) both
// draw in it, so switching between them moves nothing they share.
import type { Component, JSX } from 'solid-js'
import ViewBar, { Crumb } from '../ui/ViewBar'
import styles from './PreviewFrame.module.css'

export type PreviewFrameProps = {
    icon: string
    name: string
    /** Where in the file, beside its name (preview/ReadingPlace). */
    place?: JSX.Element
    /** preview/ReadingTools */
    tools?: JSX.Element
    /** See ViewBar: a flipped book's bar rests until it is wanted. */
    quiet?: boolean
    awake?: boolean
    className?: string
}

const PreviewFrame: Component<PreviewFrameProps> = props => (
    <ViewBar
        class={`${styles.bar} ${props.className ?? ''}`}
        parts={{
            lead: styles.lead,
            trail: styles.trail,
        }}
        titleYields
        overflowFirst
        quiet={props.quiet}
        awake={props.awake}
        identity={<Crumb icon={props.icon}>{props.name}</Crumb>}
        locus={props.place}
        actions={props.tools}
    />
)

export default PreviewFrame
