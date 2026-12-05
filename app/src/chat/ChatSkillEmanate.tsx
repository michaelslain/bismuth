// app/src/chat/ChatSkillEmanate.tsx — no stylesheet of its own.
// The "sent" cue for a skill: given the element a just-sent message draws its slash command in (a
// `cm-skill` mark, editor/skillMarks.ts), it sends one accent wave (ChatSkillWave) from that element
// across the whole chat page and gives the command a quick swell (`data-skill-kick`, styled by the
// skill marks' theme) while the wave runs. A transcript reloaded from history mounts none of these,
// so old turns stay still.
import { createSignal, onMount, Show, type Component } from 'solid-js'
import { Portal } from 'solid-js/web'
import ChatSkillWave from './ChatSkillWave'
import { skillWaveGeometry } from './skillWaveGeometry'

export type ChatSkillEmanateProps = {
    /** The element the wave starts from: the command as the message draws it. */
    from: HTMLElement
    /** Called once the wave has crossed the page. */
    onDone?: () => void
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

const ChatSkillEmanate: Component<ChatSkillEmanateProps> = props => {
    const [wave, setWave] = createSignal<{
        host: HTMLElement
        x: number
        y: number
        radius: number
        start: number
    } | null>(null)
    onMount(() => {
        const host = waveHost(props.from)
        if (!host) return
        const t = props.from.getBoundingClientRect()
        const h = host.getBoundingClientRect()
        props.from.setAttribute('data-skill-kick', '')
        setWave({ host, ...skillWaveGeometry(t, h) })
    })
    const done = () => {
        props.from.removeAttribute('data-skill-kick')
        setWave(null)
        props.onDone?.()
    }
    return (
        <Show when={wave()}>
            {w => (
                <Portal mount={w().host}>
                    <ChatSkillWave
                        x={w().x}
                        y={w().y}
                        radius={w().radius}
                        start={w().start}
                        onDone={done}
                    />
                </Portal>
            )}
        </Show>
    )
}

export default ChatSkillEmanate
