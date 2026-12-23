// The one ai turn a command runs on an agent's behalf (`ask`, `find`). The agent wrote part of its text, so
// the turn is held to what the vault hides from that agent (core's `holdTurn`). An agent's sandboxed process
// cannot start another agent program, so there the running app runs the turn, held the same way.
import { resolve } from 'node:path'
import { fail, optionalVault } from './args'
import { askApp } from './http'
import type { TurnHold } from '../../core/src/agentBackends/confinement'
import { agentVaults, cliGateChannel } from '../../core/src/visibilityCliGate'
import { inAgentSandbox } from '../../core/src/visibility'

/** Longer than the longest turn the app runs (askVault.ts), so its own timeout is the one that speaks. */
const APP_TURN_MS = 330_000

/** What the app answered `command` with, or undefined where the turn can start here. Fails in a sandboxed
 *  process the app did not answer. `vault` goes with the request: the app refuses one it does not serve. */
export async function turnThroughApp<T>(
    command: 'ask' | 'find',
    args: string[],
    vault: string,
    body: Record<string, unknown>,
): Promise<T | undefined> {
    if (cliGateChannel() === null || !inAgentSandbox()) return undefined
    const r = await askApp(
        command === 'ask' ? '/ask' : '/find-ai',
        { ...body, vault: resolve(optionalVault(args) ?? vault) },
        APP_TURN_MS,
    )
    if (r && 'value' in r) return r.value as T
    if (r && 'timeout' in r) return fail(`the running app did not answer \`bismuth ${command}\` in time`)
    // 401: an app from before it took such a request
    if (r && 'error' in r && r.error !== 401 && r.message) return fail(`bismuth ${command}: ${r.message}`)
    return fail(
        `Refused: \`bismuth ${command}\` cannot start an ai turn inside this agent's sandbox, and no running Bismuth app answered for it. ` +
            (process.env.BISMUTH_MCP_CHANNEL
                ? 'Use `bismuth search` and read the notes it finds.'
                : 'Run the same command through the `bismuth_cli` tool, or where that is refused too, use `bismuth search` and read the notes it finds.'),
    )
}

/** The hold for a turn a command starts itself, or undefined in the owner's own shell. */
export function agentTurnHold(command: string, args: string[]): TurnHold | undefined {
    const channel = cliGateChannel()
    return channel === null ? undefined : { vaults: agentVaults([command, ...args]), channel }
}
