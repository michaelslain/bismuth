import { createEffect, onCleanup, untrack } from 'solid-js'
import { settings } from '../settings'
import { duePages, inboxPagesLoaded } from '../daemon/daemonInboxApi'
import { pageArrivals, pageKey } from '../daemon/daemonInboxLogic'
import { readVaultList, writeVaultList } from './vaultList'
import type { DaemonPage } from '../../../core/src/daemonPages'

export type InboxArrivalsDeps = {
    vaultPath: () => string
    openPage: (path: string) => void
}

/** How long the keys and the pen must rest before a page may take the screen. */
const PAUSE_MS = 2000

/** Opens a new inbox page when `daemon.openNewPages` is on. Which pages were already due is kept per
 *  vault, so a restart opens nothing twice, and kept with the setting off too, so turning it on opens
 *  nothing old. Two windows share the record: the first to look opens the page. */
export function useInboxArrivals(deps: InboxArrivalsDeps): void {
    let lastTouch = 0
    let before: string[] | null = null
    let held: DaemonPage | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const touched = () => (lastTouch = Date.now())
    // A drag or a pen stroke counts as much as a key.
    const dragged = (e: PointerEvent) => e.buttons && touched()
    window.addEventListener('keydown', touched, true)
    window.addEventListener('pointermove', dragged, true)
    onCleanup(() => {
        window.removeEventListener('keydown', touched, true)
        window.removeEventListener('pointermove', dragged, true)
        clearTimeout(timer)
    })

    const openWhenIdle = () => {
        clearTimeout(timer)
        const wait = lastTouch + PAUSE_MS - Date.now()
        if (wait > 0) {
            timer = setTimeout(openWhenIdle, wait)
            return
        }
        const page = held
        held = undefined
        // Answered or archived while it waited: nothing to open.
        if (page && duePages().some(p => p.path === page.path)) deps.openPage(page.path)
    }

    createEffect(() => {
        const vault = deps.vaultPath()
        if (!settings.daemon.enabled || !inboxPagesLoaded() || !vault) return
        const due = duePages()
        untrack(() => {
            const record = readVaultList('inbox.seen', vault)
            const { fresh, seen } = pageArrivals(due, record, before)
            before = due.map(pageKey)
            // No record to keep: opening now would open it again on every look.
            if ((record === null || `${seen}` !== `${record}`) && !writeVaultList('inbox.seen', vault, seen)) return
            if (!fresh.length || !settings.daemon.openNewPages) return
            held = fresh[0]
            openWhenIdle()
        })
    })
}
