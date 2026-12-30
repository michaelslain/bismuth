import { join, dirname, basename, relative, resolve, sep } from 'node:path'
import { keepingFileId } from './fileId'
import {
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
    readdirSync,
    openSync,
    readSync,
    closeSync,
    constants,
    fstatSync,
} from 'node:fs'
import { access, open, readdir, stat } from 'node:fs/promises'
import type { BigIntStats, Dirent } from 'node:fs'
import { parseFrontmatter } from './frontmatter'
import { createError } from './error'
import { movingDefinition, writingDefinition } from './definitionNotes'
import { themeProperty } from './fileThemes'
import { checkPlain, NO_WAIT, openPlain } from '@bismuth/memory'
import type { TreeEntry } from './graph'
import { mapWithConcurrency } from './concurrency'
import { BASE_EXT, isBasePath, readBaseConfigRaw } from './bases/baseFile'
import { createFileAtomic, replaceFileAtomic, renameWithRetrySync } from './atomicWrite'
import { atChecked, makeFolder, makeFolderFor, openAt, writeChecked } from './checkedWrite'
import { beforeWrite, moveLedgers, noteLinksFollowed, noteWrote } from './aiLines/store'
import { checkedPlaces, checkOutsideWrite, movedMeanwhile, tellWrite, worksForAgent } from './outsideWrite'
import { makeHeld, refuseLinkToNothing } from './heldFolder'
import { canHoldBoth, renameHeld, type Places } from './heldRename'
import { entryAt, isSame } from './protectedCopy'
import { isSamePlace } from './samePlace'
import { standIn } from './standIn'
import { leadsTo } from './visibility'
import { fileKey, forgetNote, noteMoved, noteWritten } from './noteIdentity'
import { checkHoldKept } from './noteWriteLock'
import { toPosix } from './posixPath'
import { noteTrashed } from './trashOrigins'
import {
    isTreeListedName,
    isCompanionable,
    companionPathFor,
    isPdfPath,
    pagesSaveFor,
    binaryForCompanion,
} from './fileKinds'
import { isPageState, PAGE_STATE } from './daemonPages'
import { assertKeptKnown, isKeptOurs, isKeptUnknown } from './keptFolder'
import { isLockInLinkedDaemon, isThroughLinkToProtected, isLinkToProtected, isStrayLink } from './strayLink'
import { RefusedMove, renameGuarded, type BeforeRename } from './guardedRename'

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

// Per-note icon+theme+visibility cache, keyed by absolute path → { mtime, icon, theme, visibility }.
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
        theme: string | null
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
            theme: string | null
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
            fresh.set(abs, { icon: null, theme: null, visibility: gone ? null : 'hidden' })
            return
        }
        const data = isBasePath(entry.name)
            ? (readBaseConfigRaw(text) ?? {})
            : parseFrontmatter(text).data
        const icon = typeof data.icon === 'string' ? data.icon : null
        const theme = themeProperty(data)
        const visibility =
            data.visibility === 'all' ||
            data.visibility === 'chat-only' ||
            data.visibility === 'hidden'
                ? data.visibility
                : null
        fresh.set(abs, { icon, theme, visibility })
        const mtime = mtimes.get(abs) ?? NaN
        if (!Number.isNaN(mtime))
            iconCache.set(abs, { mtime, icon, theme, visibility })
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
            let theme: string | null
            let visibility: 'all' | 'chat-only' | 'hidden' | null
            const mtime = mtimes.get(abs) ?? NaN
            const cached = iconCache.get(abs)
            if (cached && cached.mtime === mtime && !Number.isNaN(mtime)) {
                icon = cached.icon
                theme = cached.theme
                visibility = cached.visibility
            } else {
                // Already read + parsed concurrently above — every entry not satisfied by
                // iconCache was included in `misses`, so this is always present.
                const f = fresh.get(abs)!
                icon = f.icon
                theme = f.theme
                visibility = f.visibility
            }
            const treeEntry: TreeEntry = { path: entry.rel, kind: 'file' }
            if (icon !== null) treeEntry.icon = icon
            if (theme !== null) treeEntry.theme = theme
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
    // Its companion note is where its theme is.
    const themes = new Map(out.flatMap(e => (e.theme && e.path.endsWith('.md') ? [[e.path, e.theme] as const] : [])))
    if (themes.size)
        for (const e of out) {
            const theme = e.kind === 'file' && isCompanionable(e.path) ? themes.get(companionPathFor(e.path)) : undefined
            if (theme) e.theme = theme
        }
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
    const full = resolveInVault(root, rel)
    checkPlain(full)
    return await Bun.file(full).text()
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
        fd = openSync(full, constants.O_RDONLY | NO_WAIT)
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
 *  has just read it, so a note that is gone by now was moved, and is not made again (ENOENT). A caller that held
 *  the note (noteWriteLock.ts) and lost the hold writes nothing (HOLD_LOST). */
