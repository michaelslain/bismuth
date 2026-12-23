// Which view answers a key its `window` listener hears: a split draws two of them side by side.

/** May the view drawn at `host` claim this key? Not one another handler took, not while hidden, not
 *  from behind a dialog, and in a split only in the focused pane. `focused` is the pane chrome's; a
 *  view in a render root of its own (a ```query block) has none, and answers keys from its pane. */
export function paneTakesKey(
    e: KeyboardEvent,
    host: HTMLElement | undefined,
    focused?: () => boolean,
): boolean {
    if (e.defaultPrevented) return false
    if (!host) return true
    if (host.offsetParent === null) return false
    const dialogs = document.querySelectorAll('[role="dialog"][aria-modal="true"]')
    const top = dialogs[dialogs.length - 1]
    if (top && !top.contains(host)) return false
    if (focused) return focused()
    const pane = host.closest('[data-pane-leaf]')
    return !pane || pane.contains(e.target as Node)
}
