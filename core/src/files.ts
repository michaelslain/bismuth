import { join, dirname, basename, relative, resolve, sep } from 'node:path'
import { keepingFileId } from './fileId'
import {
    mkdirSync,
    existsSync,
    writeFileSync,
    statSync,
    lstatSync,
    rmSync,
    realpathSync,
    unlinkSync,
    utimesSync,
    linkSync,
    readFileSync,
    openSync,
    readSync,
    closeSync,
    constants,
    readlinkSync,
    symlinkSync,
} from 'node:fs'
import { access, open, readdir, rm, stat } from 'node:fs/promises'
import type { Dirent } from 'node:fs'
import { parseFrontmatter } from './frontmatter'
import { createError } from './error'
import type { TreeEntry } from './graph'
import { mapWithConcurrency } from './concurrency'
import { BASE_EXT, isBasePath, readBaseConfigRaw } from './bases/baseFile'
import { createFileAtomic, replaceFileAtomic, renameWithRetrySync } from './atomicWrite'
import { checkOutsideWrite } from './outsideWrite'
import { fileKey, forgetNote, noteMoved, noteWritten } from './noteIdentity'
import { toPosix } from './posixPath'
import {
    isTreeListedName,
    isCompanionable,
    companionPathFor,
    isPdfPath,
    pagesSaveFor,
    binaryForCompanion,
} from './fileKinds'
import { isThroughLinkToProtected, isLinkToProtected, isStrayLink, knownDefinitions, leadsToProtected, ownDefinitions } from './strayLink'
import { leadsTo } from './visibility'

/** Resolve a vault-relative path to an absolute path, throwing if it escapes the vault root. */
export function resolveInVault(root: string, rel: string): string {
    const rootAbs = resolve(root)
    const abs = resolve(rootAbs, rel)
    if (abs !== rootAbs && !abs.startsWith(rootAbs + sep)) {
        throw createError('EINVAL', `path escapes vault: ${rel}`)
    }
    return abs
}

const THEME_FILE_RE = /^\.themes\/[^/]+\.yaml$/

/** Recursively walk a directory tree, filtering entries based on a filter function.
 *
 * Filter function signature:
 * - Returns `true` to include the entry (data: undefined)
 * - Returns `false` to skip the entry
 * - Returns `{ data: ... }` to include the entry with attached data
 *
 * Directories are always recursed; filtering only applies to whether they're included in results.
 */
export async function walkDir<T>(
    absRoot: string,
    filter: (entry: Dirent, rel: string) => boolean | { data: T },
    allowDot: (rel: string) => boolean = () => false,
): Promise<Array<{ name: string; rel: string; isDir: boolean; data?: T }>> {
    const out: Array<{ name: string; rel: string; isDir: boolean; data?: T }> =
        []

    const walk = async (absDir: string, relDir: string) => {
        let entries: Dirent[]
        try {
            entries = await readdir(absDir, { withFileTypes: true })
        } catch {
            return
        }

        for (const d of entries) {
            const rel = relDir ? `${relDir}/${d.name}` : d.name
            // Hidden entries are skipped unless explicitly allowed. `allowDot` opts in
            // specific system roots (.settings / .daemon) so they show in the sidebar
            // while their internal dot-state (e.g. .daemon/crons/.last-fired.json) stays
            // hidden and the knowledge graph (listMarkdown, dot:false) is unaffected.
            if (d.name.startsWith('.') && !allowDot(rel)) continue

            if (d.isDirectory()) {
                const result = filter(d, rel)
                if (
                    result === true ||
                    (typeof result === 'object' && result.data !== undefined)
                ) {
                    out.push({
                        name: d.name,
                        rel,
                        isDir: true,
                        data:
                            typeof result === 'object'
                                ? result.data
                                : undefined,
                    })
                }
                await walk(join(absDir, d.name), rel)
            } else {
                const result = filter(d, rel)
                if (
                    result === true ||
                    (typeof result === 'object' && result.data !== undefined)
                ) {
                    out.push({
                        name: d.name,
                        rel,
                        isDir: false,
                        data:
                            typeof result === 'object'
                                ? result.data
                                : undefined,
                    })
                }
            }
        }
    }

    await walk(absRoot, '')
    return out
}

/** The one vault scan behind every list helper: dot-dirs and dotfiles skipped, paths relative to
 *  `root`. The scan options (dot handling, which entries count) live here and nowhere else. */
async function scanVault(
    root: string,
    pattern: string,
    opts: { onlyFiles?: boolean } = {},
): Promise<string[]> {
    const out: string[] = []
    // Bun's glob throws ENOENT when its cwd is absent. A root that does not exist yet (the
    // daemon's memory dir before its first write) holds no files, so it lists as empty.
    try {
        for await (const rel of new Bun.Glob(pattern).scan({
            cwd: root,
            dot: false,
            ...opts,
        }))
            out.push(toPosix(rel))
    } catch (e) {
        const code = (e as NodeJS.ErrnoException).code
        // An agent's own sandbox shuts a wholly hidden folder, and the glob ends at the first folder it cannot
        // list. The command gate has settled by then that every shut folder is a hidden one.
        const agent = !!(process.env.BISMUTH_AGENT_CHANNEL || process.env.BISMUTH_MCP_CHANNEL)
        if (agent && code === 'EPERM') {
            const glob = new Bun.Glob(pattern)
            return (await walkDir(root, (d, rel) => d.isFile() && glob.match(rel))).map(f => f.rel)
        }
        if (code !== 'ENOENT' || existsSync(root)) throw e
    }
    return out
}

export function listMarkdown(root: string): Promise<string[]> {
    return scanVault(root, '**/*.md')
}

/** Every `*.base.jsonl` base under the vault (dot-dirs skipped, like listMarkdown). */
export function listBases(root: string): Promise<string[]> {
    return scanVault(root, `**/*${BASE_EXT}`)
}

/** Every file under the vault whatever its extension (dot-dirs and dotfiles skipped, like
 *  listMarkdown): the raw listing a `source: files` base filters. */
export function listFiles(root: string): Promise<string[]> {
    return scanVault(root, '**/*', { onlyFiles: true })
}

