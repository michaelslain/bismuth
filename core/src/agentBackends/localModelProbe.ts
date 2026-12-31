// core/src/agentBackends/localModelProbe.ts
// The I/O half of the local-model setting: read it from a vault's `.settings`, ask the server which
// models it has, and resolve one backend's spawn. The pure mapping is ./localModel.ts.
import { readSettings } from '../settings'
import { withKeys } from '../settingsKeys'
import { realOr } from '../visibility'
import { can, type BackendId } from './catalog'
import type { LocalServerKind } from './contextWindow'
import { loadOllamaModel, ollamaVision, probeLocalServer } from './contextWindowProbe'
import {
    localSpawnFor,
    parseLocalModel,
    type LocalModel,
    type LocalSpawn,
} from './localModel'

/** The vault's enabled local-model setting, or null (off, absent, malformed, unreadable). */
export async function readLocalModel(
    vault: string,
): Promise<LocalModel | null> {
    try {
        const res = await readSettings(vault)
        const { data, isMissing } = withKeys(vault, res?.data)
        const lm = parseLocalModel(data?.localModel)
        return lm && isMissing(['localModel', 'apiKey']) ? { ...lm, needsKey: true } : lm
    } catch {
        return null
    }
}

/**
 * The model ids the server serves, embedding models dropped (they cannot chat). `[]` on any failure
 * — a down server, a timeout, a body in some other shape — so callers can treat "nothing listed" and
 * "unreachable" alike.
 */
export async function listLocalModels(
    lm: LocalModel,
    timeoutMs = 1500,
): Promise<string[]> {
    const probe = await probeLocalServer(lm.url, lm.apiKey, timeoutMs)
    return (probe?.models ?? []).filter(m => !m.embedding).map(m => m.id)
}

const turnVaults = new Map<string, { vault: string; model?: string }>()

/** Say whose `localModel` a turn in the folder `cwd`, made for that one turn, runs on: the folder has no
 *  settings of its own, and the text it is sent comes from `vault`. `model` is the turn's own, which its
 *  text was sized for: a driver that resolves the folder without a pick gets that one. */
export function setTurnVault(cwd: string, vault: string, model?: string): void {
    // Both names of the folder: once it is deleted it no longer resolves.
    for (const at of [cwd, realOr(cwd)]) turnVaults.set(at, { vault, ...(model ? { model } : {}) })
}

const turnOf = (cwd: string) => turnVaults.get(cwd) ?? turnVaults.get(realOr(cwd))

/** Whether `cwd` is a folder made for one turn ({@link setTurnVault}): it answers from its own text, so on
 *  a local model a driver gives it no tools and leaves the window to that text. */
export const isTurnFolder = (cwd: string): boolean => turnOf(cwd) !== undefined

export type ResolvedLocal = LocalSpawn & {
    lm: LocalModel
    models: string[]
    /** Loaded context window per model id, only for ids the server reported one for. */
    windows: Record<string, number>
    /** Whether a model reads images, per id, only for ids the server says it of. */
    vision: Record<string, boolean>
    kind: LocalServerKind | null
}

export type LocalResolution =
    | { kind: 'off' }
    | { kind: 'ready'; local: ResolvedLocal }
    | { kind: 'unreachable'; url: string; needsKey?: true }

/**
 * Resolve one backend's local-model spawn for a vault, or for a turn's own folder ({@link setTurnVault}). `off` when the setting is disabled or the
 * backend has no local mechanism; `unreachable` when it is on but the server lists no models (down,
 * or nothing loaded) — a driver must surface that, never silently fall back to the CLI's cloud
 * account. The model is the user's header pick (when the server lists it), else the
 * setting's, else the first listed id.
 */
export async function resolveLocalSpawn(
    id: BackendId,
    vault: string,
    requestedModel?: string,
    /** The turn carries images: a model that cannot read them is not loaded. */
    images = false,
): Promise<LocalResolution> {
    if (!can(id, 'localModel')) return { kind: 'off' }
    const turn = turnOf(vault)
    const lm = await readLocalModel(turn?.vault ?? vault)
    if (!lm) return { kind: 'off' }
    const probe = await probeLocalServer(lm.url, lm.apiKey)
    const listed = (probe?.models ?? []).filter(m => !m.embedding)
    const models = listed.map(m => m.id)
    const windows: Record<string, number> = {}
    const vision: Record<string, boolean> = {}
    for (const m of listed) {
        if (m.window) windows[m.id] = m.window
        if (m.vision !== undefined) vision[m.id] = m.vision
    }
    // Every server this targets (LM Studio, Ollama, llama.cpp, vLLM) serves /v1/models, so an empty
    // list means down or nothing loaded — surface it before spawning rather than letting the CLI
    // fail mid-turn with a connection error that never names the setting.
    if (models.length === 0) return { kind: 'unreachable', url: lm.url, ...(lm.needsKey && { needsKey: true }) }
    // opencode's picker values are `local/<id>`; a header pick arrives in that form. A pick the
    // server does not list (a cloud model remembered from before the setting was on, e.g. a resumed
    // Claude chat's "opus") is ignored rather than sent to a server that has never heard of it. The
    // setting's own `model` is trusted as written: LM Studio can JIT-load an id it does not list.
    const requested = (requestedModel || turn?.model)?.replace(/^local\//, '') || ''
    const model =
        (models.includes(requested) && requested) || lm.model || models[0]
    // Ollama lists a model under its tag (`qwen3.5:9b`, `mine:latest`) and serves the bare name too,
    // so a setting that omits `:latest` names the listed `<model>:latest`.
    const listedId = models.includes(model)
        ? model
        : models.includes(`${model}:latest`)
          ? `${model}:latest`
          : null
    if (probe?.kind === 'ollama' && listedId) {
        const sees = await ollamaVision(lm.url, listedId, lm.apiKey)
        if (sees !== undefined) vision[listedId] = sees
    }
    // An Ollama model that is not running reports no window, so the turn would run on the CLI's own
    // default. The turn loads it anyway: load it first and read the window it loaded with.
    if (probe?.kind === 'ollama' && listedId && !windows[listedId] && !(images && vision[listedId] === false)) {
        if (await loadOllamaModel(lm.url, listedId, lm.apiKey)) {
            const after = await probeLocalServer(lm.url, lm.apiKey, 5000)
            const w = after?.models.find(m => m.id === listedId)?.window
            if (w) windows[listedId] = w
        }
    }
    if (listedId && listedId !== model) {
        if (windows[listedId]) windows[model] = windows[listedId]
        if (listedId in vision) vision[model] = vision[listedId]!
    }
    const spawn = localSpawnFor(id, lm, model, models, windows, vision)
    if (!spawn) return { kind: 'off' }
    return {
        kind: 'ready',
        local: {
            ...spawn,
            lm,
            models,
            windows,
            vision,
            kind: probe?.kind ?? null,
        },
    }
}

/** The error a driver shows when the setting is on but the server is down or lists no models. `needsKey`: it may have
 *  refused a request that came without the key. */
export function localUnreachableMessage(url: string, needsKey = false): string {
    if (needsKey)
        return (
            `No model could be listed at ${url}, and no key for that address is kept on this computer. ` +
            'Type the key as localModel.apiKey in .settings, check that the server runs, or turn off localModel.'
        )
    return (
        `No local model server answered at ${url} (or it lists no models). ` +
        'Start LM Studio or Ollama, or turn off localModel in .settings.'
    )
}
