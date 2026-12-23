// app/src/daemon/SpeakerMark.tsx
// Who is speaking, as a mark in place of a name: the daemon's crystal, or an accent `>` for you. A
// comment in a note and a message on an inbox page carry the same two marks.
import { Show, type Component } from 'solid-js'
import Text from '../ui/Text'
import DaemonCrystal from './DaemonCrystal'
import styles from './SpeakerMark.module.css'

export type SpeakerMarkProps = {
    from: 'you' | 'daemon'
    class?: string
}

const SpeakerMark: Component<SpeakerMarkProps> = props => (
    <div class={`${styles['speaker-mark']} ${props.class ?? ''}`} data-speaker={props.from}>
        <Show
            when={props.from === 'daemon'}
            fallback={
                <Text
                    as="span"
                    size="ui"
                    tone="accent"
                    class={styles.prompt}
                    role="img"
                    aria-label="you"
                >
                    {'>'}
                </Text>
            }
        >
            <DaemonCrystal mood="idle" size="inline" />
        </Show>
    </div>
)

export default SpeakerMark