// Per-note icon+visibility cache, keyed by absolute path → { mtime, icon, visibility }.
// listTree otherwise reads + frontmatter-parses every .md just to pull the optional
// `icon`/`visibility` fields; this skips that work for notes whose mtime is unchanged
// since the last listTree. Self-healing: a changed file restamps its entry, so no
// explicit invalidation is needed. Stale entries for deleted paths may linger but are
// never emitted (only paths present in the current walk are looked up). `icon`/
// `visibility` are null when the note has no such frontmatter (or an invalid value).
const iconCache = new Map<
    string,
    {
        mtime: number
        icon: string | null
        visibility: 'all' | 'chat-only' | 'hidden' | null
    }
>()

export async function listTree(
    root: string,
    opts?: { daemonEnabled?: boolean; daemonName?: string },
): Promise<TreeEntry[]> {
    // System folders shown in the sidebar but kept out of the knowledge graph:
    // .settings always; .daemon only when this vault's daemon is enabled.
    // `.settings` is a single hidden FILE (the vault config); `.daemon` is a folder shown only when
    // this vault's daemon is enabled.
    const allowDot = (rel: string): boolean =>
        rel === '.settings' ||
        rel === '.themes' ||
        (!!opts?.daemonEnabled && rel === '.daemon')
    const inSystemFolder = (rel: string): boolean => rel.startsWith('.daemon/')

    const entries = await walkDir(
        root,
        (d, rel) => {
            if (d.isDirectory()) {
                // Nothing below `.themes` lists, subfolders included.
                return !rel.startsWith('.themes/')
            }

            const name = d.name

            // Skip generated sidecars
            if (name.endsWith('.draw.png') || name.endsWith('.draw.pdf')) {
                return false
            }

            // The root settings file (hidden `.settings`, no extension) — always include it.
            if (rel === '.settings') return true

            // `.themes/<name>.yaml` — custom theme files. Only the top-level yaml files list;
            // anything else inside `.themes` (notes, subfolders' contents) stays out of the tree.
            if (rel.startsWith('.themes/')) return THEME_FILE_RE.test(rel)

            // System folders surface every file regardless of extension (cron/process
            // defs, memory notes, …) — the .draw marker still applies.
            if (inSystemFolder(rel)) {
                return name.endsWith('.draw') ? { data: 'PenTool' } : true
            }

            // Include supported file types; .draw files get special icon marker.
            // (A base is a `type: base` md file or a `<name>.base.jsonl` file.)
            // Images AND PDFs carry tags (a companion note) and ink drawn IN PLACE on their own
            // preview tab (a sidecar `<file>.draw` — no separate markup surface), so they surface
            // as openable rows too. (Their `.draw` sidecars match `.draw` above; export sidecars
            // `*.draw.png`/`*.draw.pdf` were already excluded near the top, so a plain `.pdf`
            // still surfaces while the drawing-export artifact stays hidden.) The extension set
            // itself lives in fileKinds.ts, shared with the mobile mirror + the preview surface.
            if (isTreeListedName(name)) {
                return name.endsWith('.draw') ? { data: 'PenTool' } : true
            }

            return false
        },
        allowDot,
    )

    const daemonLabel = opts?.daemonName?.trim() || 'daemon'

    // Pre-stat every .md entry with bounded concurrency BEFORE the build loop. The loop used a
    // synchronous statSync per note — on an icon-cache-hit pass (the overwhelming majority) it
    // had no await at all, so hundreds of back-to-back sync syscalls blocked Bun's event loop
    // for the whole walk (starving the PTY WS → "terminal laggy, then fine" on every tree
    // rebuild). Async stat batched 32-wide keeps the loop free; NaN keeps the old stat-failed
    // semantics (deleted mid-walk → fresh read attempt below).
    const mdEntries = entries.filter(
        e =>
            !e.isDir &&
            (e.name.endsWith('.md') || isBasePath(e.name)) &&
            e.rel !== '.settings',
    )
    const mtimes = new Map<string, number>()
    await mapWithConcurrency(mdEntries, 32, async entry => {
        const abs = join(root, entry.rel)
        try {
            mtimes.set(abs, (await stat(abs)).mtimeMs)
        } catch {
            mtimes.set(abs, NaN)
        }
    })

    // Read + frontmatter-parse only the notes whose iconCache entry is missing or stale against
    // the mtimes just statted — the same set the build loop below used to read one at a time with
    // a sequential `await readNote` (on a cold cache, or one with many changed files, that's
    // thousands of round trips paid serially). Concurrency-32 batches those misses instead; the
    // build loop then reads every .md's icon/visibility from either iconCache (hit) or this map
    // (miss) — never awaiting inline — so its own iteration order (walk order) is untouched by
    // which miss happened to resolve first.
    const misses = mdEntries.filter(entry => {
        const abs = join(root, entry.rel)
        const mtime = mtimes.get(abs) ?? NaN
        const cached = iconCache.get(abs)
        return !(cached && cached.mtime === mtime && !Number.isNaN(mtime))
    })
    const fresh = new Map<
        string,
        {
            icon: string | null
            visibility: 'all' | 'chat-only' | 'hidden' | null
        }
    >()
    // A note that cannot be read (an agent's sandbox denies it, or it went mid-walk) lists with no
    // icon: its read error would end the listing and print its path. It reads as hidden, as the
    // deny list counts it, so the badge and an agent's filter agree; one gone mid-walk has no value.
    await mapWithConcurrency(misses, 32, async entry => {
        const abs = join(root, entry.rel)
        let text: string
        try {
            text = await readNote(root, entry.rel)
        } catch (e) {
            const code = (e as NodeJS.ErrnoException).code
            const gone = code === 'ENOENT' || code === 'ENOTDIR'
            fresh.set(abs, { icon: null, visibility: gone ? null : 'hidden' })
            return
        }
        const data = isBasePath(entry.name)
            ? (readBaseConfigRaw(text) ?? {})
            : parseFrontmatter(text).data
        const icon = typeof data.icon === 'string' ? data.icon : null
        const visibility =
            data.visibility === 'all' ||
            data.visibility === 'chat-only' ||
            data.visibility === 'hidden'
                ? data.visibility
                : null
        fresh.set(abs, { icon, visibility })
        const mtime = mtimes.get(abs) ?? NaN
        if (!Number.isNaN(mtime))
            iconCache.set(abs, { mtime, icon, visibility })
    })

    const out: TreeEntry[] = []

    for (const entry of entries) {
        if (!entry.isDir && entry.rel === '.settings') {
            // The single hidden settings file (YAML, no extension) — a FILE, not a folder: shown with a
            // gear + lowercase "settings" label, opens in the editor.
            out.push({
                path: entry.rel,
                kind: 'file',
                label: 'settings',
                icon: 'Settings2',
            })
        } else if (entry.isDir) {
            if (entry.rel === '.daemon') {
                out.push({
                    path: entry.rel,
                    kind: 'dir',
                    isSystemFolder: true,
                    label: daemonLabel,
                })
            } else {
                out.push({ path: entry.rel, kind: 'dir' })
            }
        } else if (entry.name.endsWith('.md') || isBasePath(entry.name)) {
            const abs = join(root, entry.rel)
            // Reuse the cached icon/visibility when the file's mtime is unchanged; only
            // re-read + parse frontmatter for notes that actually changed since the last
            // listTree. mtimes were pre-statted concurrently above (NaN = stat failed →
            // fresh read attempt). `visibility` here is the file's OWN explicit frontmatter
            // value (pre-cascade) — GET /tree's overlay resolves it against folderVisibility.
            let icon: string | null
            let visibility: 'all' | 'chat-only' | 'hidden' | null
            const mtime = mtimes.get(abs) ?? NaN
            const cached = iconCache.get(abs)
            if (cached && cached.mtime === mtime && !Number.isNaN(mtime)) {
                icon = cached.icon
                visibility = cached.visibility
            } else {
                // Already read + parsed concurrently above — every entry not satisfied by
                // iconCache was included in `misses`, so this is always present.
                const f = fresh.get(abs)!
                icon = f.icon
                visibility = f.visibility
            }
            const treeEntry: TreeEntry = { path: entry.rel, kind: 'file' }
            if (icon !== null) treeEntry.icon = icon
            if (visibility !== null) treeEntry.visibility = visibility
            out.push(treeEntry)
        } else if (entry.data === 'PenTool') {
            // .draw file with icon marker
            out.push({ path: entry.rel, kind: 'file', icon: 'PenTool' })
        } else {
            // .sheet, .yaml, .yml
            out.push({ path: entry.rel, kind: 'file' })
        }
    }

    // Hide a binary's own sidecars: the tag companion `<file>.md` and the ink sidecar
    // `<file>.draw` when `<file>` itself is a companionable binary present in this same listing
    // — the binary's row stands for both. An orphan (the binary was deleted outside the app, or
    // a standalone `.draw` whose name merely LOOKS like an image's, e.g. `notes.draw`) has no
    // such sibling and stays visible as a normal file.
    const present = new Set(out.filter(e => e.kind === 'file').map(e => e.path))
    return out.filter(e => {
        if (e.kind !== 'file') return true
        if (e.path.endsWith('.md')) {
            const binary = binaryForCompanion(e.path)
            return !(binary && present.has(binary))
        }
        if (e.path.endsWith('.draw')) {
            const binary = e.path.slice(0, -'.draw'.length)
            return !(isCompanionable(binary) && present.has(binary))
        }
        return true
    })
}

