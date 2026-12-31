// Tells the window that what the person is asked about old copies is another than before (serverVersion.ts hears it).
import { createSignal } from 'solid-js'

const [moved, setMoved] = createSignal(0)
export const asksMoved = moved
export const asksMove = (): void => void setMoved(n => n + 1)
