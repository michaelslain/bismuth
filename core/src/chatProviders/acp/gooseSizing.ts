// core/src/chatProviders/acp/gooseSizing.ts
// Fit a goose chat on a local model to the model's loaded window before goose spawns: measure
// goose's opening request (gooseMeasure.ts), pick the profile (gooseBudget.ts), and return the
// local-model spawn with that profile's env, or the error to show when even the lean profile
// cannot fit.
import { tmpdir } from 'node:os'
import { bismuthHome, installedBinaryName } from '../../bismuthHome'
import type { Confinement } from '../../agentBackends/confinement'
import type { ResolvedLocal } from '../../agentBackends/localModelProbe'
import { chatInstructions } from '../../chatInstructions'
import { claudeSpawnEnv, whichBinary } from '../../claudeWhich'
import {
    charsToTokens,
    gooseProfileEnv,
    gooseWindowMessage,
    pickGooseProfile,
    type GooseProfile,
} from './gooseBudget'
import { measureGooseOpening } from './gooseMeasure'

export type GooseSizing =
    | { kind: 'ready'; local: ResolvedLocal; profile: GooseProfile | null }
    | { kind: 'too-small'; message: string }

/** What stands in when goose could not be measured: 906 for a one-word message on goose 1.59.1, chat
 *  instructions included, so it is on the safe side. */
const GOOSE_TURN_OPENING_TOKENS = 906

/** Tokens goose opens a one-turn folder with on `local`: its `turn` profile and the chat
 *  instructions. */
export async function gooseTurnOpening(local: ResolvedLocal, cwd: string): Promise<number> {
    const bin = whichBinary('goose')
    const env = { ...(claudeSpawnEnv(process.env, 'chat') as Record<string, string>), ...local.env }
    const own = bin ? await measureGooseOpening(bin, env, 'turn') : null
    return (own ?? GOOSE_TURN_OPENING_TOKENS) + charsToTokens(chatInstructions(cwd, '').length)
}

/**
 * `local` is the resolved local-model spawn; `baseEnv` the env goose spawns with before it;
 * `instructions` the chat instructions the first prompt carries; `mcpBin` the Bismuth MCP server a
 * session adds (null when not installed). A model with no reported window, or a measurement that
 * fails, keeps goose's own defaults. `oneTurn` runs the `turn`
 * profile, whose text was sized to the window beforehand (aiTurn.ts).
 */
export async function sizeGooseChat(o: {
    bin: string
    local: ResolvedLocal
    baseEnv: Record<string, string>
    instructions: string
    mcpBin: string | null
    confinement: Confinement
    oneTurn?: boolean
}): Promise<GooseSizing> {
    const window = o.local.windows[o.local.model]
    const as = (profile: GooseProfile): GooseSizing => ({
        kind: 'ready',
        local: { ...o.local, env: { ...o.local.env, ...gooseProfileEnv(profile) } },
        profile,
    })
    if (o.oneTurn) {
        const turn = as('turn')
        // goose sets no reply limit of its own, and a thinking model can run on until the window is full.
        if (turn.kind === 'ready' && window) turn.local.env.GOOSE_MAX_TOKENS = String(Math.floor(window / 4))
        return turn
    }
    if (!window) return { kind: 'ready', local: o.local, profile: null }
    const env = { ...o.baseEnv, ...o.local.env }
    // The tool schema does not depend on the vault, so one placeholder vault keeps one cache entry.
    const extension = o.mcpBin
        ? `bismuth:BISMUTH_VAULT=${tmpdir()} BISMUTH_CLI=${bismuthHome('bin', installedBinaryName('bismuth'))} ${o.mcpBin}`
        : undefined
    const full = await measureGooseOpening(o.bin, env, 'full', extension, o.confinement)
    if (full === null) return { kind: 'ready', local: o.local, profile: null }
    const extra = charsToTokens(o.instructions.length)
    const fullPick = pickGooseProfile({
        window,
        opening: { full, lean: full },
        extra,
    })
    let pick = fullPick
    if (fullPick.profile === 'lean') {
        const lean = await measureGooseOpening(o.bin, env, 'lean', extension, o.confinement)
        if (lean === null) return { kind: 'ready', local: o.local, profile: null }
        pick = pickGooseProfile({ window, opening: { full, lean }, extra })
    }
    if (!pick.fits)
        return {
            kind: 'too-small',
            message: gooseWindowMessage({ model: o.local.model, window, tokens: pick.tokens }),
        }
    return as(pick.profile)
}
