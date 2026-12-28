// What the inbox page runtime (pages.ts) and the button runtime (buttons.ts) share: a JSON sidecar
// per item whose status says `working`, a trigger file that queues it, one run per item at a time,
// and the boot pass over the runs a dead daemon left `working`.
import { readdir, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { sendMessage, type BotResponse } from './session'
import { trackedSession, type RunStarter } from './runHooks'
import { consumeTrigger, listTriggers } from '../lib/drainTriggers'
import type { VaultContext } from '../lib/config.ts'
import { isOwnFolder } from '../lib/ownFolder.ts'

/** Seams for tests; production passes nothing. */
export type SidecarRuntimeDeps = {
    send?: typeof sendMessage
    owner?: () => Promise<boolean>
    startRecorder?: RunStarter
}

/** Where the sidecars are, and the triggers. */
export type SidecarDirs = { state: string; triggers: string }

/** Whether the daemon may write in both. A folder of triggers that is a link itself is {@link listTriggers}' to take away. */
const isWritable = (ctx: VaultContext, { state, triggers }: SidecarDirs) => [dirname(triggers), state].every(dir => isOwnFolder(ctx, dir))

/** The note on a run that died with the daemon. */
export const INTERRUPTED_NOTE =
    'The daemon stopped before this finished. Check what it changed, then press it again.'

// Keyed by `${ctx.root}::${key}` so two vaults never collide and an overlapping trigger poll never
// double-fires an item already mid-run.
const runKey = (ctx: VaultContext, key: string): string => `${ctx.root}::${key}`

/** Consume each pending trigger and start, in the background, the run `prepare` returns for it. */
export async function drainSidecarTriggers(
    ctx: VaultContext,
    { triggers: triggerDir, state: stateDir }: SidecarDirs,
    running: Set<string>,
    owner: () => Promise<boolean>,
    prepare: (key: string) => Promise<(() => Promise<void>) | undefined>,
): Promise<void> {
    // the triggers wait: what they would run has nowhere to put its outcome
    if (!isWritable(ctx, { triggers: triggerDir, state: stateDir })) return
    for (const key of await listTriggers(triggerDir, owner)) {
        const rk = runKey(ctx, key)
        if (running.has(rk)) {
            await consumeTrigger(triggerDir, key) // already mid-run: nothing more to do
            continue
        }
        // Claimed before the trigger goes, so recoverStranded always sees one or the other.
        running.add(rk)
        let run: (() => Promise<void>) | undefined
        try {
            await consumeTrigger(triggerDir, key)
            run = await prepare(key)
        } finally {
            if (!run) running.delete(rk)
        }
        if (!run) continue
        void run()
            // its outcome could not be written, such as with the state folder behind a link: nothing waits for it
            .catch(err => console.warn(`[${ctx.name}] The outcome of "${key}" was not saved: ${err}`))
            .finally(() => running.delete(rk))
    }
}

/** One approved prompt: an isolated session, logged as a run that records the files it changes.
 *  Its outcome goes to `done` or `failed`, which write the sidecar. */
export async function runSidecarSession(
    ctx: VaultContext,
    run: {
        kind: 'page' | 'button'
        name: string
        prompt: string
        model?: string
        timeoutSecs?: number
    },
    deps: SidecarRuntimeDeps,
    done: (response: BotResponse) => Promise<void>,
    failed: (err: unknown) => Promise<void>,
): Promise<void> {
    const send = deps.send ?? sendMessage
    try {
        const response = await trackedSession(
            ctx,
            { kind: run.kind, name: run.name },
            recorder =>
                send(run.prompt, ctx, {
                    newSession: true,
                    model: run.model,
                    timeoutSecs: run.timeoutSecs,
                    recorder,
                }),
            deps.startRecorder,
        )
        await done(response)
    } catch (err) {
        await failed(err)
    }
}

/**
 * Hand `recover` every item left `working` with no trigger pending and no run in this process: its
 * run died with the previous daemon, and nothing else will move it. Only a sidecar last written
 * before `before` (when this daemon booted) counts: core writes `working` just ahead of the trigger,
 * so a newer one may be a press whose trigger is about to land. A device that is not the owner leaves them: the run may be the owner's, live.
 */
export async function recoverStranded<T extends { status: string }>(
    ctx: VaultContext,
    dirs: SidecarDirs,
    read: (key: string) => T | null,
    running: Set<string>,
    owner: () => Promise<boolean>,
    recover: (key: string, state: T) => Promise<void>,
    before: number = Infinity,
): Promise<void> {
    if (!(await owner())) return
    if (!isWritable(ctx, dirs)) return
    const files = await readdir(dirs.state).catch(() => [] as string[])
    const pending = new Set(await readdir(dirs.triggers).catch(() => []))
    for (const file of files) {
        if (file.startsWith('.') || !file.endsWith('.json')) continue
        const key = file.slice(0, -'.json'.length)
        if (pending.has(key) || running.has(runKey(ctx, key))) continue
        const written = await stat(join(dirs.state, file)).catch(() => null)
        if (!written || written.mtimeMs >= before) continue
        const state = read(key)
        if (state?.status !== 'working') continue
        try {
            await recover(key, state)
        } catch (err) {
            console.warn(
                `[${ctx.name}] Could not recover the interrupted run "${key}": ${err}`,
            )
        }
    }
}
