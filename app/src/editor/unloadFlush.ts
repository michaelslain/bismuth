// app/src/editor/unloadFlush.ts
//
// The save a page makes while it is going away (reload, window close). Nothing it starts is
// guaranteed to finish, so it does the one thing that is: it stashes the buffer synchronously
// (pendingEdit.ts), then sends a keep-alive PUT as a bonus that lands the edit without waiting
// for the next open. The PUT carries the disk text the buffer was edited from (`baseText`), so
// core refuses it when the file has changed since: an agent's or dictation's lines are never
// written over, and the stash is merged in on the next open instead.

import { keepaliveSaveInit, keepaliveFits } from './keepaliveSave'
import { stashPendingEdit, type EditStore, type PendingEdit } from './pendingEdit'

export interface UnloadIO {
    store: EditStore | undefined
    key: string
    fetch: (url: string, init: RequestInit) => Promise<unknown>
    /** `${apiBase()}/file` */
    url: string
}

export interface UnloadResult {
    stashed: boolean
    sent: boolean
}

export function flushForUnload(io: UnloadIO, edit: PendingEdit): UnloadResult {
    const stashed = stashPendingEdit(io.store, io.key, edit)
    const init = keepaliveSaveInit(edit.path, edit.text, edit.base, edit.file)
    // A body past the keep-alive limit is refused by the browser; the stash carries it.
    const keepalive = keepaliveFits(init)
    const body: RequestInit = keepalive ? init : { ...init, keepalive: false }
    let sent = false
    try {
        void io.fetch(io.url, body).catch(() => {})
        sent = true
    } catch {
        /* the request could not be made; the stash carries the edit */
    }
    return { stashed, sent }
}
