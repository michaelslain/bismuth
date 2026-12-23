// The one ai turn a command runs on an agent's behalf (`ask`, `find`). The agent wrote part of its text, so
// the turn is held to what the vault hides from that agent (core's `holdTurn`).
import { fail } from './args'
import type { TurnHold } from '../../core/src/agentBackends/confinement'
import { agentVaults, cliGateChannel } from '../../core/src/visibilityCliGate'
import { inAgentSandbox } from '../../core/src/visibility'

/** The hold for `command`'s turn, or undefined in the owner's own shell. Fails in an agent's sandboxed
 *  shell, where no other agent program can start. */
export function agentTurnHold(command: string, args: string[]): TurnHold | undefined {
    const channel = cliGateChannel()
    if (channel === null) return undefined
    if (inAgentSandbox())
        fail(
            `Refused: \`bismuth ${command}\` cannot start an ai turn inside this agent's sandbox. ` +
                (process.env.BISMUTH_MCP_CHANNEL
                    ? 'Use `bismuth search` and read the notes it finds.'
                    : 'Run the same command through the `bismuth_cli` tool, or where that is refused too, use `bismuth search` and read the notes it finds.'),
        )
    return { vaults: agentVaults([command, ...args]), channel }
}
