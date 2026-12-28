// The per-session memory tools (remember / recall / forget), exposed by the Bismuth MCP
// server ONLY when the daemon is enabled for this vault. They delegate to the shared
// @bismuth/memory graph, so these tools, the daemon writer, and the relay collect-hook all
// read/write ONE note format against <vault>/.daemon/memory.
import { mkdir, realpath } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { findVaultRoot } from '../../core/src/findVaultRoot'
import { readDaemonEnabledSync } from '../../core/src/settings'
import { holdNote } from '../../core/src/noteWriteLock'
import { checkOutsideWrite } from '../../core/src/outsideWrite'
import { closedLinks } from '../../core/src/visibilityCliGate'
import { agentMemoryDirAllowed } from '../../core/src/visibilityFilter'
import {
    listNotes,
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
 * the current working directory looking for a `.settings` file. Exported so the CLI's memory and
 * history commands share the exact same resolution.
 */
export function resolveVaultRoot(): string | null {
    if (process.env.BISMUTH_VAULT) return resolve(process.env.BISMUTH_VAULT)
    return findVaultRoot(process.cwd())
}

/** `dir` as the vault itself names it when it is the memory graph of `vault`, which may be a link. By the place that
 *  link leads to, a write would pass for one that has nothing to do with the vault, and leave it unasked. */
export function asMemoryOf(vault: string | null, dir: string): string {
    return vault && agentMemoryDirAllowed(vault, dir) ? join(vault, '.daemon', 'memory') : dir
}

/**
 * The active vault's memory dir, or null when the daemon is disabled / not a Bismuth session.
 *
 * BISMUTH_MEMORY_DIR, when already set, is trusted — a trusted caller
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
    const vault = resolveVaultRoot()
    if (process.env.BISMUTH_MEMORY_DIR) return asMemoryOf(vault, process.env.BISMUTH_MEMORY_DIR)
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

/** What `remember` does with a note that is already there. */
export const REMEMBER_MODES = ['append', 'replace'] as const
export type RememberMode = (typeof REMEMBER_MODES)[number]

/** The refusal for a `remember` on an existing note that does not say what becomes of its text. */
const modeNeeded = (name: string) =>
    `a memory note named "${name}" already exists, so nothing was written: pass mode "append" to keep its text and add this under it, or mode "replace" to put this in place of all its text (recall it first)`

/** The vault `dir` is the memory graph of, by its place in it; null for a graph kept anywhere else. */
function vaultOf(dir: string): string | null {
    const vault = resolve(dir, '..', '..')
    return dir === join(vault, '.daemon', 'memory') ? vault : null
}

/** Run `work` as the only writer of the note at `path` in the graph at `dir`. The lock belongs to the
 *  folder on the disk, so two spellings of it (a symlink, `--memory`) wait for each other. A graph
 *  linked into a vault from elsewhere takes the vault's lock too, the one the app holds. */
async function holdMemoryNote<T>(dir: string, path: string, work: () => Promise<T>, removes = false): Promise<T> {
    const given = resolve(dir)
    // before the folder and its locks are made, and by the vault's own path: the holds below go by the real one
    checkOutsideWrite(resolve(path), { replaces: removes, ahead: true, own: true })
    // A folder that is not there yet has no real path, and would lock under two names at once.
    await mkdir(given, { recursive: true })
    const real = await realpath(given).catch(() => given)
    const note = relative(given, resolve(path))
    const hold = (root: string, folder: string, run: () => Promise<T>) =>
        holdNote(root, join(relative(root, folder), note), run)
    const own = () => hold(vaultOf(real) ?? real, real, work)
    const vault = vaultOf(given)
    if (!vault) return own()
    const realVault = await realpath(vault).catch(() => vault)
    return vaultOf(real) === realVault ? own() : hold(realVault, join(realVault, '.daemon', 'memory'), own)
}

type RememberArgs = {
    name: string
    type?: string
    tags?: string[]
    content: string
    folder?: string
    description?: string
    mode?: string
}

export async function remember(
    args: RememberArgs,
    dir: string,
    opts?: MemoryCallOpts,
): Promise<{ ok: true; name: string }> {
    // The MCP server does not enforce a tool's input schema, and this call can overwrite a note.
    if (typeof args.name !== 'string' || typeof args.content !== 'string')
        throw new Error('remember needs `name` and `content` as text')
    if (args.tags !== undefined && !(Array.isArray(args.tags) && args.tags.every(t => typeof t === 'string')))
        throw new Error('remember needs `tags` as a list of text')
    if (args.mode !== undefined && !REMEMBER_MODES.some(m => m === args.mode))
        throw new Error('remember needs `mode` as "append" or "replace"')
    const path = memoryNotePath(args.name, dir, args.folder || undefined)
    // Two calls at once each build on what the other wrote.
    return holdMemoryNote(dir, path, () => save(args, dir, opts))
}

async function save(
    args: RememberArgs,
    dir: string,
    opts?: MemoryCallOpts,
): Promise<{ ok: true; name: string }> {
    const folder = args.folder || undefined
    const date = todayISO()
    // Preserve an existing note's type/created/visibility when overwriting. Dropping `visibility`
    // here silently un-hid a hidden note; an agent may not overwrite a note it cannot see at all.
    const existing = await readNote(args.name, dir, folder)
    assertNoteVisible(existing?.frontmatter.visibility, opts?.channel)
    const name = folder && parseNoteRef(args.name).folder !== folder ? `${folder}/${args.name}` : args.name
    // An empty note has no text to lose.
    if (existing?.content && !args.mode) throw new Error(modeNeeded(name))
    const append = args.mode === 'append'
    const oldTags = existing?.frontmatter.tags ?? []
    // Like type/visibility, an overwrite without a description keeps the existing one.
    const description = args.description?.trim() || existing?.frontmatter.description
    await writeNote(
        args.name,
        {
            type:
                (args.type as NoteType) ?? existing?.frontmatter.type ?? 'fact',
            tags: append
                ? [...new Set([...oldTags, ...(args.tags ?? [])])]
                : (args.tags ?? oldTags),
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
        { append },
    )
    return { ok: true, name }
}

/**
 * Which notes of the graph at `dir` an agent of `channel` may be shown, by folder-prefixed name. A memory note is
 * hidden by its own `visibility`, which the search itself goes by; this adds the notes that a link in place of the
 * graph, or of the `folder` asked for, leads to in a hidden folder of the vault. A note that was not there when this
 * looked is left out. Throws when what is hidden cannot be told.
 */
export async function notesShownTo(
    channel: 'chat' | 'daemon',
    dir: string,
    folder?: string,
): Promise<(name: string) => boolean> {
    const vault = vaultOf(resolve(dir))
    if (!vault) return () => true
    const names = await listNotes(dir, folder || undefined)
    const relOf = (name: string) => `.daemon/memory/${name}.md`
    const closed = new Set(await closedLinks(vault, names.map(relOf), channel))
    const shown = new Set(names.filter(name => !closed.has(relOf(name))))
    return name => shown.has(name)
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
    /** Drops notes the caller may not see (by folder-prefixed name) before they are read. */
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
    const { notes: results, anyWord } = await queryAnyWordFallback(args.query, dir, args.folder || undefined, visible)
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
    // Held like a write: an append under way would otherwise put the deleted note back.
    return holdMemoryNote(dir, memoryNotePath(ref.name, dir, ref.folder), async () => {
        const existing = await readNote(ref.name, dir, ref.folder)
        assertNoteVisible(existing?.frontmatter.visibility, opts?.channel)
        const deleted = await deleteNote(ref.name, dir, ref.folder)
        return { ok: deleted, name: args.name }
    }, true)
}
