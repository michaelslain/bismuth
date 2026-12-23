// The per-session memory tools (remember / recall / forget), exposed by the Bismuth MCP
// server ONLY when the daemon is enabled for this vault. They delegate to the shared
// @bismuth/memory graph, so these tools, the daemon writer, and the relay collect-hook all
// read/write ONE note format against <vault>/.daemon/memory.
import { join, resolve } from 'node:path'
import { findVaultRoot } from '../../core/src/findVaultRoot'
import { readDaemonEnabledSync } from '../../core/src/settings'
import {
    writeNote,
    deleteNote,
    readNote,
    queryAnyWordFallback,
    parseQuery,
    orderMatches,
    budgetNotes,
    memoryNotePath,
    parseNoteRef,
    todayISO,
    type NoteType,
    type MemoryNote,
} from '@bismuth/memory'

/** The refusal text for the memory tools when the daemon is not enabled for the vault — shared by the
 *  MCP server and the `bismuth memory` CLI so both say the same thing. */
export const MEMORY_UNAVAILABLE =
    'Memory is unavailable — the daemon is not enabled for this vault.'

/**
 * Resolve the active vault root when BISMUTH_MEMORY_DIR isn't already set: BISMUTH_VAULT
 * (set explicitly by, e.g., the daemon's own session wiring) if present, else walk up from
 * the current working directory looking for a `.settings` file. Exported so daemon.ts's
 * daemonVaultRoot() shares the exact same resolution — same gate, same vault (daemonEnabled()
 * is defined as memoryDir() != null).
 */
export function resolveVaultRoot(): string | null {
    if (process.env.BISMUTH_VAULT) return resolve(process.env.BISMUTH_VAULT)
    return findVaultRoot(process.cwd())
}

/**
 * The active vault's memory dir, or null when the daemon is disabled / not a Bismuth session.
 *
 * BISMUTH_MEMORY_DIR, when already set, is trusted as-is — a trusted caller
 * (core/src/terminal.ts for an in-app terminal tab, or the daemon's own session wiring)
 * already checked daemon.enabled before setting it. Otherwise we resolve the vault ourselves
 * (resolveVaultRoot: BISMUTH_VAULT, else the cwd walked up to a `.settings` file) and check
 * THAT vault's own `.settings` directly. This fallback is what makes the memory tools work for
 * the machine-wide MCP install (`claude mcp add -s user`, which every interactive Claude
 * session on the machine gets, per bismuthInstall.ts): a session started from a plain
 * terminal/IDE with cwd inside a daemon-enabled vault never had BISMUTH_MEMORY_DIR injected by
 * anything — only Bismuth's own embedded terminal tabs and the daemon's own sessions do that —
 * so without this fallback the memory tools could never appear outside those two paths even
 * though the daemon IS enabled for the vault the user is actually working in.
 */
export function memoryDir(): string | null {
    if (process.env.BISMUTH_MEMORY_DIR) return process.env.BISMUTH_MEMORY_DIR
    const vault = resolveVaultRoot()
    return vault ? memoryDirFor(vault) : null
}

/**
 * A given vault's memory dir — `<vault>/.daemon/memory` when THAT vault's `.settings` has
 * `daemon.enabled: true`, else null. The vault-explicit half of memoryDir(), shared with the
 * `bismuth memory` CLI group so a `--vault` flag and the MCP gate agree on what "enabled" means.
 */
export function memoryDirFor(vault: string): string | null {
    return readDaemonEnabledSync(vault) ? join(vault, '.daemon', 'memory') : null
}

/** Who is calling a memory write. `null`/`undefined` = the owner (no restriction). */
export type MemoryCallOpts = { channel?: 'chat' | 'daemon' | null }

export const MEMORY_NOTE_REFUSED =
    'refused: that memory note is not visible to this agent'

/** Throw when `channel` may not see a note whose frontmatter carries `visibility`. */
function assertNoteVisible(
    visibility: 'chat-only' | 'hidden' | undefined,
    channel: MemoryCallOpts['channel'],
): void {
    if (!channel || !visibility) return
    if (visibility === 'hidden' || channel === 'daemon')
        throw new Error(MEMORY_NOTE_REFUSED)
}

