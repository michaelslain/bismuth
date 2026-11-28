// app/src/chat/ChatSkillWave.tsx — ChatSkillWave.module.css is the ONLY importer.
// The "sent" cue for a skill: one accent ring with a light accent wash that starts at the skill
// token and spreads across the whole chat page, then clears. It renders as a layer filling `host`
// (the chat's pane, which clips it), centred on `x`/`y` in the host's own coordinates, and calls
// `onDone` once the wave has crossed the farthest corner.
import { type Component } from 'solid-js'
import styles from './ChatSkillWave.module.css'

export type ChatSkillWaveProps = {
    /** The wave's centre, in px from the host's top-left corner. */
    x: number
    y: number
    /** The radius that reaches the host's farthest corner from the centre. */
    radius: number
    /** The scale the ring starts at (1 = full size): the token's own width, so it leaves the text. */
    start?: number
    onDone?: () => void
    class?: string
}

const ChatSkillWave: Component<ChatSkillWaveProps> = props => (
    <div
        class={`${styles.layer} ${props.class ?? ''}`}
        aria-hidden="true"
        data-skill-wave
    >
        <div
            class={styles.wave}
            style={{
                left: `${props.x - props.radius}px`,
                top: `${props.y - props.radius}px`,
                width: `${props.radius * 2}px`,
                height: `${props.radius * 2}px`,
                '--wave-start': String(props.start ?? 0),
            }}
            onAnimationEnd={() => props.onDone?.()}
        />
    </div>
)

export default ChatSkillWave
