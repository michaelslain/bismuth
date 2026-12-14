import {
    createEffect,
    createSignal,
    on,
    onCleanup,
    Show,
    type Component,
} from 'solid-js'
import { api } from '../api'
import { pushFailureToast } from '../ui/ToastHost'
import IconButton from '../ui/IconButton'

export type PlaySoundButtonProps = {
    /** Vault paths of the sounds on the side showing, played one after another. None: no button. */
    sounds: string[]
    class?: string
}

/**
 * The play button of a flashcard's sound. A second click restarts from the first sound; a change of
 * `sounds` (the card flipped to its answer) or unmounting (the card or the view left) stops what is
 * playing. A file that will not play ends the run with the app's failure toast. The button is in
 * its on state (brackets, `aria-pressed`) from the click until the last sound ends; an off toggle
 * reserves the bracket space, so its box is the same either way and the icons beside it never move.
 */
const PlaySoundButton: Component<PlaySoundButtonProps> = props => {
    const [playing, setPlaying] = createSignal(false)
    let audio: HTMLAudioElement | undefined
    // Bumped by every stop and start, so a run that has been replaced notices at its next step.
    let run = 0

    const stop = () => {
        run++
        audio?.pause()
        audio = undefined
        setPlaying(false)
    }

    const play = async () => {
        stop()
        const mine = run
        setPlaying(true)
        for (const path of [...props.sounds]) {
            if (mine !== run) return
            const a = new Audio(api.assetUrl(path))
            audio = a
            try {
                await new Promise<void>((resolve, reject) => {
                    a.onended = () => resolve()
                    a.onerror = () => reject(new Error('the file will not play'))
                    a.play().catch(reject)
                })
            } catch (e) {
                if (mine !== run) return
                stop()
                pushFailureToast(
                    `Could not play ${path}: ${(e as Error).message}`,
                    e,
                )
                return
            }
        }
        if (mine === run) setPlaying(false)
    }

    createEffect(on(() => props.sounds.join('\n'), stop, { defer: true }))
    onCleanup(stop)

    return (
        <Show when={props.sounds.length > 0}>
            <IconButton
                icon="Play"
                label="Play this card's recording"
                size="sm"
                class={props.class}
                variant={playing() ? 'selected' : 'unselected'}
                onClick={() => void play()}
            />
        </Show>
    )
}

export default PlaySoundButton
