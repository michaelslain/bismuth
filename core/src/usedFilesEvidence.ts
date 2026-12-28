// The events behind the brain's most-used files (core/src/usedFiles.ts): the vault files agents opened in the
// vault's chat logs, and the files the vault's backup history shows changing. Desktop only: it reads the agent
// CLI's logs and runs git, so core/src/brain.ts loads it by dynamic import and mobile never reaches it.
import { readdir, stat } from 'node:fs/promises'
import { readPlain } from '@bismuth/memory'
import { realpathSync } from 'node:fs'
import { join } from 'node:path'
import { $ } from 'bun'
import { readDaemonSessionIds } from './daemon'
import { binaryForCompanion } from './fileKinds'
import { samePathText } from './posixPath'
import {
    claudeProjectDirs,
    isChatVisibleTo,
    readChatVisibility,
    resolveChatVisibility,
} from '../../memory/src/chatVisibility'
import type { ChatVisibilityChannel, ChatVisibilityRules } from '../../memory/src/chatVisibility'
import { CRON_PREFIX } from '../../memory/src/transcript'
import { gitEnv } from './backup'
import { isVaultFile, vaultPathsIn, WRITE_TOOLS } from './toolPaths'
import type { UseEvent } from './usedFiles'
import { isDeniedPath } from './visibility'
import type { DenyEntry } from './visibility'

const DAY_MS = 86_400_000

/** The file a path stands for: a companion note `<file>.<ext>.md` is its image, PDF or epub. */
export function useTarget(rel: string): string {
    return binaryForCompanion(rel) ?? rel
}

type Candidate = { path: string; at: number }

/** The paths one session log's tool calls name, with their times, before any check against the vault.
 *  Subagent entries are skipped, a cron session yields nothing, and a write is not a use. */
export function candidatesInLog(jsonl: string, vault: string): Candidate[] {
    const out: Candidate[] = []
    for (const line of jsonl.split('\n')) {
        if (!line) continue
        let e: { type?: string; isSidechain?: boolean; timestamp?: string; message?: { content?: unknown } }
        try {
            e = JSON.parse(line)
        } catch {
            continue
        }
        if (e.isSidechain) continue
        const c = e.message?.content
        if (e.type === 'user') {
            const text = typeof c === 'string' ? c : Array.isArray(c) ? (c.find(b => b?.type === 'text')?.text ?? '') : ''
            if (typeof text === 'string' && text.startsWith(CRON_PREFIX)) return []
            continue
        }
        if (e.type !== 'assistant' || !Array.isArray(c)) continue
        const at = Date.parse(e.timestamp ?? '')
        if (Number.isNaN(at)) continue
        for (const b of c as { type?: string; name?: string; input?: unknown }[]) {
            if (b?.type !== 'tool_use' || WRITE_TOOLS.has(b.name ?? '')) continue
            for (const path of vaultPathsIn(b.input, vault, () => true)) out.push({ path, at })
        }
    }
    return out
}

// One parsed log per file, kept while its size and mtime hold.
const logCache = new Map<string, { size: number; mtime: number; vault: string; found: Candidate[] }>()

async function logCandidates(file: string, vault: string, size: number, mtime: number): Promise<Candidate[]> {
    const hit = logCache.get(file)
    if (hit && hit.size === size && hit.mtime === mtime && hit.vault === vault) return hit.found
    const found = candidatesInLog(await readPlain(file), vault)
    logCache.set(file, { size, mtime, vault, found })
    return found
}

/** Spellings of the vault root a session's cwd may have used. */
function vaultSpellings(vaultDir: string): string[] {
    try {
        return [...new Set([vaultDir, realpathSync(vaultDir)])]
    } catch {
        return [vaultDir]
    }
}

