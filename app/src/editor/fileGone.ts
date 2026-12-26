// app/src/editor/fileGone.ts
//
// Whether a file shown inside a note has been deleted in the app. The delete is announced before the
// file is gone and before the note names are listed again, so what shows the file stops at once and
// starts again when the file tree lists it: the delete failed, or was undone. A tree read before the
// delete can land after it, so a listing counts only when a second one, asked for once the delete has
// landed or failed, agrees.
import { createEffect, createSignal, on, onCleanup, type Accessor } from 'solid-js'
import { api } from '../api'
import { isUnder } from '../fileTreeOps'
import { vaultTree } from '../treeStore'
import { writesLanded } from '../writesUnderWay'

/** True from the moment the file `path` names is deleted until the file tree lists it again. */
export function createFileGone(path: Accessor<string | null>): Accessor<boolean> {
    const [gone, setGone] = createSignal<string | null>(null)
    const onDeleted = (e: Event) => {
        const root = (e as CustomEvent<unknown>).detail
        const at = path()
        if (typeof root === 'string' && at && isUnder(at, root)) setGone(at)
    }
    window.addEventListener('bismuth-deleted', onDeleted)
    onCleanup(() => window.removeEventListener('bismuth-deleted', onDeleted))
    createEffect(
        on(
            vaultTree,
            entries => {
                const at = gone()
                if (at === null || !entries.some(e => e.path === at)) return
                const listed = () => setGone(now => (now === at ? null : now))
                void writesLanded().then(() => api.tree()).then(again => void (again.some(e => e.path === at) && listed()), () => {})
            },
            { defer: true },
        ),
    )
    return () => gone() !== null && gone() === path()
}
