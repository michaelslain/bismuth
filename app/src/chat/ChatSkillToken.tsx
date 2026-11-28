// app/src/chat/ChatSkillToken.tsx — ChatSkillToken.module.css is the ONLY importer.
// A slash command (a skill) as it reads in a sent message: `/bust` in accent ink. With `emanate`, the token sends one accent wave (ChatSkillWave) from itself across the
// whole chat page as it mounts, the "sent" cue for a message the person just submitted. A transcript
// reloaded from history passes no `emanate`, so old turns stay still. The composer draws the same
// look on its own CodeMirror marks (ChatComposer.tsx `.cm-skill`), since CodeMirror owns that DOM.
import { createSignal, onMount, Show, type Component } from 'solid-js'
import { Portal } from 'solid-js/web'
import Text from '../ui/Text'
import ChatSkillWave from './ChatSkillWave'
import { skillWaveGeometry } from './skillWaveGeometry'
import styles from './ChatSkillToken.module.css'

export type ChatSkillTokenProps = {
    /** The command name, without its `/`. */
    name: string
    /** Send the wave across the chat page once, on mount. */
    emanate?: boolean
    class?: string
}

/** The element the wave fills and is clipped to: the chat's pane, else the chat surface it sits in
 *  (the daemon page, quick ask), else that surface's positioned ancestor. Data attributes, never
 *  hashed classes, so the lookup survives the build. */
function waveHost(el: HTMLElement): HTMLElement | null {
    const pane = el.closest<HTMLElement>('[data-pane-leaf]')
    if (pane) return pane
    const surface = el.closest<HTMLElement>('[data-chat-surface]')
    if (!surface) return null
    if (getComputedStyle(surface).position !== 'static') return surface
    return surface.offsetParent as HTMLElement | null
}

const ChatSkillToken: Component<ChatSkillTokenProps> = props => {
    let el: HTMLElement | undefined
    const [wave, setWave] = createSignal<{
        host: HTMLElement
        x: number
        y: number
        radius: number
        start: number
    } | null>(null)
    onMount(() => {
        if (!props.emanate || !el) return
        const host = waveHost(el)
        if (!host) return
        const t = el.getBoundingClientRect()
        const h = host.getBoundingClientRect()
        setWave({ host, ...skillWaveGeometry(t, h) })
    })
    return (
        <Text
            as="span"
            ref={el}
            class={`${styles.skill} ${props.class ?? ''}`}
            classList={{ [styles.kick]: !!wave() }}
            data-chat-skill={props.name}
            data-skill-emanate={props.emanate ? '' : undefined}
        >
            /{props.name}
            <Show when={wave()}>
                {w => (
                    <Portal mount={w().host}>
                        <ChatSkillWave
                            x={w().x}
                            y={w().y}
                            radius={w().radius}
                            start={w().start}
                            onDone={() => setWave(null)}
                        />
                    </Portal>
                )}
            </Show>
        </Text>
    )
}

export default ChatSkillToken
