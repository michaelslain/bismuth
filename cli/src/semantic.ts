// Meaning queries for the CLI: the blended `search` (hybridQuery) and `map --around`'s `similar:`
// (semanticNeighbours). A reachable running core for this vault answers; otherwise, when this build
// can run the embedding worker, the query runs in-process.
import { resolve } from 'node:path'
import { fail, flag, optionalVault } from './args'
import { tryCall, usesAgentKey } from './http'
import { readRunRecords, resolveRunRegistryBase } from '../../core/src/runRegistry'
import { workerAvailable } from '../../core/src/memoryEmbed'
import { readEmbeddingsEnabledSync } from '../../core/src/embeddingsSetting'
import {
    DEFAULT_WAIT_MS,
    vaultSemanticNeighbours,
    type SemanticHit,
    type SemanticUnavailable,
} from '../../core/src/vaultEmbed'
import { withoutSettings } from '../../core/src/settingsPlace'
import { cliGateChannel, cliIsAgentHand } from '../../core/src/visibilityCliGate'
import { filterDocuments } from '../../core/src/visibilityFilter'
import { hybridSearch, type HybridResult } from '../../core/src/hybridSearch'
import type { DenyEntry } from '../../core/src/visibility'

/** One semantic hit: a file (note, pdf or drawing with `page`, image by its binary path) or a chat
 *  (`path` is `chat <session-id>`, with `date` and `session`). */
export type SearchHit = Omit<SemanticHit, 'kind'> & {
    kind?: 'note' | 'pdf' | 'image' | 'drawing' | 'chat'
    date?: string
    session?: string
}
export type SemanticResult = SearchHit[] | SemanticUnavailable

/** The running core to ask: an explicit --api / BISMUTH_API / CLAUDE_RELAY_URL, else the core the
 *  run registry lists for this vault. Never the :4321 guess, which may serve another vault. An
 *  explicit base whose port the run registry lists for a DIFFERENT vault (an app terminal for
 *  vault A exports its own core to every command) is ignored for this vault's registry core. */
export function coreFor(args: string[], vault: string): string | undefined {
    const target = optionalVault(args) ?? vault
    const explicit = flag(args, 'api') ?? process.env.BISMUTH_API ?? process.env.CLAUDE_RELAY_URL
    if (explicit) {
        const base = explicit.replace(/\/+$/, '')
        let port = NaN
        try {
            port = Number(new URL(base).port)
        } catch {}
        const rec = Number.isFinite(port) ? readRunRecords().find(r => r.port === port) : undefined
        if (!rec || resolve(rec.vault) === resolve(target)) return base
    }
    return resolveRunRegistryBase(target)
}

const isHits = (v: unknown): v is { hits: SearchHit[] } =>
    !!v && Array.isArray((v as { hits?: unknown }).hits)
const isUnavailable = (v: unknown): v is SemanticUnavailable =>
    !!v && typeof (v as { unavailable?: unknown }).unavailable === 'string'

const NO_WORKER: SemanticUnavailable = {
    unavailable: 'no-worker',
    message:
        'no running Bismuth app answered for this vault, and this build cannot run the embedding model: open the vault in the Bismuth app',
}
const OFF: SemanticUnavailable = {
    unavailable: 'off',
    message: 'embeddings are off: set `embeddings.enabled` to true in the vault .settings',
}
const WARMING: SemanticUnavailable = {
    unavailable: 'warming',
    message: 'the running server did not answer in time',
}

const agentChannel = (): 'chat' | 'daemon' | null => cliGateChannel() as 'chat' | 'daemon' | null

/** Test seam: replaces `workerAvailable` for one call. */
export type SemanticDeps = { workerAvailable?: () => boolean }

/** The notes closest to `around`, what `map --around` lists as similar. Hits are filtered by `deny`
 *  here as well, so an agent never sees a denied note whichever side answered. `timeoutMs` is ONE
 *  budget for the whole call, server attempt and in-process fallback together; without it the server
 *  gets the route's own wait plus a margin. A server that did not answer in time yields `warming`,
 *  never an in-process run: it is likely still loading the model against the same cache. */
export async function semanticNeighbours(
    args: string[],
    vault: string,
    around: string,
    deny: DenyEntry[],
    k: number,
    timeoutMs?: number,
    deps: SemanticDeps = {},
): Promise<SemanticResult> {
    const started = Date.now()
    const base = coreFor(args, vault)
    if (base) {
        // The route only filters by the channel the REQUEST proves, and the CLI's owner token proves
        // "owner", so it returns the unfiltered top k. Ask for k + deny.length, then filter and cut
        // back to k: buildDenyPaths emits one entry per restricted file, so deny.length bounds the
        // notes the filter can remove.
        const r = await tryCall(base, 'POST', '/search/semantic', { around, k: k + deny.length }, timeoutMs ?? DEFAULT_WAIT_MS + 5000)
        if ('timeout' in r) return WARMING
        // A live core that answered with a failure is not an absent one: never load a model here.
        if ('error' in r) return fail(`POST /search/semantic → ${r.error}: ${r.message || 'the running server failed the request'}`)
        if ('value' in r) {
            if (isHits(r.value)) return shownTo(vault, filterDocuments(r.value.hits, deny, h => h.path)).slice(0, k)
            if (isUnavailable(r.value)) return r.value
        }
    }
    if (!readEmbeddingsEnabledSync(vault)) return OFF
    if (!(deps.workerAvailable ?? workerAvailable)()) return NO_WORKER
    const remaining = timeoutMs === undefined ? undefined : timeoutMs - (Date.now() - started)
    if (remaining !== undefined && remaining <= 0)
        return { unavailable: 'warming', message: 'the semantic index did not answer in time' }
    // No core will ever embed this vault for us, so the query builds the index itself.
    const run: Promise<SemanticResult> = vaultSemanticNeighbours(vault, around, { k, deny, waitMs: remaining, build: true })
    let timer: ReturnType<typeof setTimeout> | undefined
    const r = remaining !== undefined
        ? await Promise.race([
              run,
              new Promise<SemanticUnavailable>(res => {
                  timer = setTimeout(
                      () => res({ unavailable: 'warming', message: 'the semantic index did not answer in time' }),
                      remaining,
                  )
              }),
          ])
        : await run
    clearTimeout(timer)
    return !Array.isArray(r) ? r : shownTo(vault, filterDocuments(r, deny, h => h.path))
}

