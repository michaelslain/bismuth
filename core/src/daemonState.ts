// core/src/daemonState.ts
// Shared low-level readers for the daemon's on-disk state, factored out of
// daemon.ts and daemonGraph.ts so the genuinely identical helpers live in one place.
// Each helper is a pure file read that NEVER throws — missing/malformed input degrades
// to a safe default. (daemon.ts keeps its own name-based, null-returning JSON reader,
// whose error contract differs.)
import { readFileSync } from 'node:fs'
import { readPlainSync } from '@bismuth/memory'
import { join } from 'node:path'
import { parseFrontmatter } from './frontmatter'

/** How long a registered vault may go unseen before registerVaultRoot (daemon.ts) retires it from the
 *  persistent registry. A real-but-abandoned vault used to stay in vaults.json forever, so the
 *  daemon kept booting a full brain (memory + crons + processes) for it and every cron fired
 *  against it right alongside every live vault.
 *
 *  "Unseen" means unseen by ANY of the registry's users, not just by an app launch. Core stamps a
 *  vault on its own boot (registerVaultRoot); the long-running daemon stamps every vault it
 *  actually serves (`refreshVaultsSeen` in daemon/src/lib/registry.ts). Without that second writer
 *  "last seen" would mean "last opened in the app", and a vault whose crons fire hourly but which
 *  the user has not OPENED in a month would be retired out from under them. */
export const VAULT_REGISTRY_TTL_MS = 30 * 24 * 60 * 60 * 1000

/** True when a positive integer pid names a live process. EPERM means it lives and belongs to another
 *  user. */
export function pidAlive(pid: number): boolean {
    if (!Number.isInteger(pid) || pid <= 0) return false
    try {
        process.kill(pid, 0)
        return true
    } catch (e) {
        return (e as NodeJS.ErrnoException).code === 'EPERM'
    }
}

/** True when `<home>/daemon.pid` exists and names a live pid. Shared by daemon.ts's
 *  machine-level `daemonStatus()` and daemonGraph.ts's per-graph liveness check. */
export function isDaemonAlive(home: string): boolean {
    try {
        return pidAlive(
            Number(readFileSync(join(home, 'daemon.pid'), 'utf8').trim()),
        )
    } catch {
        return false
    }
}

/** The object a state file holds, a byte order mark before it left out; null for anything else. */
export function parseJsonObj(text: string): Record<string, unknown> | null {
    try {
        const parsed: unknown = JSON.parse(text.replace(/^\uFEFF/, ''))
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : null
    } catch {
        return null
    }
}

/** Read + JSON-parse a file, returning {} on any failure (missing/malformed). */
export function readJsonObj(path: string): Record<string, unknown> {
    try {
        return parseJsonObj(readPlainSync(path)) ?? {}
    } catch {
        return {}
    }
}

/** Parse a cron/process `*.md`'s frontmatter, returning {} on any failure. */
export function readFrontmatter(path: string): Record<string, unknown> {
    try {
        return parseFrontmatter(readPlainSync(path)).data
    } catch {
        return {}
    }
}

/** `enabled` defaults true; only an explicit `enabled: false` disables. */
export function isEnabled(data: Record<string, unknown>): boolean {
    return data.enabled !== false
}
