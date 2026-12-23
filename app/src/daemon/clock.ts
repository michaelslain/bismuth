// The daemon views' clock. An unchanged poll writes no data signal, so what depends on the time (an
// age, a due page, a stuck one) reads `now()` and every poll ticks it.
import { createSignal } from 'solid-js'

const [ticks, setTicks] = createSignal(0)

export const tickClock = () => void setTicks(n => n + 1)

/** `Date.now()`, read reactively: the caller runs again at the next tick. */
export function now(): number {
    ticks()
    return Date.now()
}
