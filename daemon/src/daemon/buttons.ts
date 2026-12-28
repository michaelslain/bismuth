// The ```button prompt-job runtime: runs the daemon job a button press queued. Core
// (core/src/buttons/buttonState.ts) writes `.daemon/buttons/.state/<key>.json` with status
// "working" and a fully composed prompt, then drops `.daemon/buttons/.triggers/<key>`. Same shape
// as pages.ts, through sidecarRun.ts: one isolated session per press, and completion written HERE
// deterministically: the model's output is never a status signal. This module writes
// "done"/"failed" and nothing else.
import { composeBackendRefusalNote } from './session'
import {
    drainSidecarTriggers,
    recoverStranded,
    runSidecarSession,
    INTERRUPTED_NOTE,
    type SidecarRuntimeDeps,
} from './sidecarRun'
import { isOwner } from '../lib/owner'
import type { VaultContext } from '../lib/config.ts'
import { mayWriteIn } from '../lib/ownFolder.ts'
import { BUTTON_STATE, readButtonState, writeButtonState } from '../../../core/src/buttons/buttonSidecar.ts'
import type { ButtonState as StoredState } from '../../../core/src/buttons/buttonTypes.ts'
import { isKeptAstray, isKeptUnknown } from '../../../core/src/keptFolder.ts'

/** A button's sidecar, as written by core/src/buttons/buttonState.ts. Only the fields this
 *  runtime reads/writes are typed; core's ButtonState is the canonical shape. */
export interface ButtonState {
    status: 'working' | 'done' | 'failed'
    host?: string
    label?: string
    prompt?: string
    model?: string
    timeoutSecs?: number
    pressedAt?: string
    completedAt?: string | null
    note?: string | null
}

export type ButtonRuntimeDeps = SidecarRuntimeDeps

const runningButtons = new Set<string>()

const readState = (ctx: VaultContext, key: string) => readButtonState(ctx.root, key) as ButtonState | null

const writeState = async (ctx: VaultContext, key: string, state: ButtonState) =>
    writeButtonState(ctx.root, key, state as StoredState, real => mayWriteIn(ctx, real))

function summarize(text: string): string {
    const trimmed = text.trim()
    return trimmed.length > 500 ? trimmed.slice(0, 500) : trimmed
}

/** Run any pressed button jobs pending for one vault. Called right after processPageTriggers in
 *  cron.ts's processAllTriggers. */
export async function processButtonTriggers(
    ctx: VaultContext,
    deps: ButtonRuntimeDeps = {},
): Promise<void> {
    // the triggers wait until the state of their buttons can be read
    if (isKeptUnknown(ctx.root, BUTTON_STATE)) return
    await drainSidecarTriggers(
        ctx,
        { state: ctx.buttonStateDir, triggers: ctx.buttonTriggerDir },
        runningButtons,
        deps.owner ?? isOwner,
        async key => {
            const state = readState(ctx, key)
            // A missing sidecar, a non-"working" status or a missing prompt means nothing is
            // queued (stale or duplicate trigger).
            if (!state || state.status !== 'working' || !state.prompt) return
            const prompt = state.prompt
            return () => {
                console.log(`[buttons] Firing "${state.label ?? key}" (${ctx.name})`)
                return runSidecarSession(
                    ctx,
                    {
                        kind: 'button',
                        name: state.label ?? key,
                        prompt,
                        model: state.model,
                        timeoutSecs: state.timeoutSecs,
                    },
                    deps,
                    response =>
                        writeState(ctx, key, {
                            ...state,
                            status: 'done',
                            note: composeBackendRefusalNote(
                                summarize(response.result),
                                response.backendRefusal,
                            ).slice(0, 500),
                            completedAt: new Date().toISOString(),
                        }),
                    err =>
                        writeState(ctx, key, {
                            ...state,
                            status: 'failed',
                            note: String(err).slice(0, 500),
                            completedAt: new Date().toISOString(),
                        }),
                )
            }
        },
    )
}

/** Boot pass: a press whose run died with the previous daemon is marked failed. */
export async function recoverInterruptedButtons(
    ctx: VaultContext,
    owner: () => Promise<boolean> = isOwner,
    before?: number,
): Promise<void> {
    if (isKeptAstray(ctx.root, BUTTON_STATE)) return
    await recoverStranded<ButtonState>(
        ctx,
        { state: ctx.buttonStateDir, triggers: ctx.buttonTriggerDir },
        key => readState(ctx, key),
        runningButtons,
        owner,
        (key, state) =>
            writeState(ctx, key, {
                ...state,
                status: 'failed',
                note: INTERRUPTED_NOTE,
                completedAt: new Date().toISOString(),
            }),
        before,
    )
}
