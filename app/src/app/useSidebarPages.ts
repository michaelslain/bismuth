import { createEffect, createMemo, createSignal, onCleanup, untrack, type Accessor } from 'solid-js'
import { duePages, inboxPagesLoaded } from '../daemon/daemonInboxApi'
import { forgetLeft, pageKey, pagesNotClosed } from '../daemon/daemonInboxLogic'
import type { DaemonPage } from '../../../core/src/daemonPages'
import { readVaultList, vaultListKey, writeVaultList } from './vaultList'

/** The due pages the sidebar lists, and closing them there. A closed page still waits: the inbox, its
 *  button and the status bar go on counting it. What is closed is kept per vault on this device, and
 *  forgotten once the page stops being due, so one the daemon hands back with a question shows again. */
export function useSidebarPages(vaultPath: Accessor<string>): {
    pages: Accessor<DaemonPage[]>
    close: (pages: DaemonPage[]) => void
} {
    const [closed, setClosed] = createSignal<string[]>([])
    // From what is stored, not what this window last read: another one may have closed a page since.
    const change = (next: (closed: string[]) => string[]) => {
        const vault = vaultPath()
        const now = (vault && readVaultList('inbox.closed', vault)) || closed()
        const kept = next(now)
        setClosed(kept)
        if (vault && `${kept}` !== `${now}`) writeVaultList('inbox.closed', vault, kept)
    }

    createEffect(() => {
        const vault = vaultPath()
        if (!vault) return
        const read = () => setClosed(readVaultList('inbox.closed', vault) ?? [])
        read()
        // Another window of this vault closed one.
        const onStorage = (e: StorageEvent) => {
            if (e.key === vaultListKey('inbox.closed', vault)) read()
        }
        window.addEventListener('storage', onStorage)
        onCleanup(() => window.removeEventListener('storage', onStorage))
    })

    let before: string[] | null = null
    createEffect(() => {
        if (!inboxPagesLoaded() || !vaultPath()) return
        const due = duePages()
        untrack(() => {
            change(kept => forgetLeft(kept, due, before))
            before = due.map(pageKey)
        })
    })

    return {
        pages: createMemo(() => pagesNotClosed(duePages(), closed())),
        close: pages => change(kept => [...new Set([...kept, ...pages.map(pageKey)])]),
    }
}
