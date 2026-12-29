import { createEffect, createSignal, onCleanup, untrack } from 'solid-js'
import { settings } from '../settings'
import { duePages, inboxPagesLoaded, refreshDaemonPages } from '../daemon/daemonInboxApi'
import { pageArrivals, pageKey } from '../daemon/daemonInboxLogic'
import { pageHidden } from '../pageHidden'
import { readVaultList, writeVaultList } from './vaultList'
import type { DaemonPage } from '../../../core/src/daemonPages'

export type InboxArrivalsDeps = {
    vaultPath: () => string
    openPage: (path: string) => void
    /** True once `settings` holds this vault's own; until then it holds the last vault's. */
    settingsRead: () => boolean
}

/** How long the keys and the pen must rest before a page may take the screen. */
const PAUSE_MS = 2000

/** Opens a new inbox page when `daemon.openNewPages` is on. Which pages were already due is kept per
 *  vault, so a restart opens nothing twice, and kept with the setting off too, so turning it on opens
 *  nothing old. Two windows share the record: the first in view to look opens the page. Nothing is looked at
 *  before this vault's own settings are read. */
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

    const [hidden, setHidden] = createSignal(pageHidden())
    const looked = () => setHidden(pageHidden())
    document.addEventListener('visibilitychange', looked)
    onCleanup(() => document.removeEventListener('visibilitychange', looked))

    let gone = false
    onCleanup(() => (gone = true))

    const openWhenIdle = async () => {
        clearTimeout(timer)
        const wait = lastTouch + PAUSE_MS - Date.now()
        if (wait > 0) {
            timer = setTimeout(() => void openWhenIdle(), wait)
            return
        }
        const page = held
        held = undefined
        if (!page) return
        // Answered or archived since, here or in another window: nothing to open.
        await refreshDaemonPages()
        if (gone) return
        // The keys or the pen moved while the inbox was read: wait for them again.
        if (lastTouch + PAUSE_MS > Date.now()) {
            held ??= page
            void openWhenIdle()
            return
        }
        if (duePages().some(p => pageKey(p) === pageKey(page))) deps.openPage(page.path)
    }

    createEffect(() => {
        // A page opened in a hidden window is one nobody sees, and it would be lost to the window in view.
        if (hidden()) return
        const vault = deps.vaultPath()
        if (!deps.settingsRead() || !settings.daemon.enabled || !inboxPagesLoaded() || !vault) return
        const due = duePages()
        untrack(() => {
            const record = readVaultList('inbox.seen', vault)
            const { fresh, seen } = pageArrivals(due, record, before)
            before = due.map(pageKey)
            // No record to keep: opening now would open it again on every look.
            if ((record === null || `${seen}` !== `${record}`) && !writeVaultList('inbox.seen', vault, seen)) return
            if (!fresh.length || !settings.daemon.openNewPages) return
            held = fresh[0]
            void openWhenIdle()
        })
    })
}