export async function readNote(root: string, rel: string): Promise<string> {
    return await Bun.file(resolveInVault(root, rel)).text()
}

/** True if `rel` exists in the vault. Path-traversal-checked like every other accessor here —
 *  used to refuse creating an orphan companion note for a binary that doesn't actually exist. */
export function fileExists(root: string, rel: string): boolean {
    return existsSync(resolveInVault(root, rel))
}

/** Whether a file starts with a UTF-8 byte order mark. */
function startsWithBom(full: string): boolean {
    let fd: number
    try {
        fd = openSync(full, 'r')
    } catch {
        return false
    }
    try {
        const head = Buffer.alloc(3)
        return readSync(fd, head, 0, 3, 0) === 3 && head.equals(Buffer.from([0xef, 0xbb, 0xbf]))
    } catch {
        return false
    } finally {
        closeSync(fd)
    }
}

/** Give a note new contents, whole or not at all (atomicWrite.ts). A byte order mark the file starts with
 *  stays: `readNote` leaves it out of the text, so no caller has it to write back. `mustExist`: the caller
 *  has just read it, so a note that is gone by now was moved, and is not made again (ENOENT). */
export async function writeNote(
    root: string,
    rel: string,
    contents: string,
    opts: { mustExist?: boolean } = {},
): Promise<void> {
    const full = resolveInVault(root, rel)
    checkOutsideWrite(full)
    mkdirSync(dirname(full), { recursive: true })
    // a replacement would go through where a note marked read-only refuses a write
    await access(full, constants.W_OK).catch(e => {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    })
    const before = fileKey(full)
    const bom = !contents.startsWith('\uFEFF') && startsWithBom(full) ? '\uFEFF' : ''
    await replaceFileAtomic(full, bom + contents, opts)
    noteWritten(full, before)
}

/** Resolve an EMBED target (`![[target]]`) to an absolute file path, FILENAME-FIRST —
 *  matching wikilink semantics (name, not path). An exact vault-relative path wins;
 *  otherwise the first file anywhere in the vault whose basename matches. Strips a
 *  trailing `#fragment` (e.g. PDF `#page=3`) and `|size` defensively. Returns null when
 *  nothing matches. Walks the tree on each miss — fine for normal vaults; the browser
 *  caches the served bytes by URL, so repeat views don't re-resolve. */
export async function resolveAsset(
    root: string,
    target: string,
): Promise<string | null> {
    const clean = target.split('#')[0].split('|')[0].trim()
    if (!clean) return null
    // 1. exact vault-relative path (handles `attachments/foo.png` and a root-level file)
    try {
        const abs = resolveInVault(root, clean)
        if (existsSync(abs) && statSync(abs).isFile()) return abs
    } catch {
        // path escapes the vault — ignore and fall through to a basename search
    }
    // 2. filename-first: the first file in the vault whose basename equals the target's
    const base = clean.split('/').pop()!
    // walkDir's filter already excludes directories, so the first match is the file we want.
    const hit = (
        await walkDir(root, d => !d.isDirectory() && d.name === base)
    )[0]
    return hit ? join(root, hit.rel) : null
}

