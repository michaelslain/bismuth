// app/src/chat/skillWaveGeometry.ts — where a sent skill's wave starts and how far it travels. Pure.

export type Box = { left: number; top: number; width: number; height: number }

/** The wave's centre (the skill token's centre, in the host's own coordinates), the radius that
 *  reaches the host's farthest corner from it, so the ring leaves the whole page, and `start`, the
 *  scale at which the ring is exactly as wide as the token, so the wave visibly leaves the text. */
export function skillWaveGeometry(
    token: Box,
    host: Box,
): { x: number; y: number; radius: number; start: number } {
    const x = token.left + token.width / 2 - host.left
    const y = token.top + token.height / 2 - host.top
    const dx = Math.max(x, host.width - x)
    const dy = Math.max(y, host.height - y)
    const radius = Math.ceil(Math.hypot(dx, dy))
    // The ring's first frame hugs the token: a circle as wide as the command text.
    const start = radius > 0 ? Math.min(1, token.width / 2 / radius) : 1
    return { x, y, radius, start }
}
