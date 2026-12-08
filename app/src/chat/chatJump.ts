// app/src/chat/chatJump.ts
//
// The pure half of the transcript's "latest" glide (ChatTranscript.tsx): how long it runs, its
// curve, and where the list sits on a given frame. The duration and curve are the motion tokens
// `--dur-pop` and `--ease`, read from the list's computed style.

import { cubicBezier } from '../bases/pageCurl'
import { tokenMs } from '../quickAsk/quickAskLogic'

const EASE_OUT = cubicBezier(0, 0, 0.58, 1)

/** The `--ease` token's computed value (`cubic-bezier(0.22, 1, 0.36, 1)`, `linear`) as an easing
 *  function; anything else eases out. */
export function easeFromCss(value: string): (t: number) => number {
    const m = /cubic-bezier\(([^)]*)\)/.exec(value)
    if (m) {
        const n = m[1].split(',').map(Number)
        if (n.length === 4 && n.every(Number.isFinite))
            return cubicBezier(n[0], n[1], n[2], n[3])
    }
    if (value.trim() === 'linear') return t => Math.min(1, Math.max(0, t))
    return EASE_OUT
}

/** How long the glide runs, in ms: the `--dur-pop` token's computed value (`calc(260ms * 1)`), and
 *  0 (an instant jump) under reduced motion, with `--motion-scale: 0`, or when it cannot be read. */
export function glideMs(token: string, reducedMotion: boolean): number {
    if (reducedMotion) return 0
    return Math.max(0, tokenMs(token, 0))
}

/** The list's scrollTop `elapsed` ms into a glide that started at `from`. `to` is read fresh each
 *  frame (the live tail moves while a reply streams), so the glide lands on wherever the bottom is. */
export function glideTop(
    from: number,
    to: number,
    elapsed: number,
    duration: number,
    ease: (t: number) => number,
): { top: number; done: boolean } {
    if (duration <= 0 || elapsed >= duration) return { top: to, done: true }
    const t = Math.max(0, elapsed / duration)
    return { top: from + (to - from) * ease(t), done: false }
}