/** Read a vault-relative file's raw bytes. Rejects when the file is missing. */
export async function readBinary(
    root: string,
    rel: string,
): Promise<Uint8Array> {
    return new Uint8Array(
        await Bun.file(resolveInVault(root, rel)).arrayBuffer(),
    )
}

/** Write raw bytes whole or not at all (atomicWrite.ts), so a reader never sees a half-written file. */
export async function writeBinaryAtomic(
    root: string,
    rel: string,
    bytes: Uint8Array,
): Promise<void> {
    const full = resolveInVault(root, rel)
    checkOutsideWrite(full)
    mkdirSync(dirname(full), { recursive: true })
    const before = fileKey(full)
    await keepingFileId(root, rel, () => replaceFileAtomic(full, bytes))
    noteWritten(full, before)
}

const LOCK_STALE_MS = 10_000
const LOCK_WAIT_MS = 15_000
const LOCK_POLL_MS = 20

/** Whether a refused create of the lock file means it is busy. Besides an existing lock (EEXIST),
 *  Windows refuses a create with EPERM or EACCES while a released lock is still being deleted or a
 *  scanner holds it open: the lock is about to be free, so the caller waits as for a held one. */
export function lockCreateBusy(e: unknown, platform: NodeJS.Platform = process.platform): boolean {
    const code = (e as NodeJS.ErrnoException)?.code
    return code === 'EEXIST' || (platform === 'win32' && (code === 'EPERM' || code === 'EACCES'))
}

/** A lock whose holder is taken for dead: last touched over 10 s ago, or dated over 10 s ahead (the
 *  clock was set back since). Throws when the file is gone. */
const lockIsStale = (path: string): boolean => Math.abs(Date.now() - statSync(path).mtimeMs) > LOCK_STALE_MS

/** Deletes the lock at `path` only when `mine` holds for the very file removed: it is renamed to a
 *  unique name first, which one process alone can do, and checked there. A file that fails the check
 *  (another process swapped in a new lock since the caller looked) is put back, unless a third has
 *  locked in between. Returns whether a lock was deleted. */
function removeLock(path: string, mine: (aside: string) => boolean): boolean {
    const aside = `${path}.${crypto.randomUUID()}`
    try {
        // retried on Windows, where a scanner or indexer holding the lock file refuses the rename for
        // a moment; a refusal left the lock to go stale, and every waiter waited the 10 s
        renameWithRetrySync(path, aside)
    } catch {
        return false // released or taken over meanwhile
    }
    const ok = mine(aside)
    if (!ok) {
        try {
            linkSync(aside, path)
        } catch {
            /* a third process holds the lock now: the displaced holder's stillHeld says so */
        }
    }
    try {
        unlinkSync(aside)
    } catch {
        /* a leftover under a name nobody looks for */
    }
    return ok
}

/** Removes the stale lock at `path`; false when it is not stale, or another process is doing this.
 *  Waiters meet a stale lock together, so one at a time may remove it, under a guard file, and looks
 *  again once it has the guard: a lock a faster waiter just took is fresh and stays. */
function takeOverLock(path: string, beforeRemove?: () => void): boolean {
    const guard = `${path}.takeover`
    try {
        writeFileSync(guard, '', { flag: 'wx' })
    } catch {
        try {
            // left by a process that died holding it
            if (lockIsStale(guard)) removeLock(guard, lockIsStale)
        } catch {
            /* gone meanwhile */
        }
        return false
    }
    try {
        if (!lockIsStale(path)) return false
        beforeRemove?.()
        return removeLock(path, lockIsStale)
    } catch {
        return false // released meanwhile
    } finally {
        rmSync(guard, { force: true })
    }
}

/** Locks this process holds right now, by lock file path, with the token that marks each as ours.
 *  A process that exits while holding one (a CLI command that fails with `process.exit` inside a
 *  hold) removes it on the way out, so other writers do not wait out the stale time. */
const heldLocks = new Map<string, string>()
let exitHookSet = false
function releaseHeldLocksOnExit(): void {
    if (exitHookSet) return
    exitHookSet = true
    process.on('exit', () => {
        for (const [path, token] of heldLocks) {
            try {
                if (readFileSync(path, 'utf8') === token) unlinkSync(path)
            } catch {
                /* gone meanwhile */
            }
        }
    })
}

/** Runs `fn` while holding an exclusive lock on `rel`, shared by every process on the machine. The
 *  lock is a dot-prefixed sibling (`.daemon/.link-fixes.jsonl.lock`) so the watcher, the sidebar and
 *  the backup never see it. Retries every 20 ms; a stale lock (`lockIsStale`) is taken over; one that
 *  stays held for 15 s rejects, and `fn` never runs without it.
 *
 *  A holder that stalls past the stale time (the laptop slept) loses the lock while `fn` runs, so `fn`
 *  calls `stillHeld()` right before it writes and writes nothing on false. A true answer also renews
 *  the lock for another 10 s. What stays open: a write that itself stalls over 10 s after that check;
 *  and a stalled holder waking in the very instant its lock is removed, while a third process locks
 *  between the rename and the put-back in `removeLock`.
 *
 *  `beforeTakeover` is a test seam: it runs between judging a lock stale and removing it. */
export async function withFileLock<T>(
    root: string,
    rel: string,
    fn: (stillHeld: () => boolean) => Promise<T>,
    beforeTakeover?: () => void,
): Promise<T> {
    const target = resolveInVault(root, rel)
    const path = join(dirname(target), `.${basename(target)}.lock`)
    mkdirSync(dirname(path), { recursive: true })
    const token = `${process.pid} ${crypto.randomUUID()}`
    const deadline = Date.now() + LOCK_WAIT_MS
    for (;;) {
        try {
            writeFileSync(path, token, { flag: 'wx' })
            break
        } catch (e) {
            if (!lockCreateBusy(e)) throw e
        }
        let stale = false
        try {
            stale = lockIsStale(path)
        } catch {
            /* released or taken over meanwhile: try again */
        }
        if (stale && takeOverLock(path, beforeTakeover)) continue
        if (Date.now() > deadline) throw createError('FILE_LOCKED', `${rel} is busy: another process holds its lock`, 503)
        await new Promise(r => setTimeout(r, LOCK_POLL_MS))
    }
    const isOurs = (file: string): boolean => {
        try {
            return readFileSync(file, 'utf8') === token
        } catch {
            return false // gone
        }
    }
    const stillHeld = (): boolean => {
        if (!isOurs(path)) return false
        try {
            const now = new Date()
            utimesSync(path, now, now)
        } catch {
            return false
        }
        // read again: the lock may have been taken between the first read and the renewal
        return isOurs(path)
    }
    releaseHeldLocksOnExit()
    heldLocks.set(path, token)
    try {
        return await fn(stillHeld)
    } finally {
        if (heldLocks.get(path) === token) heldLocks.delete(path)
        if (isOurs(path)) removeLock(path, isOurs)
    }
}