export async function writeNote(
    root: string,
    rel: string,
    contents: string,
    opts: { mustExist?: boolean } = {},
): Promise<void> {
    const full = resolveInVault(root, rel)
    checkOutsideWrite(full)
    makeFolderFor(full)
    // a replacement would go through where a note marked read-only refuses a write
    await access(full, constants.W_OK).catch(e => {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    })
    const before = fileKey(full)
    const was = beforeWrite(root, rel)
    const bom = !contents.startsWith('\uFEFF') && startsWithBom(full) ? '\uFEFF' : ''
    const wrote = writingDefinition(full)
    checkHoldKept(root, rel)
    await replaceFileAtomic(full, bom + contents, { ...opts, check: {} })
    wrote(bom + contents)
    noteWritten(full, before)
    noteWrote(root, rel, was, contents)
}

/** Resolve an EMBED target (`![[target]]`) to an absolute file path, FILENAME-FIRST —
 *  matching wikilink semantics (name, not path). An exact vault-relative path wins;
 *  otherwise the first file anywhere in the vault whose basename matches. Strips a
 *  trailing `#fragment` (e.g. PDF `#page=3`) and `|size` defensively. Returns null when
 *  nothing matches. `my%20cat.png` finds `my cat.png` when no file has the name as written. Walks the tree on each miss — fine for normal vaults; the browser
 *  caches the served bytes by URL, so repeat views don't re-resolve. */
export async function resolveAsset(
    root: string,
    target: string,
): Promise<string | null> {
    const literal = target.split('#')[0].split('|')[0].trim()
    if (!literal) return null
    return (await assetAt(root, literal)) ?? (await assetAt(root, spacesRead(literal)))
}

/** `target` with its `%20`s read, as a markdown picture's address writes a name with a space; '' without any. */
function spacesRead(target: string): string {
    if (!/%[0-9a-f]{2}/i.test(target)) return ''
    try {
        return decodeURIComponent(target)
    } catch {
        return ''
    }
}

async function assetAt(root: string, clean: string): Promise<string | null> {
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
    const full = resolveInVault(root, rel)
    checkPlain(full)
    return new Uint8Array(await Bun.file(full).arrayBuffer())
}

/** Write raw bytes whole or not at all (atomicWrite.ts), so a reader never sees a half-written file. */
export async function writeBinaryAtomic(
    root: string,
    rel: string,
    bytes: Uint8Array,
): Promise<void> {
    const full = resolveInVault(root, rel)
    checkOutsideWrite(full)
    makeFolderFor(full)
    const before = fileKey(full)
    await keepingFileId(root, rel, () => replaceFileAtomic(full, bytes, { check: {} }))
    noteWritten(full, before)
}

/** Has `change` make the new bytes of a file out of its old ones, and writes them; null writes nothing. For links that
 *  follow a rename: a note's lines keep their author. Only for a
 *  file in the vault itself: fails when `rel` goes through a link, also one that a script puts there meanwhile, and when
 *  someone else writes the file in between. Nothing is written then. */
