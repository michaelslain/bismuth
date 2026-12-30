// Connects a daemon run's recorder (core/src/daemonRuns/recorder.ts) to the things that run it.
//
// - `recorderHooks` is the Claude Agent SDK side: PreToolUse snapshots before a tool that can write
//   runs, PostToolUse / PostToolUseFailure after. The hooks are passed in the query options, so a
//   subagent's tool calls fire them too (they carry an `agent_id`); every call is keyed by its
//   `tool_use_id`, which is unique across the session and its subagents.
// - `codexItemTracker` is the Codex side: the same start/finish pairs read from `codex exec --json`
//   items, which arrive after the fact, so a tool seen late claims the interval since the previous
//   snapshot.
// - `beginRun` / `trackedSession` are what cron, pages and buttons call: a recorder that never
//   throws and a run's `started` / `finished` activity events carrying `run` and `files`.
//
// Recording never breaks a run: nothing here throws or rejects, whatever the recorder does.

import { join } from 'node:path'
import type { Options as SdkOptions } from '@anthropic-ai/claude-agent-sdk'
import { bringsOthersText } from '../../../core/src/aiLines/othersText.ts'
import {
    startRunRecorder,
    type RunRecorder,
    type ToolTouch,
} from '../../../core/src/daemonRuns/recorder.ts'
import type { RunKind } from '../../../core/src/daemonRuns/types.ts'
import { logActivity } from '../lib/activityLog'
import type { VaultContext } from '../lib/config.ts'
import { isOwnFolder } from '../lib/ownFolder.ts'
import { isOfSession } from './commandOrigin.ts'
import { putBackProcesses } from './leftovers.ts'

export type HooksForQuery = NonNullable<SdkOptions['hooks']>

export type RunStarter = typeof startRunRecorder

const log = (what: string, e: unknown) =>
    console.error(
        `[daemon-runs] ${what}: ${e instanceof Error ? e.message : String(e)}`,
    )

/** Tools that never write a file themselves. A subagent launcher is here too: what the subagent
 *  does goes through the same hooks as its own tool calls. */
const CANNOT_WRITE = new Set([
    'Read',
    'Grep',
    'Glob',
    'LS',
    'NotebookRead',
    'WebFetch',
    'WebSearch',
    'ToolSearch',
    'TodoWrite',
    'BashOutput',
    'TaskOutput',
    'TaskStop',
    'KillShell',
    'ExitPlanMode',
    'AskUserQuestion',
    'Skill',
    'Task',
    'Agent',
    'mcp__bismuth__recall',
])

/** Tools that write exactly one file, and the input key that names it. */
const ONE_FILE: Record<string, string> = {
    Write: 'file_path',
    Edit: 'file_path',
    MultiEdit: 'file_path',
    NotebookEdit: 'notebook_path',
}

/**
 * What a tool call can touch, from its name and input. `null` = it cannot write (nothing to
 * snapshot around). A file tool names its one path; Bash and every MCP tool (and any tool not
 * known) can touch anything, so they give no paths.
 */
export function touchOf(toolName: string, input: unknown): ToolTouch | null {
    if (CANNOT_WRITE.has(toolName)) return null
    const key = ONE_FILE[toolName]
    if (key) {
        const path =
            input && typeof input === 'object'
                ? (input as Record<string, unknown>)[key]
                : undefined
        return typeof path === 'string' && path !== '' ? { paths: [path] } : {}
    }
    return shellTouch((input as { command?: unknown } | null)?.command)
}

/** A shell can touch anything. Its command says only whether the text it brings in is someone else's. */
const shellTouch = (command: unknown): ToolTouch => (bringsOthersText(command) ? { isOthersText: true } : {})

/** A Bash call started with `run_in_background` returns at once and goes on writing. */
function isBackground(toolName: string, input: unknown): boolean {
    return (
        toolName === 'Bash' &&
        !!input &&
        typeof input === 'object' &&
        (input as Record<string, unknown>).run_in_background === true
    )
}

