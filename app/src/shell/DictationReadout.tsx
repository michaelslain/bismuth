// The status bar's line while dictation is on: how loud the voice is in the app's typed meter, and the
// key that stops it. The first time, how far the speech model's download is.
import { Show, type Component } from 'solid-js'
import Text from '../ui/Text'
import AsciiMeter from '../ui/ascii/AsciiMeter'
import type { DictationPhase } from '../voice/dictation'
import styles from './DictationReadout.module.css'

export type DictationReadoutProps = {
    phase: DictationPhase
    /** 0..1 */
    level: number
    /** 0..1 while the speech model is fetched. */
    downloading?: number
    /** The last words are taking long: the same key gives up on them. */
    slow?: boolean
    /** The key that stops it, as its setting spells it. */
    stopKey: string
    class?: string
}

const keyName = (combo: string) => combo.split(',')[0].trim().toLowerCase().replace(/^escape$/, 'esc')

const DictationReadout: Component<DictationReadoutProps> = props => (
    <Text as="span" inherit class={`${styles.readout} ${props.class ?? ''}`} data-dictation={props.phase}>
        <Show when={props.phase !== 'opening'} fallback="opening the microphone">
            <Show when={props.phase === 'listening'} fallback="writing the last words">
                listening <AsciiMeter value={props.level} />
            </Show>
        </Show>
        <Show when={props.phase !== 'opening' && props.downloading !== undefined}>
            {' // '}getting the speech model {Math.round((props.downloading ?? 0) * 100)}%
        </Show>
        <Show when={props.phase !== 'finishing'}>{` // ${keyName(props.stopKey)} to stop`}</Show>
        <Show when={props.slow}>{` // ${keyName(props.stopKey)} to drop them`}</Show>
    </Text>
)

export default DictationReadout