export async function remember(
    args: {
        name: string
        type?: string
        tags?: string[]
        content: string
        folder?: string
        description?: string
    },
    dir: string,
    opts?: MemoryCallOpts,
): Promise<{ ok: true; name: string }> {
    // The MCP server does not enforce a tool's input schema, and this call overwrites a note.
    if (typeof args.name !== 'string' || typeof args.content !== 'string')
        throw new Error('remember needs `name` and `content` as text')
    if (args.tags !== undefined && !(Array.isArray(args.tags) && args.tags.every(t => typeof t === 'string')))
        throw new Error('remember needs `tags` as a list of text')
    const folder = args.folder || undefined
    const date = todayISO()
    // Preserve an existing note's type/created/visibility when overwriting. Dropping `visibility`
    // here silently un-hid a hidden note; an agent may not overwrite a note it cannot see at all.
    const existing = await readNote(args.name, dir, folder)
    assertNoteVisible(existing?.frontmatter.visibility, opts?.channel)
    // Like type/visibility, an overwrite without a description keeps the existing one.
    const description = args.description?.trim() || existing?.frontmatter.description
    await writeNote(
        args.name,
        {
            type:
                (args.type as NoteType) ?? existing?.frontmatter.type ?? 'fact',
            tags: args.tags ?? existing?.frontmatter.tags ?? [],
            created: existing?.frontmatter.created ?? date,
            updated: date,
            ...(description ? { description } : {}),
            ...(existing?.frontmatter.visibility
                ? { visibility: existing.frontmatter.visibility }
                : {}),
        },
        args.content,
        dir,
        folder,
    )
    return { ok: true, name: folder ? `${folder}/${args.name}` : args.name }
}

/** What a recall says when matches were left out of both the whole notes and the pointers. */
const RECALL_NARROW_HINT =
    'more notes matched than fit one result; narrow the query: fewer words, a `tag:` or `type:` filter, or the note\'s exact name; to go through every note, list the folder the `path`s are in'

/** What an empty recall says: memory holds distilled facts, so a note in the vault is found by search. */
const RECALL_EMPTY_HINT =
    'recall searches the memory graph only; to find notes in the vault, run `bismuth search "<words>"` (keyword and meaning ranking)'

export async function recall(
    args: { query: string; folder?: string },
    dir: string,
    /** Drops notes the caller may not see (by folder-prefixed name) before anything is counted. */
    visible: (name: string) => boolean = () => true,
): Promise<{
    ok: true
    count: number
    /** Present when no note held every word and these hold at least one of them. */
    matched?: 'any word'
    /** Matches neither returned whole nor listed in `more`. */
    omitted: number
    /** Present when nothing matched (recall reads memory only, not the vault's notes), or when
     *  matches were omitted (narrow the query). */
    hint?: string
    notes: MemoryNote[]
    more: { name: string; type: string; description: string; path: string }[]
}> {
    const { notes: results, anyWord } = await queryAnyWordFallback(args.query, dir, args.folder || undefined, n => visible(n.name))
    // Best matches whole, the rest as pointers, so a broad query fits one tool result.
    const ordered = orderMatches(results, parseQuery(args.query).keywords)
    const pathOf = (name: string) => {
        const ref = parseNoteRef(name)
        return memoryNotePath(ref.name, dir, ref.folder)
    }
    const { notes, more, omitted } = budgetNotes(ordered, undefined, { pathOf })
    return {
        ok: true,
        count: results.length,
        ...(anyWord ? { matched: 'any word' as const } : {}),
        omitted,
        ...(results.length === 0
            ? { hint: RECALL_EMPTY_HINT }
            : omitted > 0
              ? { hint: RECALL_NARROW_HINT }
              : {}),
        notes,
        more: more.map(p => ({ ...p, path: pathOf(p.name) })),
    }
}

export async function forget(
    args: { name: string },
    dir: string,
    opts?: MemoryCallOpts,
): Promise<{ ok: boolean; name: string }> {
    const ref = parseNoteRef(args.name)
    const existing = await readNote(ref.name, dir, ref.folder)
    assertNoteVisible(existing?.frontmatter.visibility, opts?.channel)
    const deleted = await deleteNote(ref.name, dir, ref.folder)
    return { ok: deleted, name: args.name }
}
