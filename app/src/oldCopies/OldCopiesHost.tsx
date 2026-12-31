// Puts the questions about old copies of hidden notes in front of the person, one at a time. Core keeps each until it is
// answered, so one that waited through a restart is asked again.
import { Show, createEffect, createSignal, on, type Component } from 'solid-js'
import { api, type OldCopiesAsk } from '../api'
import { createRefetcher } from '../shell/statusBarFeed'
import { pushFailureToast } from '../ui/toastStore'
import { asksMoved } from './asked'
import OldCopiesDialog from './OldCopiesDialog'

const OldCopiesHost: Component = () => {
    const [asks, setAsks] = createSignal<OldCopiesAsk[]>([])
    const [deleting, setDeleting] = createSignal(false)
    const refresh = createRefetcher(api.oldCopies, ({ asks: found }) => {
        // a dialog that is open keeps its rows until it is answered
        const [open] = asks()
        setAsks(open && found.some(a => a.id === open.id) ? [open, ...found.filter(a => a.id !== open.id)] : found)
    })
    createEffect(on(asksMoved, () => refresh()))

    const answer = async (ask: OldCopiesAsk, choice: 'keep' | 'delete') => {
        if (choice === 'delete') setDeleting(true)
        try {
            await api.answerOldCopies(ask.id, choice)
            setAsks(all => all.filter(a => a.id !== ask.id))
        } catch (e) {
            // kept until it is answered: a delete that failed can be tried again, or the copies kept
            pushFailureToast(`the old copies are still there: ${(e as Error).message}`, e)
            if (choice === 'keep') setAsks(all => all.filter(a => a.id !== ask.id))
        } finally {
            setDeleting(false)
        }
    }
    return (
        <Show when={asks()[0]} keyed>
            {ask => <OldCopiesDialog copies={ask} deleting={deleting()} onKeep={() => void answer(ask, 'keep')} onDelete={() => void answer(ask, 'delete')} />}
        </Show>
    )
}

export default OldCopiesHost
