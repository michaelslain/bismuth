// The way back to a setting's default: a press takes its line out of `.settings`. Among a found setting's
// controls it sits in line; with `within` it hangs after the text of its line, taking no room there.
import { createSignal, onCleanup, onMount, type Component } from 'solid-js'
import IconButton from '../ui/IconButton'
import Text from '../ui/Text'
import styles from './SettingReset.module.css'

export type SettingResetProps = {
    label: string
    onReset: () => void
    /** The box the button stays inside, when the line reaches its right edge. */
    within?: HTMLElement
}

const SettingReset: Component<SettingResetProps> = props => {
    let anchor!: HTMLElement
    const [shift, setShift] = createSignal(0)
    onMount(() => {
        const box = props.within
        if (!box) return
        const fit = () => {
            const width = anchor.firstElementChild?.getBoundingClientRect().width ?? 0
            // the room kept for a scroll bar shows text until there is a bar in it
            const seen = box.scrollHeight > box.clientHeight ? box.clientWidth : box.offsetWidth
            const right = box.getBoundingClientRect().left + seen
            setShift(Math.min(0, right - anchor.getBoundingClientRect().left - width))
        }
        // runs once it is first laid out too
        const watch = new ResizeObserver(fit)
        watch.observe(box)
        box.addEventListener('scroll', fit, { passive: true })
        // words typed before it move it
        const typed = new MutationObserver(fit)
        typed.observe(box, { subtree: true, childList: true, characterData: true })
        onCleanup(() => {
            watch.disconnect()
            typed.disconnect()
            box.removeEventListener('scroll', fit)
        })
    })
    const button = () => (
        <IconButton
            icon="RotateCcw"
            label={props.label}
            onMouseDown={e => e.preventDefault()}
            onClick={e => {
                e.stopPropagation()
                props.onReset()
            }}
        />
    )
    return props.within ? (
        <Text as="span" inherit class={styles.anchor} ref={(el: HTMLElement) => (anchor = el)}>
            <Text
                as="span"
                inherit
                class={styles.hang}
                classList={{ [styles.over!]: shift() < 0 }}
                style={{ left: `${shift()}px` }}
            >
                {button()}
            </Text>
        </Text>
    ) : (
        button()
    )
}

export default SettingReset