/** Create a vault-relative file, whole or not at all; false when there is one already. */
export async function createBinary(root: string, rel: string, bytes: Uint8Array): Promise<boolean> {
    const full = resolveInVault(root, rel)
    checkOutsideWrite(full, { replaces: true })
    mkdirSync(dirname(full), { recursive: true })
    return createFileAtomic(full, bytes)
}

/** Delete a vault-relative file for good (no trash): for the app's own working files, never a user's. */
export async function removeFile(root: string, rel: string): Promise<void> {
    const full = resolveInVault(root, rel)
    checkOutsideWrite(full, { replaces: true })
    await rm(full, { force: true })
}

/** Append bytes to an existing file, which must still be `expectedSize` long: the caller computed the
 *  bytes against that exact content (a PDF incremental update), so a file that changed since is
 *  refused instead of corrupted. A symlink is followed to its target. */
export async function appendBinary(
    root: string,
    rel: string,
    bytes: Uint8Array,
    expectedSize: number,
    afterResolve?: () => void, // test seam: runs between resolve and open
): Promise<void> {
    const named = resolveInVault(root, rel)
    checkOutsideWrite(named)
    const full = realpathSync(named)
    afterResolve?.()
    // no O_CREAT: a file that vanished since resolve is an error, never a fresh empty file
    const fh = await open(full, constants.O_WRONLY | constants.O_APPEND)
    try {
        if ((await fh.stat()).size !== expectedSize) {
            throw createError('ECHANGED', `${rel} changed while it was being edited`, 409)
        }
        await fh.appendFile(bytes)
    } finally {
        await fh.close()
    }
}

/** Pick a non-colliding vault-relative path for `rel` by appending " 1", " 2", … to the
 *  basename (before the extension) until the path is free. Returns the chosen rel path so
 *  the caller can insert the actual basename. Lets two pasted screenshots coexist. */
export function uniqueAssetPath(root: string, rel: string): string {
    const free = (r: string): boolean => {
        let abs: string
        try {
            abs = resolveInVault(root, r)
        } catch {
            return false // escapes the vault — never treat as free
        }
        try {
            lstatSync(abs) // a link to nothing is a name taken: the create refuses it
            return false
        } catch {
            return true
        }
    }
    if (free(rel)) return rel
    const slash = rel.lastIndexOf('/')
    const dir = slash === -1 ? '' : rel.slice(0, slash + 1)
    const name = slash === -1 ? rel : rel.slice(slash + 1)
    const dot = name.lastIndexOf('.')
    // dot <= 0 → no extension, or a leading-dot name: treat the whole name as the stem.
    const stem = dot <= 0 ? name : name.slice(0, dot)
    const ext = dot <= 0 ? '' : name.slice(dot)
    for (let i = 1; i < 10000; i++) {
        const cand = `${dir}${stem} ${i}${ext}`
        if (free(cand)) return cand
    }
    return `${dir}${stem} ${Date.now()}${ext}` // pathological fallback
}

/**
 * Carry an entry's companion sidecars along a move: the co-located image/PDF markup sidecar
 * (`<path>.draw`) and, for a companionable binary, its tag companion note (`<path>.md`, see
 * fileKinds.ts). Best-effort + existence-gated — entries without sidecars pay a couple of
 * existsSync calls and a failed carry never fails the primary operation. Symmetry note:
 * deleteEntry carries sidecars to the TRASH-path-derived locations, so POST /restore (which is
 * just moveEntrySynced(trashPath, to)) carries them back automatically.
 */
// A daemon approval page (`.daemon/pages/<slug>.md`) keeps its execution state in a slug-keyed
// JSON sidecar (`.daemon/pages/.state/<slug>.json`). Kept in sync here so a rename/trash/restore
// through the tree or CLI never strands the state (see core/src/daemonPages.ts). Outside the
// pages dir (e.g. in the trash) the state rides co-located as `<path>.pagestate.json`, which the
// slug-derived form maps back to on restore.
const PAGE_MD_RE = /^\.daemon\/pages\/[^/.][^/]*\.md$/
const pageStateFor = (p: string): string =>
    PAGE_MD_RE.test(p)
        ? `.daemon/pages/.state/${p.slice(p.lastIndexOf('/') + 1, -3)}.json`
        : `${p}.pagestate.json`

/** The last stamp handed out: two same-named files deleted in one millisecond get two names. */
let lastTrashStamp = 0

/** The same stamped `.trash/<ms>-<basename>` scheme `deleteEntry` uses, shared so an orphan
 *  companion evicted mid-carry (see `carrySidecars`) lands in the SAME trash a person already
 *  knows to look in, recoverable the same way any other deleted file is. */
function stampedTrashPath(base: string): string {
    lastTrashStamp = Math.max(Date.now(), lastTrashStamp + 1)
    return `.trash/${lastTrashStamp}-${base}`
}

const trashIsLink = (moved?: string) =>
    createError('EINVAL', `the trash of this vault is a link to files that decide what the daemon runs; remove the link first${moved ? `; ${moved}` : ''}`, 409)

/** Throws when `.trash` is a link to process definitions: a note sent there would become one that the daemon runs. */
function checkTrash(root: string): void {
    if (isLinkToProtected(root, '.trash')) throw trashIsLink()
}

/** Throws when `path` goes through a link to the process definitions: a note moved there, or put back from the trash,
 *  would become one that the daemon runs, and so would the companion note of a picture. */
function checkFolder(root: string, path: string): void {
    if (isThroughLinkToProtected(root, path))
        throw createError('EINVAL', `${dirname(path)} leads through a link to files that decide what the daemon runs; remove the link first`, 409)
}

