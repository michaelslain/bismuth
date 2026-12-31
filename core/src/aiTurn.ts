// core/src/aiTurn.ts
// What one ai feature turn runs on, decided once for every feature that asks a chat backend for a single
// answer (headlessTurn.ts): the backend, the model, whether that is the vault's `localModel`, how much
// text and how many images a turn holds, and how many turns run at once. A cloud turn is bounded by
// each feature's own limit alone. A turn on the local model is also bounded by the context window that
// model is loaded with, runs one at a time, and is refused before it starts when the server is down,
// the window is too small, or the turn carries an image the model cannot read.
import { statSync } from 'node:fs'
import { cpus, freemem, homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import {
    AUTO_ORDER,
    AUTO_PROVIDER,
    BACKENDS,
    can,
    isBackendId,
    resolveBackendId,
    type BackendId,
} from './agentBackends/catalog'
import { loadLmStudioModel } from './agentBackends/contextWindowProbe'
import { LOCAL_PROVIDER_ID } from './agentBackends/localModel'
import { localUnreachableMessage, readLocalModel, resolveLocalSpawn, type ResolvedLocal } from './agentBackends/localModelProbe'
import { CLAUDE_TURN_OPENING_TOKENS } from './chatProviders/claudeBudget'
import { codexTurnOpening } from './chatProviders/codex/codexBudget'
import type { HeadlessTurn } from './chatProviders/headlessTurn'
import { CHARS_PER_TOKEN, OPENCODE_TURN_OPENING_TOKENS, opencodeUsable } from './chatProviders/opencode/opencodeBudget'
import { contextOverflowMessage } from './chatProviders/opencode/opencodeOverflow'
import { AppError } from './error'
import { installedBackendIds } from './freeAgent'

export type AiTarget = { provider: string; model?: string }

export type AiEngine = {
    backend: BackendId
    /** The model a turn is given; absent runs the backend's (or the local setting's) own. */
    model?: string
    /** The local model a turn runs on, null on a cloud account. */
    local: { model: string; window: number | null } | null
    /** Tokens of text and images one turn holds beside the agent's own opening and the reply; null when
     *  nothing but the feature's own limit bounds it. */
    room: number | null
    /** Tokens kept for one turn's reply; null like `room`. */
    reply: number | null
    /** Turns run at once. */
    atOnce: number
}

export type AiDeps = {
    installed?: () => readonly string[]
    resolveLocal?: typeof resolveLocalSpawn
    runTurn?: (turn: HeadlessTurn) => Promise<string>
}

/** The share of a loaded window kept for the reply: what a small-window claude chat caps its reply at
 *  (claudeOutputEnv) and codex leaves above its compaction line (codexCompactLimit). */
const REPLY_SHARE = 0.25

/** Memory one headless backend process holds while it runs. */
const TURN_PROCESS_BYTES = 400 * 1024 * 1024

/** Turns run at once on a cloud account: one backend process each, bounded by free cores and memory. */
export function turnConcurrency(): number {
    const byCpu = Math.max(1, Math.floor(cpus().length / 2))
    const byMem = Math.max(1, Math.floor(freemem() / TURN_PROCESS_BYTES))
    return Math.min(byCpu, byMem)
}

/** The backend a target names: an explicit id wins; `auto` follows the chat provider setting;
 *  unset or itself `auto`, that is the first installed backend. */
export function resolveAiBackend(
    target: AiTarget,
    chatProvider: unknown,
    installed: () => readonly string[],
): BackendId {
    if (isBackendId(target.provider)) return target.provider
    return resolveBackendId(
        target.provider === AUTO_PROVIDER ? undefined : target.provider,
        // settings are sparse: a vault that never set chat.provider reads as undefined here
        chatProvider ?? AUTO_PROVIDER,
        installed,
    )
}

/** The size of the user's own AGENTS.md, which codex sends with every turn; an override file stands in
 *  for it. */
function codexAgentsBytes(): number {
    const home = process.env.CODEX_HOME || join(homedir(), '.codex')
    for (const name of ['AGENTS.override.md', 'AGENTS.md']) {
        const size = statSync(join(home, name), { throwIfNoEntry: false })?.size
        if (size) return size
    }
    return 0
}

/** Tokens `id` opens a one-turn folder (`isTurnFolder`) with on a local model: no tools, a short prompt. */
async function openingTokens(id: BackendId, local: ResolvedLocal): Promise<number> {
    if (id === 'claude') return CLAUDE_TURN_OPENING_TOKENS
    if (id === 'codex') return codexTurnOpening(codexAgentsBytes())
    if (id === 'opencode') return OPENCODE_TURN_OPENING_TOKENS
    if (id === 'goose') return (await import('./chatProviders/acp/gooseSizing')).gooseTurnOpening(local, tmpdir())
    return 0
}

/** What a turn on `id` holds in a window of `window` tokens beside an opening of `opening`. Pure. */
export function turnRoom(id: BackendId, window: number, opening: number): number {
    const prompt = Math.floor(window * (1 - REPLY_SHARE))
    return (id === 'opencode' ? Math.min(prompt, opencodeUsable(window)) : prompt) - opening
}

type EngineRequest = {
    /** The vault the text or image comes from: its `localModel` is the one that counts. */
    vault: string
    /** A backend id, or `auto` for the chat provider. */
    provider?: string
    chatProvider?: unknown
    /** The feature's model, or the one it picks for the backend. */
    model?: string | ((backend: string) => string | undefined)
    /** The turn carries images. */
    images?: boolean
}

/** The backend one feature's turns run on, known without asking the local server. Throws
 *  `AI_UNAVAILABLE` when it is not installed. */
export function engineBackend(req: Pick<EngineRequest, 'provider' | 'chatProvider'>, deps: AiDeps = {}): BackendId {
    const installed = deps.installed ?? (() => installedBackendIds())
    const id = resolveAiBackend({ provider: req.provider ?? AUTO_PROVIDER }, req.chatProvider, installed)
    if (!installed().includes(id)) throw new AppError('AI_UNAVAILABLE', `${BACKENDS[id].label} is not installed on this machine`, 503)
    return id
}

/** What one feature's turns run on. Throws `AI_UNAVAILABLE` when they cannot run at all. */
export async function aiEngine(req: EngineRequest, deps: AiDeps = {}): Promise<AiEngine> {
    const id = engineBackend(req, deps)
    if (req.images && !can(id, 'images')) throw new AppError('AI_UNAVAILABLE', `${BACKENDS[id].label} cannot read images`, 503)
    const model = (typeof req.model === 'function' ? req.model(id) : req.model) || undefined
    const resolve = deps.resolveLocal ?? resolveLocalSpawn
    let found = await resolve(id, req.vault, model, req.images)
    if (found.kind === 'off') return { backend: id, ...(model ? { model } : {}), local: null, room: null, reply: null, atOnce: turnConcurrency() }
    if (found.kind === 'unreachable') throw new AppError('AI_UNAVAILABLE', localUnreachableMessage(found.url, found.needsKey), 503)
    let { local } = found
    const refuseBlind = () => {
        if (req.images && local.vision[local.model] === false)
            throw new AppError(
                'AI_UNAVAILABLE',
                `${local.model}, your local model, cannot read images. Pick one that can in localModel.model, or turn off localModel in .settings.`,
                503,
            )
    }
    // Before anything is loaded: LM Studio says it of a model that is not loaded too.
    refuseBlind()
    // LM Studio reports a window only for a loaded model, and the turn would load it anyway.
    if (local.kind === 'lmstudio' && !local.windows[local.model] && (await loadLmStudioModel(local.lm.url, local.model, local.lm.apiKey))) {
        found = await resolve(id, req.vault, model, req.images)
        if (found.kind === 'ready') local = found.local
        refuseBlind()
    }
    const name = local.model
    const window = local.windows[name] ?? null
    const room = window === null ? null : turnRoom(id, window, await openingTokens(id, local))
    if (room !== null && room <= 0) throw tooSmall(local, window)
    // A model the server does not list is a cloud one: the turn runs on the setting's own.
    const asked = model?.replace(new RegExp(`^${LOCAL_PROVIDER_ID}/`), '')
    const picked = asked && local.models.includes(asked) ? (id === 'opencode' ? `${LOCAL_PROVIDER_ID}/${asked}` : asked) : undefined
    return {
        backend: id,
        ...(picked ? { model: picked } : {}),
        local: { model: name, window },
        room,
        reply: window === null ? null : Math.floor(window * REPLY_SHARE),
        // Turns sent together share one model on this machine, and on some servers one window.
        atOnce: 1,
    }
}

const tooSmall = (local: Pick<ResolvedLocal, 'model' | 'kind'>, window: number | null) =>
    new AppError('AI_UNAVAILABLE', contextOverflowMessage({ model: local.model, window, kind: local.kind }), 503)

/** The local engine for a feature that runs on Claude Haiku otherwise; null when `localModel` is off. It
 *  is the chat provider's backend when that can run a local model, else the first installed one that can. */
export async function localEngine(req: { vault: string; images?: boolean }, deps: AiDeps = {}): Promise<AiEngine | null> {
    if (!(await readLocalModel(req.vault))) return null
    const { chatProviderOf } = await import('./chatProviderSetting')
    const installed = deps.installed ?? (() => installedBackendIds())
    const chat = resolveAiBackend({ provider: AUTO_PROVIDER }, await chatProviderOf(req.vault), installed)
    const here = installed()
    const id = [chat, ...AUTO_ORDER].find(b => can(b, 'localModel') && here.includes(b))
    if (!id) throw new AppError('AI_UNAVAILABLE', 'no agent that can run your local model is installed on this machine', 503)
    return aiEngine({ ...req, provider: id }, deps)
}

/** The fields of a turn that say what it runs on. */
export function turnOn(engine: AiEngine, vault: string): Pick<HeadlessTurn, 'backend' | 'vault' | 'model' | 'think'> {
    return {
        backend: engine.backend,
        vault,
        ...(engine.model ? { model: engine.model } : {}),
        // A local model's thinking comes out of the room kept for the reply.
        ...(engine.local ? { think: false } : {}),
    }
}

/** How much text one turn takes, in the unit `size` counts. */
export type TextBudget = {
    max: number
    size: (text: string) => number
    /** The longest start of `text` no larger than `max`. */
    cut: (text: string, max: number) => string
}

/** A budget of `max` characters. */
export const charBudget = (max: number): TextBudget => ({ max, size: t => t.length, cut: (t, n) => t.slice(0, Math.max(0, n)) })

const bytes = (t: string) => Buffer.byteLength(t)

/** What a turn may carry beside its `fixed` text (the prompt around the notes): at most `most`
 *  characters, and on a local model no more than its room. That room is counted in UTF-8 bytes, because
 *  CHARS_PER_TOKEN is measured on English text and other scripts take more tokens for each character. */
export function textBudget(engine: AiEngine, most: number, fixed: string): TextBudget {
    if (engine.room === null) return charBudget(most)
    const max = Math.floor(engine.room * CHARS_PER_TOKEN) - bytes(fixed)
    if (max <= 0) throw tooSmall({ model: engine.local!.model, kind: null }, engine.local!.window)
    return {
        max: Math.min(most, max),
        size: bytes,
        cut: (t, n) => {
            if (bytes(t) <= n) return t
            // A character split by the cut decodes to U+FFFD.
            return Buffer.from(t).subarray(0, Math.max(0, n)).toString('utf8').replace(/\uFFFD+$/, '')
        },
    }
}

/** Items packed into turns in order: at most `most` items and `budget.max` of text each. An item larger
 *  than a turn goes alone. Pure. */
export function packTurns<T>(items: T[], budget: TextBudget, most: number, textOf: (item: T) => string): T[][] {
    const turns: T[][] = []
    let cur: T[] = []
    let used = 0
    for (const item of items) {
        const len = Math.min(budget.size(textOf(item)), budget.max)
        if (cur.length && (used + len > budget.max || cur.length >= most)) {
            turns.push(cur)
            cur = []
            used = 0
        }
        cur.push(item)
        used += len
    }
    if (cur.length) turns.push(cur)
    return turns
}

/** Most items one turn answers for when each takes about `tokens` of reply. */
export const mostFor = (engine: AiEngine, most: number, tokens: number): number =>
    engine.reply === null ? most : Math.max(1, Math.min(most, Math.floor(engine.reply / tokens)))
