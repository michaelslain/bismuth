// app/src/chat/chatTurnFooter.ts
// The assistant turn's one muted footer line: `stopped` when the person stopped the reply, then the
// turn count and cost once the turn's `result` lands, joined by the app's `//` separator. A stopped
// reply with no result yet reads `stopped` alone. Empty when there is nothing to say.
import { plural } from '../plural'

export type TurnFooterData = { numTurns: number; costUsd: number | null }

export function turnFooterText(
    stopped: boolean | undefined,
    footer: TurnFooterData | null | undefined,
): string {
    const parts: string[] = []
    if (stopped) parts.push('stopped')
    if (footer) {
        parts.push(plural(footer.numTurns, 'turn'))
        if (footer.costUsd != null) parts.push(`$${footer.costUsd.toFixed(4)}`)
    }
    return parts.join(' // ')
}