/** Files agents opened in the vault's chats since `since`, from chats `channel` may see. */
async function fetchEvents(
    vaultDir: string,
    opts: { channel: ChatVisibilityChannel; since: number; rules?: ChatVisibilityRules },
): Promise<Candidate[]> {
    let rules = opts.rules
    if (!rules) {
        const read = await readChatVisibility(vaultDir).catch(() => null)
        // An unreadable settings file hides every chat rather than guessing.
        if (!read?.ok) return []
        rules = read.rules
    }
    // The daemon's own sessions run in the vault too; what they read is not the person's use.
    const daemonIds = readDaemonSessionIds(vaultDir)
    const out: Candidate[] = []
    for (const spelling of vaultSpellings(vaultDir)) {
        for (const dir of claudeProjectDirs([spelling])) {
            const names = await readdir(dir).catch(() => [] as string[])
            for (const name of names) {
                if (!name.endsWith('.jsonl')) continue
                const id = name.slice(0, -'.jsonl'.length)
                if (daemonIds.has(id)) continue
                if (!isChatVisibleTo(resolveChatVisibility(id, rules), opts.channel)) continue
                const file = join(dir, name)
                const st = await stat(file).catch(() => null)
                if (!st || st.mtimeMs < opts.since) continue
                const found = await logCandidates(file, spelling, st.size, st.mtimeMs).catch(() => [])
                for (const e of found) if (e.at >= opts.since) out.push(e)
            }
        }
    }
    return out
}

/** Files the vault's backup history shows changing since `since`, one event per commit that touched them. */
async function editEvents(vaultDir: string, since: number): Promise<Candidate[]> {
    try {
        // Without a backup repo of its own, git would answer for a repository the vault sits inside.
        const top = await $`git -C ${vaultDir} rev-parse --show-toplevel`.env(gitEnv()).nothrow().quiet()
        const real = (p: string) => {
            try {
                return realpathSync.native(p)
            } catch {
                return p
            }
        }
        if (top.exitCode !== 0 || !samePathText(real(top.stdout.toString().trim()), real(vaultDir))) return []
        const sinceArg = `--since=@${Math.floor(since / 1000)}`
        const res = await $`git -C ${vaultDir} -c core.quotePath=false log ${sinceArg} --name-only --format=@%ct`
            .env(gitEnv())
            .nothrow()
            .quiet()
        if (res.exitCode !== 0) return []
        const out: Candidate[] = []
        let at = 0
        for (const line of res.stdout.toString().split('\n')) {
            if (line.startsWith('@')) at = Number(line.slice(1)) * 1000
            else if (line && at) out.push({ path: line, at })
        }
        return out
    } catch {
        return []
    }
}

/** The two event sources, chats then edits, each kept to vault files that exist, are not inside a dot folder
 *  and are not denied to the channel; a companion note counts as its file. */
export async function gatherUseEvents(
    vaultDir: string,
    opts: { channel: ChatVisibilityChannel; deny: DenyEntry[]; now: number; days: number; rules?: ChatVisibilityRules },
): Promise<UseEvent[][]> {
    const since = opts.now - opts.days * DAY_MS
    const [fetched, edited] = await Promise.all([
        fetchEvents(vaultDir, { channel: opts.channel, since, ...(opts.rules ? { rules: opts.rules } : {}) }),
        editEvents(vaultDir, since),
    ])
    const ok = new Map<string, boolean>()
    const keep = async (rel: string): Promise<boolean> => {
        const known = ok.get(rel)
        if (known !== undefined) return known
        const allowed =
            isVaultFile(rel) &&
            !rel.split('/').some(s => s.startsWith('.')) &&
            !(opts.deny.length > 0 && isDeniedPath(opts.deny, rel)) &&
            !!(await stat(join(vaultDir, rel)).catch(() => null))?.isFile()
        ok.set(rel, allowed)
        return allowed
    }
    const clean = async (events: Candidate[]): Promise<UseEvent[]> => {
        const out: UseEvent[] = []
        for (const e of events) {
            const path = useTarget(e.path)
            if ((await keep(e.path)) && (path === e.path || (await keep(path)))) out.push({ path, at: e.at })
        }
        return out
    }
    return [await clean(fetched), await clean(edited)]
}
