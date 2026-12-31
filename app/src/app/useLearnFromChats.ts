import { createEffect, createMemo, createSignal, onCleanup } from 'solid-js'
import { api } from '../api'
import { serverErrorText } from '../serverError'
import { isSettingSaved, settings } from '../settings'
import { pushFailureToast } from '../ui/ToastHost'
import { saveLearnAnswer, shouldAskToLearn } from './learnFromChats'

const SETTLE_MS = 3000

/** Asks once whether the daemon may learn from chats. The answer is written with `api.setSetting`,
 *  not through the settings store: a no equals the default and the store would never save it. */
export function useLearnFromChats(): { asking: () => boolean; answer: (yes: boolean) => void } {
    const [answered, setAnswered] = createSignal(false)
    const [settled, setSettled] = createSignal(false)
    const due = createMemo(() => shouldAskToLearn(settings.daemon.enabled, isSettingSaved(['daemon', 'saveSessions']), answered()))
    // The first run saves the daemon's switch some writes before the answer its slide already took.
    createEffect(() => {
        setSettled(false)
        if (!due()) return
        const timer = setTimeout(() => setSettled(true), SETTLE_MS)
        onCleanup(() => clearTimeout(timer))
    })
    return {
        asking: () => settled() && due(),
        answer: yes => {
            setAnswered(true)
            saveLearnAnswer(api, yes).catch(e => {
                setAnswered(false)
                pushFailureToast(`couldn't save your answer: ${serverErrorText(e)}`, e)
            })
        },
    }
}
