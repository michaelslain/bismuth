// app/src/drawing/contactGate.ts
// Which pointer is drawing. Every ink surface takes one contact at a time, so a palm or a second
// finger neither feeds nor ends the stroke of the first.

export function createContactGate() {
    let held: { id: number; surface: { isConnected: boolean } } | null = null
    return {
        /** A pointer came down on `surface`: false while another one is drawing. A holder whose
         *  surface has left the page hears no pointerup, so it gives way. */
        claim(id: number, surface: { isConnected: boolean }): boolean {
            if (held && held.id !== id && held.surface.isConnected) return false
            held = { id, surface }
            return true
        },
        owns: (id: number): boolean => held?.id === id,
        /** The pointer drawing now, null when none is. */
        current: (): number | null => held?.id ?? null,
        release(): void {
            held = null
        },
    }
}
