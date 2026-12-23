// How a chat's sandboxed shell reaches the app that started it. The sandbox keeps the shell from the
// run registry (ownerToken.ts), so the shell is handed the app's address and an agent app key
// instead, and the sandbox's network allow-list names the app's own port and no other. The key
// opens only the routes server/access.ts lists for it, as the chat channel. An agent whose every
// process runs in Bismuth's own sandbox (agentBackends/agentReach.ts) gets a key for asking alone.
import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { agentAppKey, agentAskKey } from './ownerToken'

/** One spelling per folder, so a vault named through a link or with a trailing slash still matches. */
function key(vault: string): string {
    try {
        return realpathSync(vault)
    } catch {
        return resolve(vault)
    }
}

const cores = new Map<string, { port: number; token: string }>()

/** Record the core serving `vault` (server.ts, once its port is bound). */
export function registerAgentAppAccess(vault: string, port: number, token: string): void {
    cores.set(key(vault), { port, token })
}

/** Forget it when that core stops. */
export function unregisterAgentAppAccess(vault: string, port: number): void {
    if (cores.get(key(vault))?.port === port) cores.delete(key(vault))
}

export interface AgentAppAccess {
    /** Environment for the shell: `BISMUTH_API` and `BISMUTH_AGENT_KEY` (cli/src/http.ts). */
    env: Record<string, string>
    /** The sandbox's `network.allowedDomains`: the app's own port on localhost. */
    allowedDomains: string[]
}

/** What a sandboxed chat in `vault` is handed, or undefined when no core in this process serves it. */
export function agentAppAccess(vault: string | undefined): AgentAppAccess | undefined {
    const core = vault ? cores.get(key(vault)) : undefined
    if (!core || !core.token) return undefined
    return {
        env: {
            BISMUTH_API: `http://localhost:${core.port}`,
            BISMUTH_AGENT_KEY: agentAppKey(core.token),
        },
        allowedDomains: [`localhost:${core.port}`],
    }
}

/** What an agent that runs whole inside the sandbox of `vault` needs to ask through the app, or undefined
 *  when no core in this process serves that vault. */
export function agentAskAccess(vault: string): { api: string; key: string; port: number } | undefined {
    const core = cores.get(key(vault))
    if (!core || !core.token) return undefined
    return { api: `http://localhost:${core.port}`, key: agentAskKey(core.token), port: core.port }
}
