// app/src/ui/widgetKeys.ts
// Two rebindable ids stand in for the ~sixty per-widget `e.key === 'Escape'` /
// `e.key === 'Enter'` handlers scattered across modals, menus, inline inputs and
// galleries — one line in .settings reaches every transient widget that reads
// through these instead of a hardcoded literal. The combo grammar + exact
// modifier matching live in ./keybindings; this module only picks the setting.
import { settings } from '../settings'
import { matchesKeybinding } from '../keybindings'

/** Does this event mean "close/cancel this transient surface"? Reads
 *  settings.keybindings['ui-dismiss']; an EMPTY setting falls back to Escape so a
 *  user can never trap themselves in a modal with no way out — that fallback is
 *  for an empty setting only, a real rebinding (e.g. "Mod+.") replaces Escape
 *  entirely rather than adding to it. */
export function isDismissKey(e: KeyboardEvent): boolean {
    return matchesKeybinding(e, settings.keybindings['ui-dismiss'] || 'Escape')
}

/** Does this event mean "accept/commit this transient surface"? Reads
 *  settings.keybindings['ui-confirm']. matchesKeybinding matches modifiers
 *  exactly, so Shift+Enter (a newline in every multi-line surface) never reads
 *  as a confirm. Empty setting → matchesKeybinding's own empty check → no
 *  confirm key at all. */
export function isConfirmKey(e: KeyboardEvent): boolean {
    return matchesKeybinding(e, settings.keybindings['ui-confirm'])
}

/** The confirm chord with `modifier` added, leaving out any alternative that `held` says carries
 *  it already. An empty `ui-confirm` means no such key. */
function isModifiedConfirm(e: KeyboardEvent, modifier: string, held: RegExp): boolean {
    const confirm = settings.keybindings['ui-confirm']
    if (!confirm) return false
    const combos = confirm
        .split(',')
        .map(c => c.trim())
        .filter(c => c.length > 0 && !held.test(c))
        .map(c => `${modifier}+${c}`)
        .join(',')
    return matchesKeybinding(e, combos)
}

/** Does this event mean "confirm, in reverse" — the confirm chord with Shift added (Shift+Enter
 *  under the default)? For a widget that steps through a list on confirm and wants the opposite
 *  direction on the shifted chord (a find bar's previous match). Derived from `ui-confirm`, so a
 *  rebinding moves both directions together; an empty setting means no reverse key either. */
export function isConfirmBackKey(e: KeyboardEvent): boolean {
    return isModifiedConfirm(e, 'Shift', /(^|\+)shift(\+|$)/i)
}

/** Does this event mean "confirm the other way": the confirm chord with Mod added (Mod+Enter under
 *  the default)? The switcher's ask-ai chord. Derived from `ui-confirm` like the reverse key. */
export function isConfirmModKey(e: KeyboardEvent): boolean {
    return isModifiedConfirm(e, 'Mod', /(^|\+)(mod|cmd|ctrl|meta)(\+|$)/i)
}

/** Does this event mean "open the context menu from the keyboard"? The platform's own
 *  convention — the dedicated ContextMenu key or Shift+F10 — not a rebindable command, the
 *  same pair ui/chipKeys.ts reads for a task chip. */
export function isMenuKey(e: KeyboardEvent): boolean {
    return e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)
}

/** Does this event mean "activate the focused thing" — the native button pair, Enter or Space
 *  with no modifiers? For a non-button element made keyboard-reachable (tabindex + role); not
 *  rebindable, because it mirrors what a real `<button>` does. */
export function isActivateKey(e: KeyboardEvent): boolean {
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return false
    return e.key === 'Enter' || e.key === ' '
}

/** Is this the Tab key? The platform's focus key, not a rebindable command — for a widget that
 *  accepts a suggestion as focus leaves it (SuggestInput). */
export function isTabKey(e: Pick<KeyboardEvent, 'key'>): boolean {
    return e.key === 'Tab'
}