export async function changeBinary(root: string, rel: string, change: (bytes: Uint8Array) => Uint8Array | null): Promise<void> {
    const full = join(realpathSync.native(root), relative(resolve(root), resolveInVault(root, rel)))
    await access(full, constants.W_OK) // a read-only file stays so, as in writeNote
    const fh = await openPlain(full, constants.O_NOFOLLOW ?? 0)
    let bytes: Uint8Array
    let was: BigIntStats
    try {
        was = await fh.stat({ bigint: true })
        bytes = new Uint8Array(await fh.readFile())
    } finally {
        await fh.close()
    }
    const isStill = (at?: BigIntStats) => {
        const now = lstatSync(full, { bigint: true, throwIfNoEntry: false })
        if (at && !(at.ino === was.ino && at.dev === was.dev)) return false
        return !!now && now.ino === was.ino && now.dev === was.dev && now.mtimeNs === was.mtimeNs && now.size === was.size && realpathSync.native(full) === full
    }
    if (!isStill()) throw createError('ESTALE', `${rel} was replaced while it was read`, 409)
    const next = change(bytes)
    if (next === null) return
    checkOutsideWrite(full)
    const before = fileKey(full)
    await keepingFileId(root, rel, () => replaceFileAtomic(full, next, { mustExist: true, isStill, check: {} }))
    noteWritten(full, before)
    if (/\.md$/i.test(rel)) noteLinksFollowed(root, rel, new TextDecoder().decode(bytes), new TextDecoder().decode(next))
}

const LOCK_STALE_MS = 10_000
/** How long one that wants a lock waits for it. */
export const LOCK_WAIT_MS = 15_000
export const LOCK_POLL_MS = 20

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

/** Locks this process holds right now, by lock file path, with the token that marks each as ours and what runs in its
 *  folder.
 *  A process that exits while holding one (a CLI command that fails with `process.exit` inside a
 *  hold) removes it on the way out, so other writers do not wait out the stale time. */
