import PlainButton from '../ui/PlainButton'
import { plural } from '../plural'
import WaitingCount from './WaitingCount'
import styles from './InboxIndicator.module.css'

// The status bar's daemon-inbox NOTIFICATION indicator.
//
// THIS IS NOT A SECOND INBOX BUTTON. The sidebar header bar already carries one (App.tsx's
// `ToolbarButton` + the `open-inbox` entry in settingsSchema's `toolbar` default), and that one
// is a *launcher*: an icon button that happens to grow a count badge. This is the inverse — a
// always-present readout of "is anything waiting for you", living in the field-log line beside
// `daemon: …`, which happens to also be pressable. Requested 2026-08-29: "its a notification
// indicator, not an inbox button".
//
// WHY IT STILL RENDERS AT ZERO. A notification indicator that vanishes when there is nothing to
// notify is not a *place* — the user asked for "a place in the toolbar for inbox notifications",
// and a control that only exists while it has something to say can never be found, learned, or
// pressed on purpose. So the resting state is quiet (muted, no dot, matching `.status-daemon`'s
// weight) and the alert state lights up: a --gold dot plus the count promoted to --fg. Same shape
// either way, so nothing in the bar reflows as pages arrive and settle.
//
// The dot, the icon and the number are `WaitingCount`: the same mark the toolbar's inbox button carries,
// and the same one the running work beside it does, in another colour. The words are its hover name.
//
// VISIBILITY IS THE CALLER'S CALL: StatusBar renders this only while the daemon is on, since the
// whole inbox surface is gated behind `settings.daemon.enabled` (see CLAUDE.md, "Daemon
// Integration") and a count of 0 pages in a vault with no daemon is meaningless rather than calm.
//
// WHY PlainButton AND NOT ui/Button. The house rule is "never a bare <button> where a ui/
// primitive exists" — and one does here, just not the one it sounds like. ui/Button composes
// the `.btn` family via buttonClass.ts, which brings a border, padding and one of three sizes —
// chrome sized for a real button, not for a run of text inside an 18px --fs-micro field log.
// Adopting it would mean overriding most of what it applies, which is the shape of fighting a
// primitive rather than using one. PlainButton (app/src/ui/PlainButton.tsx) is the other
// primitive: a real `<button>` with its native chrome reset to nothing, so `.status-inbox` below
// stays the only thing that paints it — exactly "chrome that is clickable without being
// button-shaped". shell/WindowControls.tsx uses the same primitive for the same reason.
// It IS a real <button>, not the clickable Label that `.status-location` uses beside it, because
// this one is reachable and operable from the keyboard; `.status-location`'s copy-to-clipboard is
// not, which is a pre-existing gap this component does not inherit.
//
// Classes are reached through the imported `styles` object — bracket access, not
// `styles.statusInbox`, since Vite only exposes camelCase aliases under css.modules.
// localsConvention, which app/vite.config.ts does not set.
export function InboxIndicator(props: { count: number; onOpen: () => void }) {
    const pending = () => props.count > 0
    // Spelled out for the accessible name because an icon and a number read aloud say
    // nothing of what waits. The pressed outcome is named too — this is the only affordance
    // in the bar whose click does something other than copy text.
    const label = () =>
        pending()
            ? `Inbox: ${plural(props.count, 'page')} awaiting review. Open inbox.`
            : 'Inbox: nothing awaiting review. Open inbox.'
    return (
        <PlainButton
            class={styles['status-inbox']}
            aria-label={label()}
            title={label()}
            onClick={props.onOpen}
        >
            <WaitingCount icon="Inbox" count={props.count} />
        </PlainButton>
    )
}