/** The stderr line `bismuth search` prints when the meaning side did not answer. A sandboxed chat
 *  shell the app did not answer is told the way round it: the bismuth_cli MCP tool runs outside the
 *  sandbox. */
export function keywordOnlyLine(reason: string): string {
    const line = `meaning search unavailable (${reason}): keyword results only`
    return reason === 'sandboxed'
        ? `${line}. This chat's sandboxed shell could not reach the app's meaning search; run the same search through the bismuth_cli MCP tool for blended results`
        : line
}

/** The statuses a sandboxed shell's search reads as "the app did not answer it". */
const SANDBOX_NOT_ANSWERED: ReadonlySet<number> = new Set([401, 403, 409, 502, 503, 504])

const isHybrid = (v: unknown): v is HybridResult =>
    !!v && Array.isArray((v as { hits?: unknown }).hits) && typeof (v as { mode?: unknown }).mode === 'string'

/** The hits an AI session may see: without the settings file, whatever its name. */
const shownTo = <T extends { path: string }>(vault: string, hits: T[]): T[] => (cliIsAgentHand() ? withoutSettings(vault, hits, h => h.path) : hits)

/** What `bismuth search <query>` runs: keyword and meaning blended (core's `hybridSearch`). A reachable
 *  running core answers over POST /search/hybrid; otherwise the query runs in-process, which builds
 *  the index itself when the build can host the model. Every way the meaning side can be missing (off,
 *  no worker, warming, a core too slow) yields the keyword list with a `reason`; a core that answers
 *  with an error is not an absent one and fails. Hits are filtered by `deny` here as well, so an agent
 *  never sees a denied note whichever side answered. */
export async function hybridQuery(
    args: string[],
    vault: string,
    query: string,
    deny: DenyEntry[],
    limit: number,
    timeoutMs?: number,
    deps: SemanticDeps = {},
): Promise<HybridResult> {
    const channel = agentChannel() === 'daemon' ? 'daemon' : 'chat'
    const keywordOnly = (reason: string) => hybridSearch(vault, query, { limit, deny, channel, agent: cliIsAgentHand(), keywordOnly: reason })
    const base = coreFor(args, vault)
    // A chat's sandboxed shell holds only the agent app key, which opens this route as the chat
    // channel: the app applies the chat's deny list itself, so the shell names no channel.
    const sandboxed = !!base && usesAgentKey(base)
    if (base) {
        // The CLI's owner token proves "owner", so an agent names its channel and the route applies
        // that deny list to both lists before fusion.
        const agent = sandboxed ? undefined : agentChannel()
        const r = await tryCall(
            base,
            'POST',
            '/search/hybrid',
            // The shell cannot tell which vault the app serves; the app refuses another one.
            sandboxed
                ? { query, limit, vault: resolve(optionalVault(args) ?? vault) }
                : { query, limit, ...(agent ? { agent } : {}), ...(channel === 'daemon' ? { channel } : {}) },
            timeoutMs ?? DEFAULT_WAIT_MS + 5000,
        )
        if ('timeout' in r) return keywordOnly('warming')
        // A sandboxed shell's request is refused by an app from before the key opened this route (401),
        // by an app serving another vault (409), or by the sandbox's proxy (403, 502-504): search as if
        // no app answered. Any other error is the app's own, and fails as it does outside the sandbox.
        if ('error' in r && !(sandboxed && SANDBOX_NOT_ANSWERED.has(r.error)))
            return fail(`POST /search/hybrid → ${r.error}: ${r.message || 'the running server failed the request'}`)
        if ('value' in r && isHybrid(r.value)) {
            return { ...r.value, hits: shownTo(vault, filterDocuments(r.value.hits, deny, h => h.path)) }
        }
    }
    // The app did not answer a sandboxed shell, and the compiled CLI cannot run the model: say why
    // rather than blame a missing worker.
    if (sandboxed && readEmbeddingsEnabledSync(vault) && !(deps.workerAvailable ?? workerAvailable)())
        return keywordOnly('sandboxed')
    return hybridSearch(vault, query, { limit, deny, channel, build: true, waitMs: timeoutMs ?? DEFAULT_WAIT_MS })
}