/**
 * The SDK hooks that record a session's tool calls. The before-snapshot of a call is done before
 * the call runs (the hook is awaited). A background Bash call is left open until the session ends:
 * `recorder.finish()` closes it.
 */
export function recorderHooks(recorder: RunRecorder): HooksForQuery {
    const start = async (input: { hook_event_name: string }) => {
        try {
            if (input.hook_event_name !== 'PreToolUse') return {}
            const i = input as unknown as {
                tool_name: string
                tool_input: unknown
                tool_use_id: string
            }
            const touch = touchOf(i.tool_name, i.tool_input)
            if (touch) await recorder.toolStarted(i.tool_use_id, touch)
        } catch (e) {
            log('tool start', e)
        }
        return {}
    }
    const finish =
        (event: 'PostToolUse' | 'PostToolUseFailure') =>
        async (input: { hook_event_name: string }) => {
            try {
                if (input.hook_event_name !== event) return {}
                const i = input as unknown as {
                    tool_name: string
                    tool_input: unknown
                    tool_use_id: string
                }
                const touch = touchOf(i.tool_name, i.tool_input)
                if (!touch) return {}
                // A failed launch started nothing, so only a launch that worked stays open.
                if (event === 'PostToolUse' && isBackground(i.tool_name, i.tool_input))
                    return {}
                await recorder.toolFinished(i.tool_use_id, touch)
            } catch (e) {
                log('tool finish', e)
            }
            return {}
        }
    return {
        PreToolUse: [{ hooks: [start], timeout: 300 }],
        PostToolUse: [{ hooks: [finish('PostToolUse')], timeout: 300 }],
        PostToolUseFailure: [{ hooks: [finish('PostToolUseFailure')], timeout: 300 }],
    }
}

// ── Codex ────────────────────────────────────────────────────────────────────

const isRecord = (v: unknown): v is Record<string, unknown> =>
    typeof v === 'object' && v !== null && !Array.isArray(v)

/** What a `codex exec --json` item can touch; null for the ones that cannot write. */
export function codexTouchOf(item: Record<string, unknown>): ToolTouch | null {
    if (item.type === 'command_execution') return shellTouch(item.command)
    if (item.type === 'mcp_tool_call')
        return item.server === 'bismuth' && item.tool === 'recall' ? null : {}
    if (item.type === 'file_change') {
        const paths: string[] = []
        if (Array.isArray(item.changes))
            for (const c of item.changes)
                if (isRecord(c) && typeof c.path === 'string' && c.path !== '')
                    paths.push(c.path)
        return paths.length > 0 ? { paths } : {}
    }
    return null
}

export type CodexItemTracker = {
    /** One parsed NDJSON event. `completedHere` holds the ids of items whose `item.completed` is
     *  already read (the same chunk): their start is late, the tool has already run. Never rejects. */
    handle(ev: unknown, completedHere?: ReadonlySet<string>): Promise<void>
}

/**
 * Map Codex items to recorder calls. `command_execution` and `mcp_tool_call` start at
 * `item.started` and finish at `item.completed`; `file_change` is only ever reported once done, so
 * it finishes with its paths and no start. A start that arrives after its item completed is not
 * taken: the finish stands in, so the previous snapshot is the item's before.
 */
export function codexItemTracker(recorder: RunRecorder): CodexItemTracker {
    return {
        async handle(ev, completedHere) {
            try {
                if (!isRecord(ev) || !isRecord(ev.item)) return
                const item = ev.item
                const id = typeof item.id === 'string' ? item.id : undefined
                if (!id) return
                const touch = codexTouchOf(item)
                if (!touch) return
                if (ev.type === 'item.started') {
                    if (item.type === 'file_change' || completedHere?.has(id)) return
                    await recorder.toolStarted(id, touch)
                } else if (ev.type === 'item.completed') {
                    await recorder.toolFinished(id, touch)
                }
            } catch (e) {
                log('codex item', e)
            }
        },
    }
}

