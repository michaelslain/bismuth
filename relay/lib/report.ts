// Reporting helpers for the Bismuth agent-graph hooks. Each hook reads its payload
// from stdin and posts to the in-app relay (the core server) at CLAUDE_RELAY_URL.
//
// Two invariants: (1) hooks NEVER block or fail the user's session — every error is
// swallowed and we always exit 0 within a tight budget; (2) hooks only act for
// sessions launched from a Bismuth terminal tab, identified by CLAUDE_TERMINAL_ID
// (injected into the pty env by core/src/terminal.ts). The plugin is loaded
// per-session via `claude --plugin-dir <relay>` so it isn't even present outside app
// terminals, but the env gate is a cheap belt-and-suspenders guard.

import { coreHeaders } from './auth.ts'

const BUDGET_MS = 2000

/** Subset of the Claude Code hook stdin payload we consume (see relay-merge-spec). */
export interface HookInput {
    session_id?: string
    cwd?: string
    agent_id?: string
    agent_type?: string
    last_assistant_message?: string
    /** SessionEnd: why the session ended (e.g. "clear", "compact", "logout", "exit"). */
    reason?: string
    /** UserPromptSubmit: the submitted prompt text (used for memory recall). */
    prompt?: string
    /** SessionEnd: path to the session transcript jsonl (used for memory collection). */
    transcript_path?: string
    /** SessionStart: startup | resume | clear | compact. */
    source?: string
    /** PostToolBatch: the batch's tool calls (tool_response is serialized text). */
    tool_calls?: {
        tool_name: string
        tool_input: unknown
        tool_use_id?: string
        tool_response?: unknown
    }[]
    /** PostToolUse: what the tool was asked, and what it says it did (an object for the file tools). */
    tool_input?: Record<string, unknown>
    tool_response?: Record<string, unknown>
    [k: string]: unknown
}

/** The app terminal-tab id, or undefined when not launched from a Bismuth terminal. */
export function terminalId(): string | undefined {
    return process.env.CLAUDE_TERMINAL_ID
}

/** Base URL of this app's core server (set in the pty env by terminal.ts). */
export function relayUrl(): string {
    return process.env.CLAUDE_RELAY_URL || 'http://localhost:4321'
}

/**
 * Workflow-group key for a subagent spawned as part of a workflow orchestration, or
 * undefined for a plain interactive Agent-tool subagent. A workflow orchestration script
 * sets `CLAUDE_WORKFLOW_ID` (preferred, explicit) or runs under a per-workflow job dir
 * `CLAUDE_JOB_DIR` (whose basename is a stable per-workflow key); both are inherited by
 * every subagent the workflow spawns, so they share one key. Undefined → ordinary
 * (non-workflow) subagent, rendered exactly as before. */
export function workflowId(): string | undefined {
    const explicit = process.env.CLAUDE_WORKFLOW_ID?.trim()
    if (explicit) return explicit
    const jobDir = process.env.CLAUDE_JOB_DIR?.trim()
    if (jobDir) {
        const base = jobDir
            .replace(/[/\\]+$/, '')
            .split(/[/\\]/)
            .pop()
        if (base) return base
    }
    return undefined
}

/** This vault's daemon memory dir, or undefined. terminal.ts injects BISMUTH_MEMORY_DIR
 *  only when settings.daemon.enabled — so its presence is the gate for memory recall +
 *  collection (both no-op without it). */
export function memoryDir(): string | undefined {
    return process.env.BISMUTH_MEMORY_DIR
}

/** Parse the hook payload from stdin; {} on empty/invalid input. */
async function readHookInput(): Promise<HookInput> {
    try {
        const text = await Bun.stdin.text()
        return text ? (JSON.parse(text) as HookInput) : {}
    } catch {
        return {}
    }
}

/** POST to a relay endpoint, best-effort: 2s timeout, all errors swallowed. */
export async function postRelay(path: string, body: unknown): Promise<void> {
    try {
        const base = relayUrl().replace(/\/+$/, '')
        await fetch(`${base}${path}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...coreHeaders(base) },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(BUDGET_MS),
        })
    } catch {
        // relay unreachable / slow — never block the session.
    }
}

/**
 * Wrap a hook body: gates on CLAUDE_TERMINAL_ID (no-op outside a Bismuth terminal tab), reads
 * the stdin payload, and runs `fn` so it always exits 0 and never throws past the runtime.
 */
export function hook(
    fn: (input: HookInput, tid: string) => Promise<void>,
): void {
    ;(async () => {
        const tid = terminalId()
        if (!tid) return
        await fn(await readHookInput(), tid)
    })()
        .catch(() => {})
        .finally(() => process.exit(0))
}

/**
 * Register this terminal-tab session as a root node in the agents graph by posting to
 * /relay/session. Used by SessionStart and UserPromptSubmit (the latter doubles as a
 * heartbeat). No-ops when the payload carries no session id.
 */
export async function registerSession(
    input: HookInput,
    tid: string,
): Promise<void> {
    if (!input.session_id) return
    await postRelay('/relay/session', {
        sessionId: input.session_id,
        terminalId: tid,
        cwd: input.cwd ?? '',
    })
}
