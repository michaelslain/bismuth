// Today's date as a signal, for a view that stays on screen past midnight.
import { createSignal, onCleanup, type Accessor } from 'solid-js'
import { todayISO } from '../../../core/src/dates'

const CHECK_MS = 60_000

/** Today as an ISO date. Checked every minute, and when the window comes back into view. */
export function createToday(): Accessor<string> {
    const [today, setToday] = createSignal(todayISO())
    const check = () => void setToday(todayISO())
    const timer = setInterval(check, CHECK_MS)
    document.addEventListener('visibilitychange', check)
    onCleanup(() => {
        clearInterval(timer)
        document.removeEventListener('visibilitychange', check)
    })
    return today
}