/** `path` by its plain name in the vault, by which its sidecars are found: `./a//b.md` and an absolute path are `a/b.md`. */
const plainPath = (root: string, path: string): string => toPosix(relative(resolve(root), resolveInVault(root, path))) || path

/** Throws when a page goes from `from` to `to` and one of the folders that hold its state and its trigger is a link to
 *  another place of the vault: what is carried along would be taken from there, or put there. */
function checkPageFolders(root: string, from: string, to: string): void {
    if (!PAGE_MD_RE.test(from) && !PAGE_MD_RE.test(to)) return
    for (const folder of ['.daemon/pages/.state', '.daemon/pages/.triggers'])
        if (lstatSync(join(root, folder), { throwIfNoEntry: false })?.isSymbolicLink() && isStrayLink(root, folder))
            throw createError('EINVAL', `${folder} is a link to another folder; remove the link first`, 409)
}

/** The `.trash/` path a delete of `path` will use, so a caller can re-key state to it before the move. */
export function trashPathFor(path: string): string {
    return stampedTrashPath(path.split('/').pop()!)
}

/** `content` is what a person made (ink, a companion note), so one in the way of a move goes to the trash;
 *  `state` is the app's own bookkeeping, which is replaced. */
export type SidecarPair = { from: string; to: string; kind: 'content' | 'state' }

const pageSlugOf = (p: string) => p.slice(p.lastIndexOf('/') + 1, -3)

/** Every sidecar path a move of the FILE `from` to `to` (a trash path for a delete) carries along,
 *  whether or not it exists. Vault-relative. */
export function sidecarPairs(from: string, to: string): SidecarPair[] {
    const isPageMove = PAGE_MD_RE.test(from) || PAGE_MD_RE.test(to)
    return [
        // A .draw's own sidecar would be `x.draw.draw` — never a thing; skip the probe.
        ...(from.endsWith('.draw')
            ? []
            : [
                  {
                      from: `${from}.draw`,
                      to: `${to}.draw`,
                      kind: 'content' as const,
                  },
              ]),
        // A companionable binary (image/PDF) also carries its tag companion note —
        // `x.png` → `x.png.md` — so tags survive the same move/trash/restore.
        ...(isCompanionable(from)
            ? [
                  {
                      from: companionPathFor(from),
                      to: companionPathFor(to),
                      kind: 'content' as const,
                  },
              ]
            : []),
        // A save of a PDF's pages cut short is finished from its record, wherever the PDF is by then.
        ...(isPdfPath(from) ? [{ from: pagesSaveFor(from), to: pagesSaveFor(to), kind: 'state' as const }] : []),
        ...(isPageMove
            ? [
                  {
                      from: pageStateFor(from),
                      to: pageStateFor(to),
                      kind: 'state' as const,
                  },
              ]
            : []),
        // A rename WITHIN pages/ carries a pending trigger to the new slug (the queued action
        // survives — a trigger left on the old slug would fire against a missing page).
        ...(PAGE_MD_RE.test(from) && PAGE_MD_RE.test(to)
            ? [
                  {
                      from: `.daemon/pages/.triggers/${pageSlugOf(from)}`,
                      to: `.daemon/pages/.triggers/${pageSlugOf(to)}`,
                      kind: 'state' as const,
                  },
              ]
            : []),
    ]
}

/** Throws where a move of `from` to `to` would, by a link, take from or put outside the vault what the person has not
 *  allowed: the entry, and each sidecar kept in a folder of its own. What goes to the trash is named without its stamp,
 *  which is another at every try. */
function checkMoved(root: string, from: string, to: string, toTrash: boolean): void {
    ;[from, to] = [plainPath(root, from), plainPath(root, to)]
    const inTrash = (path: string) => `.trash/${basename(path)}`
    const folders = new Set([dirname(from), dirname(to)])
    const paths = [from, toTrash ? inTrash(from) : to]
    if (!statSync(join(root, from), { throwIfNoEntry: false })?.isDirectory()) {
        for (const p of sidecarPairs(from, to)) {
            if (!existsSync(join(root, p.from))) continue
            paths.push(...[p.from, p.to].filter(path => !folders.has(dirname(path))))
            if (p.kind === 'content' && existsSync(join(root, p.to)) && !sameFile(join(root, p.from), join(root, p.to))) paths.push(inTrash(p.to))
        }
        const trigger = `.daemon/pages/.triggers/${pageSlugOf(from)}`
        if (PAGE_MD_RE.test(from) && existsSync(join(root, trigger))) paths.push(trigger)
    }
    checkOutsideWrite(paths.map(p => join(root, p)), { replaces: true })
}

function sameFile(a: string, b: string): boolean {
    try {
        const x = statSync(a)
        const y = statSync(b)
        return x.dev === y.dev && x.ino === y.ino
    } catch {
        return false
    }
}

function carrySidecars(
    root: string,
    from: string,
    to: string,
    wasDir: boolean,
): void {
    const pairs = wasDir ? [] : sidecarPairs(from, to)
    // A page LEAVING `.daemon/pages/` (trash or move-out) can't be triggered anymore — drop any
    // pending trigger for its slug so the daemon never fires an action for a page that's gone.
    if (!wasDir && PAGE_MD_RE.test(from) && !PAGE_MD_RE.test(to)) {
        try {
            rmSync(join(root, `.daemon/pages/.triggers/${pageSlugOf(from)}`), {
                force: true,
            })
        } catch {
            /* best-effort */
        }
    }
    for (const { from: f, to: t, kind } of pairs) {
        try {
            const fAbs = join(root, f)
            if (!existsSync(fAbs)) continue
            const tAbs = join(root, t)
            // On a case-insensitive disk a case-only rename makes `P.pdf.draw` and `p.pdf.draw` one
            // file: the "orphan at the destination" below would be the source itself. Same file
            // (dev+ino) means rename, never evict.
            if (existsSync(tAbs) && !sameFile(fAbs, tAbs)) {
                // An ORPHAN: the caller just proved the destination MAIN entry didn't exist
                // (moveEntry throws EEXIST; deleteEntry stamps a unique trash path), so nothing
                // owns it. What a person made goes to `.trash` the way `deleteEntry` would send it.
                // Leaving it instead would strand the source's own sidecar while the moved note took
                // this one.
                if (kind === 'content') {
                    checkTrash(root)
                    const trashPath = stampedTrashPath(t.split('/').pop()!)
                    mkdirSync(dirname(join(root, trashPath)), { recursive: true })
                    renameToTrash(root, t, trashPath)
                } else rmSync(tAbs, { force: true })
            }
            mkdirSync(dirname(tAbs), { recursive: true })
            if (t.startsWith('.trash/')) renameToTrash(root, f, t)
            else renameWithRetrySync(fAbs, tAbs)
        } catch (e) {
            // best-effort: the note/file operation itself already succeeded
            console.error(`[files] could not carry ${f} along`, e)
        }
    }
    // What a save remembers about each name goes along, whether or not a sidecar is there: a new file made
    // at an old name is never taken for the one that left it.
    for (const p of [{ from, to }, ...pairs]) noteMoved(resolve(root, p.from), resolve(root, p.to))
}

