// app/src/preview/createFileText.ts
// The text of a previewed code file as it is on disk: read when the path changes, and again when the
// server reports the file changed.
import { createResource, onCleanup, untrack, type Accessor, type Resource } from 'solid-js'
import { api } from '../api'
import { recordError } from '../recordError'
import { onServerChange } from '../serverVersion'

export default function createFileText(path: Accessor<string | undefined>): Resource<string> {
    const failed = (p: string, e: unknown) => recordError(`preview: read ${p}`, e)
    // GET /file returns "" for a missing file.
    const [text, { mutate }] = createResource(path, p =>
        api.read(p).catch(e => {
            failed(p, e)
            return ''
        }),
    )
    // A change is put in place with `mutate`, not `refetch`, so the pane does not go back to loading.
    // A failed read keeps the text on screen.
    let latest = 0
    onCleanup(
        onServerChange(({ paths }) => {
            const p = untrack(path)
            // no paths: anything may have changed
            if (p === undefined || (paths.length && !paths.includes(p))) return
            const mine = ++latest
            void api.read(p).then(
                next => {
                    if (mine === latest && p === untrack(path)) mutate(() => next)
                },
                e => failed(p, e),
            )
        }),
    )
    return text
}