// ── Runs ─────────────────────────────────────────────────────────────────────

export type RunHandle = {
    /** Absent when no recorder could be started. */
    id: string | undefined
    /** Never throws or rejects. Undefined when no recorder started. */
    recorder: RunRecorder | undefined
    /** Writes the final record; at most once. Undefined when it could not be written. */
    finish(): Promise<{ run: string; files: number } | undefined>
}

/** Start recording a run in the vault of `ctx`. Every failure, now or on any later call, is logged and swallowed. */
export async function beginRun(
    ctx: VaultContext,
    opts: { kind: RunKind; name: string },
    start: RunStarter = startRunRecorder,
): Promise<RunHandle> {
    const vault = ctx.root
    const unrecorded: RunHandle = { id: undefined, recorder: undefined, finish: async () => undefined }
    let inner: RunRecorder
    try {
        // the records are kept there
        if (![ctx.logsDir, join(ctx.logsDir, 'runs'), join(ctx.daemonDir, 'state'), join(ctx.daemonDir, 'state/recording')].every(dir => isOwnFolder(ctx, dir))) return unrecorded
        const since = Date.now()
        inner = await start(vault, { ...opts, isOfSession: writer => isOfSession(writer, { since }) })
    } catch (e) {
        log('start', e)
        return unrecorded
    }
    const quiet = async (what: string, call: () => Promise<unknown>) => {
        try {
            await call()
        } catch (e) {
            log(what, e)
        }
    }
    const recorder: RunRecorder = {
        id: inner.id,
        toolStarted: (key, t) => quiet('tool start', () => inner.toolStarted(key, t)),
        toolFinished: (key, t) => quiet('tool finish', () => inner.toolFinished(key, t)),
        finish: async () => {
            try {
                return await inner.finish()
            } catch (e) {
                log('finish', e)
                return undefined
            }
        },
    }
    let done: ReturnType<RunRecorder['finish']> | undefined
    return {
        id: inner.id,
        recorder,
        finish: () => (done ??= recorder.finish()),
    }
}

/** The `run` / `files` fields of a run's `finished` event: files only when it changed any. */
export function runFields(
    result: { run: string; files: number } | undefined,
): { run?: string; files?: number } {
    if (!result) return {}
    return result.files > 0
        ? { run: result.run, files: result.files }
        : { run: result.run }
}

/**
 * One approved page action or one pressed button: a run of its own. Logs `started` and `finished`
 * (outcome, duration, `run`, `files`) around `session`, which receives the recorder to hand to
 * sendMessage. The recorder is finished after the session ends, on success and failure alike,
 * before the `finished` event is logged. A throw from `session` is logged as a failed run and
 * rethrown for the caller's own handling.
 */
export async function trackedSession<R>(
    ctx: VaultContext,
    opts: { kind: 'page' | 'button'; name: string },
    session: (recorder: RunRecorder | undefined) => Promise<R>,
    start: RunStarter = startRunRecorder,
): Promise<R> {
    // what a run that goes on did to a process is put back during this one, which would then list it as a change
    putBackProcesses(ctx.root)
    const run = await beginRun(ctx, opts, start)
    const startedAt = Date.now()
    await logActivity(ctx, {
        kind: opts.kind,
        name: opts.name,
        event: 'started',
        ...(run.id ? { run: run.id } : {}),
    })
    let outcome: 'success' | 'failed' = 'success'
    let detail: string | undefined
    try {
        return await session(run.recorder)
    } catch (err) {
        outcome = 'failed'
        detail = (err instanceof Error ? err.message : String(err)).slice(0, 300)
        throw err
    } finally {
        const fin = await run.finish()
        await logActivity(ctx, {
            kind: opts.kind,
            name: opts.name,
            event: 'finished',
            outcome,
            durationMs: Date.now() - startedAt,
            ...(detail ? { detail } : {}),
            ...runFields(fin),
        })
    }
}