/** The rename of a note or folder. In the sandbox of an agent's shell on Linux, a folder that holds a hidden
 *  note is a mount of its own (`sessionAllowWrite`), and nothing can be renamed out of it or into it. */
function renameEntry(fromAbs: string, toAbs: string): void {
    try {
        renameWithRetrySync(fromAbs, toAbs)
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EXDEV' || !process.env.SANDBOX_RUNTIME) throw e
        throw createError(
            'EXDEV',
            'this shell is sandboxed because the vault hides notes, so it cannot move files between these folders; call the bismuth_cli MCP tool with the same arguments',
            409,
        )
    }
}

/** How often an entry is put back before it is left aside: each time a script has to swap its folder in the same instant. */
const PUT_BACK_TRIES = 5

/** {@link renameEntry} from `from` in the vault to `trashPath`, and a look at where the entry is then. A script an
 *  agent runs can put a link in place of `.trash` between the check of it and the rename, and the entry would become a
 *  process definition that the daemon runs: it goes back to where it was, and this throws. */
function renameToTrash(root: string, from: string, trashPath: string, beforeRename?: (to: string) => void): void {
    const fromAbs = join(root, from)
    const trashAbs = join(root, trashPath)
    const stamped = basename(trashPath)
    const entry = lstatSync(fromAbs, { bigint: true })
    // a link is put back as a new one that leads to the same place
    const link = entry.isSymbolicLink() ? linkText(fromAbs) : undefined
    const isAt = (path: string): boolean => {
        try {
            const there = lstatSync(path, { bigint: true })
            if (link !== undefined && there.isSymbolicLink()) return linkText(path).equals(link)
            return there.dev === entry.dev && there.ino === entry.ino
        } catch {
            return false
        }
    }
    const top = leadsTo(resolve(root))
    const definitions = [ownDefinitions(root), ...knownDefinitions()]
    /** The places among `folders`, and the protected one that `folder` leads to, that hold the entry as `name`. The
     *  trash itself is none. */
    const holding = (name: string, folders: string[], folder: string): string[] =>
        [...folders, ...protectedPlace(root, folder)].filter(at => at !== join(top, '.trash') && isAt(join(at, name)))
    /** The first of them that the entry is in once `rename` has run. A second name of the same file that was there
     *  before, in `had`, is none. Whether the trash is a link then tells nothing: it may be a folder again already. */
    const landsIn = (name: string, folders: string[], folder: string, had: string[], rename: () => void): string | undefined => {
        const look = () => holding(name, folders, folder).find(at => !had.includes(at))
        try {
            rename()
        } catch (e) {
            // it may have failed halfway
            const at = look()
            if (at === undefined) throw e
            return at
        }
        return look()
    }
    beforeRename?.(trashPath)
    const before = holding(stamped, definitions, dirname(trashAbs))
    let landed = landsIn(stamped, definitions, dirname(trashAbs), before, () => renameEntry(fromAbs, trashAbs))
    // a script can put the name there first, as a second one of the same file, and then only the trash tells
    if (!landed && before.length > 0 && !(isAt(trashAbs) && protectedPlace(root, dirname(trashAbs)).length === 0)) {
        // two names of one file: the rename did nothing
        if (isAt(fromAbs)) throw trashIsLink()
        landed = before.at(-1)
    }
    if (!landed) return

    // the daemon runs no file by this name, whatever happens to the folder that the entry goes back to; of a long name
    // only the start is kept, or the disk would not take it
    const asideName = `${crypto.randomUUID().slice(0, 8)}-${[...stamped].slice(0, 50).join('')}.refused`
    const setAside = (path: string): string => {
        const aside = join(dirname(path), asideName)
        renameWithRetrySync(path, aside)
        return aside
    }
    let aside = setAside(join(landed, stamped))
    // a definition that the person deletes goes back among them
    const isPersons = (folder: string) => from.startsWith('.daemon/processes/') || folder === join(top, dirname(from))
    for (let i = 0; i < PUT_BACK_TRIES; i++) {
        const back = uniqueAssetPath(root, from)
        const backAbs = join(root, back)
        beforeRename?.(back)
        let astray: string | undefined
        const places = [landed, ...definitions].filter(at => !isPersons(at))
        const had = holding(basename(back), places, dirname(backAbs))
        try {
            astray = landsIn(basename(back), places, dirname(backAbs), had, () => putBack(aside, backAbs, entry.isFile(), link))
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue
            break // its folder is gone
        }
        if (astray && isPersons(astray)) astray = undefined
        if (!astray) throw trashIsLink(back === from ? undefined : `${from} is now ${back}`)
        aside = setAside(join(astray, basename(back)))
    }
    throw createError('EINVAL', `the trash of this vault was a link to files that decide what the daemon runs; ${from} is now ${aside}`, 409)
}

/** What the link at `path` holds, byte for byte: a name on the disk need not be text. */
const linkText = (path: string): Buffer => readlinkSync(path, { encoding: 'buffer' })

/** Renames `from` to `to`, where nothing is. A file that got there meanwhile stays: a rename would replace it. */
function putBack(from: string, to: string, isFile: boolean, link: Buffer | undefined): void {
    if (isFile || link !== undefined) {
        try {
            // some systems give a second name to what a link leads to, not to the link
            if (link !== undefined) symlinkSync(link, to)
            else linkSync(from, to)
            unlinkSync(from)
            return
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw e
            // a disk without hard links, or a system that lets this process make none
        }
    }
    renameWithRetrySync(from, to)
}