const heldLocks = new Map<string, { token: string; atLock: (work: (lock: string) => void) => void }>()
let exitHookSet = false
function releaseHeldLocksOnExit(): void {
    if (exitHookSet) return
    exitHookSet = true
    process.on('exit', () => {
        for (const { token, atLock } of heldLocks.values()) {
            try {
                atLock(lock => {
                    if (readFileSync(lock, 'utf8') === token) unlinkSync(lock)
                })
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
    // a yes to the write the lock is for does not cover a folder of locks that leads out of the vault
    const check = { replaces: true, own: true }
    const isTheirs = isLockInLinkedDaemon(root, path)
    if (!isTheirs) checkOutsideWrite(path, { ...check, ahead: true })
    // where the person's own link leads, and nowhere that a link put on the way there since does
    const daemon = join(resolve(root), '.daemon')
    const folder = isTheirs ? join(leadsTo(daemon), relative(daemon, dirname(path))) : undefined
    if (isTheirs) statSync(daemon) // a link that leads nowhere, as to a disk that is not there, gets nothing made
    if (folder === undefined) makeFolderFor(path, check)
    else makeHeld(folder, () => movedMeanwhile(path))
    const atLock = <R>(work: (lock: string) => R): R => {
        if (folder === undefined) return work(path)
        const done = standIn(folder, real => (isSamePlace(real, folder) ? { result: work(basename(path)) } : undefined))
        if (!done) throw movedMeanwhile(path)
        return done.result
    }
    const token = `${process.pid} ${crypto.randomUUID()}`
    const deadline = Date.now() + LOCK_WAIT_MS
    for (;;) {
        try {
            if (isTheirs) atLock(lock => writeFileSync(lock, token, { flag: 'wx' }))
            else writeChecked(path, token, { ...check, ahead: true, flag: 'wx' })
            break
        } catch (e) {
            if (!lockCreateBusy(e)) throw e
        }
        let stale = false
        try {
            stale = atLock(lockIsStale)
        } catch {
            /* released or taken over meanwhile: try again */
        }
        if (stale && atLock(lock => takeOverLock(lock, beforeTakeover))) continue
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
    const renew = (lock: string): boolean => {
        if (!isOurs(lock)) return false
        const now = new Date()
        try {
            utimesSync(lock, now, now)
        } catch {
            /* a drive that lets nobody set a time: the lock is ours until another takes it over */
        }
        // read again: the lock may have been taken between the first read and the renewal
        return isOurs(lock)
    }
    const stillHeld = (): boolean => {
        try {
            return atLock(renew)
        } catch {
            return false // the lock, or its folder, is gone
        }
    }
    releaseHeldLocksOnExit()
    heldLocks.set(path, { token, atLock })
    try {
        return await fn(stillHeld)
    } finally {
        if (heldLocks.get(path)?.token === token) heldLocks.delete(path)
        try {
            atLock(lock => isOurs(lock) && removeLock(lock, isOurs))
        } catch {
            /* its folder is gone, and the lock with it */
        }
    }
}

/** The files in the folder `dir` that a living holder has locked right now ({@link withFileLock}), by name. */
export function lockedIn(root: string, dir: string): string[] {
    const abs = resolveInVault(root, dir)
    let names: string[]
    try {
        names = readdirSync(abs)
    } catch {
        return [] // no lock was ever made
    }
    return names
        .filter(n => n.startsWith('.') && n.endsWith('.lock'))
        .filter(n => {
            try {
                return !lockIsStale(join(abs, n))
            } catch {
                return false // released meanwhile
            }
        })
        .map(n => n.slice(1, -'.lock'.length))
}

/** Create a vault-relative file, whole or not at all; false when there is one already. */
export async function createBinary(root: string, rel: string, bytes: Uint8Array): Promise<boolean> {
    const full = resolveInVault(root, rel)
    checkOutsideWrite(full, { replaces: true })
    makeFolderFor(full, { replaces: true })
    return createFileAtomic(full, bytes, { check: { replaces: true } })
}

/** Delete a vault-relative file for good (no trash): for the app's own working files, never a user's. */
export async function removeFile(root: string, rel: string): Promise<void> {
    const full = resolveInVault(root, rel)
    try {
        atChecked(full, { replaces: true }, at => rmSync(at, { force: true }))
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    }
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
    checkOutsideWrite(named, { ahead: true })
    const full = realpathSync(named)
    afterResolve?.()
    const changed = () => createError('ECHANGED', `${rel} changed while it was being edited`, 409)
    if (worksForAgent()) {
        return atChecked(named, {}, (at, stands) => {
            const fd = openAt(at, stands, constants.O_WRONLY | constants.O_APPEND)
            try {
                if (fstatSync(fd).size !== expectedSize) throw changed()
                writeFileSync(fd, bytes)
            } finally {
                closeSync(fd)
            }
        })
    }
    // no O_CREAT: a file that vanished since resolve is an error, never a fresh empty file
    const fh = await open(full, constants.O_WRONLY | constants.O_APPEND)
    try {
        if ((await fh.stat()).size !== expectedSize) throw changed()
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
    // a base is one by both parts of its ending
    const dot = name.endsWith(BASE_EXT) ? name.length - BASE_EXT.length : name.lastIndexOf('.')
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

/** The longest file name, in bytes, that every disk Bismuth runs on takes. */
const NAME_MAX_BYTES = 255
/** What the longest sidecar adds to a name (`sidecarPairs`). */
const SIDECAR_MAX_BYTES = Buffer.byteLength('.pagestate.json')
const STAMP_BYTES = Buffer.byteLength(`${Date.now()}-`)

/** The name `base` has in the trash after its stamp. One too long for the stamp and for what a sidecar adds loses the
 *  end of its stem; the extension stays, since it tells which sidecars a restore carries back. */
export function trashName(base: string): string {
    const room = NAME_MAX_BYTES - STAMP_BYTES - SIDECAR_MAX_BYTES
    if (Buffer.byteLength(base) <= room) return base
    const ext = /(?:\.[a-z0-9]{1,10}){1,3}$/i.exec(base)?.[0] ?? ''
    let stem = ''
    let left = room - ext.length
    // by code point: half of a surrogate pair is no file name
    for (const char of base.slice(0, base.length - ext.length)) {
        left -= Buffer.byteLength(char)
        if (left < 0) break
        stem += char
    }
    return stem + ext
}

/** The same stamped `.trash/<ms>-<basename>` scheme `deleteEntry` uses, shared so an orphan
 *  companion evicted mid-carry (see `carrySidecars`) lands in the SAME trash a person already
 *  knows to look in, recoverable the same way any other deleted file is. */
function stampedTrashPath(base: string): string {
    lastTrashStamp = Math.max(Date.now(), lastTrashStamp + 1)
    return `.trash/${lastTrashStamp}-${trashName(base)}`
}

const trashIsLink = (moved?: string): string =>
    `the trash of this vault is a link to files that decide what the daemon runs; remove the link first${moved ? `; ${moved}` : ''}`


/** Throws when `.trash` is a link to process definitions: a note sent there would become one that the daemon runs. */
function checkTrash(root: string): void {
    if (isLinkToProtected(root, '.trash')) throw createError('EINVAL', trashIsLink(), 409)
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
    for (const folder of ['.daemon/pages/.state', '.daemon/pages/.triggers']) {
        if (!lstatSync(join(root, folder), { throwIfNoEntry: false })?.isSymbolicLink()) continue
        // a link that cannot be judged may be the person's own, and is not to be removed
        assertKeptKnown(root, folder)
        if (isStrayLink(root, folder)) throw createError('EINVAL', `${folder} is a link to another folder; remove the link first`, 409)
    }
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
 *  allowed: the entry, and each sidecar. What goes to the trash is named without its stamp,
 *  which is another at every try. Returns where the folders of these lead, which is where the renames take place. */
function checkMoved(root: string, from: string, to: string, toTrash: boolean, ahead = false): Places {
    ;[from, to] = [plainPath(root, from), plainPath(root, to)]
    const inTrash = (path: string) => `.trash/${basename(path)}`
    const paths = [from, toTrash ? inTrash(from) : to]
    if (!statSync(join(root, from), { throwIfNoEntry: false })?.isDirectory()) {
        for (const p of sidecarPairs(from, to)) {
            if (!existsSync(join(root, p.from))) continue
            paths.push(p.from, toTrash && dirname(p.to) === '.trash' ? inTrash(p.from) : p.to)
            if (p.kind === 'content' && existsSync(join(root, p.to)) && !sameFile(join(root, p.from), join(root, p.to))) paths.push(inTrash(p.to))
        }
        const trigger = `.daemon/pages/.triggers/${pageSlugOf(from)}`
        if (PAGE_MD_RE.test(from) && existsSync(join(root, trigger))) paths.push(trigger)
    }
    const places = checkedPlaces(paths.map(p => join(root, p)), { replaces: true, moves: true, ahead })
    return new Map(paths.map((p, i) => [dirname(p), places[i]!]))
}

/** The check that {@link deleteEntry} makes of `path` and its sidecars, for a command that writes something else first. */
export function checkDelete(root: string, path: string): void {
    checkMoved(root, path, stampedTrashPath(basename(path)), true, true)
}

/** Makes the folder of `rel` where the move was checked to put it. */
function makePlace(root: string, rel: string, places: Places): void {
    const [place] = places.has(dirname(rel)) ? [places.get(dirname(rel))!] : checkedPlaces([join(root, rel)], { replaces: true, ahead: true, moves: true })
    refuseLinkToNothing(dirname(join(root, rel)))
    makeHeld(place!, () => movedMeanwhile(rel))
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
    places: Places,
    beforeRename?: BeforeRename,
): void {
    const pairs = wasDir ? [] : sidecarPairs(from, to)
    const carried: typeof pairs = []
    // A page LEAVING `.daemon/pages/` (trash or move-out) can't be triggered anymore — drop any
    // pending trigger for its slug so the daemon never fires an action for a page that's gone.
    if (!wasDir && PAGE_MD_RE.test(from) && !PAGE_MD_RE.test(to)) {
        try {
            removeState(root, `.daemon/pages/.triggers/${pageSlugOf(from)}`, places, beforeRename)
        } catch {
            /* best-effort */
        }
    }
    for (const { from: f, to: t, kind } of pairs) {
        try {
            const fAbs = join(root, f)
            if (!existsSync(fAbs)) continue
            const tAbs = join(root, t)
            // in a folder of the person's own that the state is kept in, a file of theirs may have that name
            if ([f, t].some(p => dirname(p) === PAGE_STATE && !isKeptOurs(root, PAGE_STATE, basename(p), isPageState))) continue
            // nothing tells whose the file is, and the move would replace it
            if (dirname(t) === PAGE_STATE && isKeptUnknown(root, PAGE_STATE) && existsSync(join(root, t))) continue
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
                    makePlace(root, trashPath, places)
                    renameInVault(root, t, trashPath, places, beforeRename)
                    noteTrashed(root, trashPath, t)
                } else removeState(root, t, places, beforeRename)
            }
            makePlace(root, t, places)
            renameInVault(root, f, t, places, beforeRename)
            carried.push({ from: f, to: t, kind })
        } catch (e) {
            // best-effort: the note/file operation itself already succeeded
            console.error(`[files] could not carry ${f} along`, e)
        }
    }
    // once all have gone, so that none of them counts as a file beside another
    for (const p of carried) noteTrashed(root, p.to, p.from)
    // What a save remembers about each name goes along, whether or not a sidecar is there: a new file made
    // at an old name is never taken for the one that left it.
    for (const p of [{ from, to }, ...pairs]) noteMoved(resolve(root, p.from), resolve(root, p.to))
}

/** Every rename of an entry of the vault, by plain names that the caller has checked, in the folders it found at
 *  `places`. One that is not among those is looked up, and checked, here. */
export function renameInVault(root: string, from: string, to: string, places?: Places, beforeRename?: BeforeRename): void {
    tellWrite(join(root, from), join(root, to))
    renamePlain(root, from, to, places, beforeRename)
    moveLedgers(root, from, to)
}

function renamePlain(root: string, from: string, to: string, places?: Places, beforeRename?: BeforeRename): void {
    if (canHoldBoth()) {
        const missing = [from, to].filter(p => !places?.has(dirname(p)))
        const found = missing.length > 0 ? checkedPlaces(missing.map(p => join(root, p)), { replaces: true, ahead: true, moves: true }) : []
        return renameHeld(root, from, to, { places: new Map([...(places ?? []), ...missing.map((p, i) => [dirname(p), found[i]!] as const)]), beforeRename })
    }
    try {
        renameGuarded(root, from, to, { freeName: rel => uniqueAssetPath(root, rel), trashName: stampedTrashPath, trashRefusal: trashIsLink, beforeRename })
    } catch (e) {
        if (e instanceof RefusedMove && e.nowAt !== undefined) noteMoved(resolve(root, from), resolve(root, e.nowAt))
        throw e
    }
}

/** Removes a file of the app's own bookkeeping. It gets another name first, which tells whether it is the one meant: a
 *  script can lead its folder to files that decide what the daemon runs. */
function removeState(root: string, rel: string, places: Places, beforeRename?: BeforeRename): void {
    const there = lstatSync(join(root, rel), { throwIfNoEntry: false })
    if (!there || there.isDirectory()) return
    const gone = `${dirname(rel)}/.${crypto.randomUUID()}.gone`
    renameInVault(root, rel, gone, places, beforeRename)
    rmSync(join(root, gone), { force: true })
}

/** Sends to `.trash` what a person made that stands at a sidecar name of `to`, when the sidecar of `from` is
 *  about to take that name. Throws when it cannot. */
function trashOrphans(root: string, from: string, to: string, places: Places, beforeRename?: BeforeRename): void {
    for (const { from: f, to: t, kind } of sidecarPairs(from, to)) {
        const [fAbs, tAbs] = [join(root, f), join(root, t)]
        if (kind !== 'content' || !existsSync(tAbs) || sameFile(fAbs, tAbs)) continue
        // left to `carrySidecars` when it has nothing to put in its place
        if (!existsSync(fAbs)) continue
        checkTrash(root)
        const trashPath = stampedTrashPath(basename(t))
        makePlace(root, trashPath, places)
        renameInVault(root, t, trashPath, places, beforeRename)
        noteTrashed(root, trashPath, t)
    }
}

export function deleteEntry(
    root: string,
    path: string,
    asked?: string,
    beforeRename?: BeforeRename,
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
    const places = checkMoved(root, path, trashPath, true)
    makePlace(root, trashPath, places)
    // asked before it moves: a relative link leads nowhere from the trash
    const wasDir = statSync(fromAbs).isDirectory()
    const noteMove = movingDefinition(fromAbs, join(root, trashPath))
    renameInVault(root, path, trashPath, places, beforeRename)
    noteMove()
    // Sidecars ride into the trash under the SAME stamped name, so a later restore
    // (moveEntry(trashPath, to)) carries them back to the restored path automatically.
    carrySidecars(root, path, trashPath, wasDir, places, beforeRename)
    noteTrashed(root, trashPath, path)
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
    checkOutsideWrite(abs, { ahead: kind === 'file' })
    forgetNote(abs)
    if (kind === 'dir') {
        makeFolder(abs)
    } else {
        makeFolderFor(abs)
        try {
            writeChecked(abs, '', { flag: 'wx' })
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw createError('EEXIST', `already exists: ${path}`, 409)
            throw e
        }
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
 * AppError; returns both absolute paths, and where their folders lead.
 */
export function checkMove(root: string, from: string, to: string): { fromAbs: string; toAbs: string; places: Places } {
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
        // A link is not the file it leads to: renamed over it, only the link would be left.
        let sameFile = false
        try {
            const fromStat = lstatSync(fromAbs)
            const toStat = lstatSync(toAbs)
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
    return { fromAbs, toAbs, places: checkMoved(root, from, to, false) }
}

export function moveEntry(root: string, from: string, to: string, beforeRename?: BeforeRename): void {
    ;[from, to] = [plainPath(root, from), plainPath(root, to)]
    const { fromAbs, toAbs, places } = checkMove(root, from, to)
    checkFolder(root, from)
    checkFolder(root, to)
    checkPageFolders(root, from, to)
    makePlace(root, to, places)
    // asked before it moves: once it has, something else may move or delete it
    const wasDir = statSync(fromAbs).isDirectory()
    const moved = entryAt(fromAbs)
    const noteMove = movingDefinition(fromAbs, toAbs)
    renameInVault(root, from, to, places, beforeRename)
    // Ink that a file gone earlier left at the new name must not become this one's: where it cannot go to
    // the trash, the move is put back, unless something else has the file by now.
    try {
        if (!wasDir) trashOrphans(root, from, to, places, beforeRename)
    } catch (e) {
        if (isSame(entryAt(toAbs), moved)) {
            renameInVault(root, to, from, places, beforeRename)
            throw e
        }
        console.error(`[files] the ink left at ${to} could not go to the trash`, e)
    }
    noteMove()
    // Image-markup sidecars follow their file (and restores carry them back — see
    // carrySidecars). Co-located .draw sidecars inside a moved directory moved with it already.
    carrySidecars(root, from, to, wasDir, places, beforeRename)
    noteTrashed(root, to, from)
}