/** The place `folder` leads to, when that is a protected one of any vault. */
function protectedPlace(root: string, folder: string): string[] {
    try {
        return leadsToProtected(folder, root) ? [leadsTo(folder)] : []
    } catch {
        return []
    }
}

/** Sends to `.trash` what a person made that stands at a sidecar name of `to`, when the sidecar of `from` is
 *  about to take that name. Throws when it cannot. */
function trashOrphans(root: string, from: string, to: string): void {
    for (const { from: f, to: t, kind } of sidecarPairs(from, to)) {
        const [fAbs, tAbs] = [join(root, f), join(root, t)]
        if (kind !== 'content' || !existsSync(tAbs) || sameFile(fAbs, tAbs)) continue
        // left to `carrySidecars` when it has nothing to put in its place
        if (!existsSync(fAbs)) continue
        checkTrash(root)
        const trashPath = stampedTrashPath(basename(t))
        mkdirSync(dirname(join(root, trashPath)), { recursive: true })
        renameToTrash(root, t, trashPath)
    }
}

export function deleteEntry(
    root: string,
    path: string,
    asked?: string,
    beforeRename?: (to: string) => void, // test seam: runs between the checks and each rename of the entry
): { trashPath: string } {
    path = plainPath(root, path)
    const fromAbs = resolveInVault(root, path)
    if (!existsSync(fromAbs))
        throw createError('ENOENT', `does not exist: ${path}`, 404)
    checkTrash(root)
    let trashPath = asked ?? trashPathFor(path)
    // Another process can trash a file of the same name in the same millisecond. A rename would
    // replace it for good, so take the next name; a name the caller has already re-keyed state to
    // cannot change, so that delete is refused instead.
    while (existsSync(join(root, trashPath))) {
        if (asked !== undefined)
            throw createError('EEXIST', `already in the trash: ${trashPath}`, 409)
        trashPath = trashPathFor(path)
    }
    checkFolder(root, path)
    checkPageFolders(root, path, trashPath)
    checkMoved(root, path, trashPath, true)
    mkdirSync(dirname(join(root, trashPath)), { recursive: true })
    // asked before it moves: a relative link leads nowhere from the trash
    const wasDir = statSync(fromAbs).isDirectory()
    renameToTrash(root, path, trashPath, beforeRename)
    // Sidecars ride into the trash under the SAME stamped name, so a later restore
    // (moveEntry(trashPath, to)) carries them back to the restored path automatically.
    carrySidecars(root, path, trashPath, wasDir)
    return { trashPath }
}

export function createEntry(
    root: string,
    path: string,
    kind: 'file' | 'dir',
): void {
    const abs = resolveInVault(root, path)
    if (existsSync(abs))
        throw createError('EEXIST', `already exists: ${path}`, 409)
    checkOutsideWrite(abs)
    forgetNote(abs)
    if (kind === 'dir') {
        mkdirSync(abs, { recursive: true })
    } else {
        mkdirSync(dirname(abs), { recursive: true })
        writeFileSync(abs, '')
    }
}

/** List template .md files (basename + vault-relative path) under a vault subfolder.
 *  Returns [] if the folder is missing. Recurses, skipping dotfiles. */
export async function listTemplates(
    root: string,
    folder: string,
): Promise<Array<{ name: string; path: string }>> {
    let absFolder: string
    try {
        absFolder = resolveInVault(root, folder)
    } catch {
        return []
    }

    const entries = await walkDir(absFolder, d => {
        // Filter to only include .md files (skip directories)
        if (d.isDirectory()) {
            return false // Don't include dirs, but still recurse
        }
        return d.name.endsWith('.md')
    })

    const out: Array<{ name: string; path: string }> = entries.map(e => ({
        name: e.name.slice(0, -3), // Remove .md extension
        path: folder ? `${folder}/${e.rel}` : e.rel,
    }))

    out.sort((a, b) => a.path.localeCompare(b.path))
    return out
}

/**
 * The checks a move makes before touching disk: not into itself, the source exists, the
 * destination is free (a case-only rename of the same file counts as free). Throws the move's own
 * AppError; returns both absolute paths.
 */
export function checkMove(root: string, from: string, to: string): { fromAbs: string; toAbs: string } {
    if (to === from || to.startsWith(from + '/')) {
        throw createError('EINVAL', 'cannot move an entry into itself')
    }
    const fromAbs = resolveInVault(root, from)
    const toAbs = resolveInVault(root, to)
    if (!existsSync(fromAbs))
        throw createError('ENOENT', `source does not exist: ${from}`, 404)
    if (existsSync(toAbs)) {
        // On a case-insensitive filesystem, existsSync(toAbs) is true for a
        // case-only rename because toAbs IS fromAbs. Compare filesystem identity
        // (dev+ino), not the string, so that case is allowed while a genuine
        // collision (a distinct file already at the destination) still throws.
        let sameFile = false
        try {
            const fromStat = statSync(fromAbs)
            const toStat = statSync(toAbs)
            sameFile =
                fromStat.dev === toStat.dev && fromStat.ino === toStat.ino
        } catch {
            sameFile = false
        }
        if (!sameFile)
            throw createError(
                'EEXIST',
                `destination already exists: ${to}`,
                409,
            )
    }
    checkMoved(root, from, to, false)
    return { fromAbs, toAbs }
}

export function moveEntry(root: string, from: string, to: string): void {
    ;[from, to] = [plainPath(root, from), plainPath(root, to)]
    const { toAbs, fromAbs } = checkMove(root, from, to)
    checkFolder(root, from)
    checkFolder(root, to)
    checkPageFolders(root, from, to)
    mkdirSync(dirname(toAbs), { recursive: true })
    renameEntry(fromAbs, toAbs)
    // Ink that a file gone earlier left at the new name must not become this one's: where it cannot go to
    // the trash, the move is put back.
    try {
        if (!statSync(toAbs).isDirectory()) trashOrphans(root, from, to)
    } catch (e) {
        renameWithRetrySync(toAbs, fromAbs)
        throw e
    }
    // Image-markup sidecars follow their file (and restores carry them back — see
    // carrySidecars). Co-located .draw sidecars inside a moved directory moved with it already.
    carrySidecars(root, from, to, statSync(toAbs).isDirectory())
}
