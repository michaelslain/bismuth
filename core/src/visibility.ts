// core/src/visibility.ts
// Per-file/folder AI visibility: an HONESTY boundary (not a security boundary) that
// keeps the daemon + in-app chat's own tool calls from reading a marked note. See
// docs/vault/visibility.md for the full threat model — restated briefly: this never
// restricts the vault owner (editor/FileTree/graph/CLI) or their own interactive
// terminal Claude sessions, only the app's own daemon + chat sessions.
//
// Storage: a file's frontmatter `visibility: "chat-only" | "hidden"` (absent = INHERIT,
// not "visible" — this is what makes folder inheritance work); a folder's entry in the
// `.settings` `folderVisibility: {folderPath: "chat-only"|"hidden"}` map (folders have
// no frontmatter of their own). Settings are read through `readVaultSettingsDoc`
// (`@bismuth/memory`): `.settings`, else `.settings/settings.yaml`, else a root `settings.yaml`.
//
// One walk serves every caller: core, the CLI and the daemon (which imports this module and
// passes the `daemon` channel).
//
// Isolated and pure (the resolvers) so they're fully unit-testable, mirroring
// daemonViz.nodeVisualState. `buildDenyPaths` is the one I/O entry point, walking the
// vault + settings to produce a deny-list; the list is NOT cached — visibility is resolved
// fresh from the file's CURRENT path every time, so a note moved into or out of a
// restricted folder re-resolves instantly with no migration step. Only the level in the text of
// a file is remembered, until the file changes (`levelsRead`).
//
// The discovery walk is the whole enforcement surface — every consumer (Claude's
// managedSettings/sandbox, the CLI/MCP gate, isDeniedPath's live checks) only ever restricts
// what THIS walk found, so a file it misses is unprotected everywhere. See listVisibilityFiles
// and buildDenyPaths' doc comments for the extension/frontmatter/stem-inheritance fixes.
import { spawnSync } from 'node:child_process'
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readdirSync, readlinkSync, readSync, realpathSync, statSync, type BigIntStats, type Dirent, type Stats } from 'node:fs'
import { access, lstat, open, readdir, readlink, realpath, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { winSegment } from './winSegment'
import { toPosix } from './posixPath'
import { FRONTMATTER_REGEX, parseFrontmatterData } from './frontmatter'
import { isBasePath } from './bases/basePath'
import { outsideWritesFile } from './outsideWriteStore'
import { bismuthHome, movesFileOf, vaultCacheKey } from './bismuthHome'
import { allStates, hasClosed, hiddenErrorsPath, NOW_STORE, OLD_STORE, oldCopiesFolder } from './oldCopies/places'
import { readFolderVisibilityResult, readFolderVisibilitySync } from './folderVisibility'
import { outsideLinks, type OutsideLinks } from './outsideLinks'
import { ownPlace } from './ownName'
import { otherVaults, otherVaultsCheck, protectedPlaces } from './strayLink'
import { ownerTokenDenyPaths } from './ownerToken'
import { runRecordPath, shellRecordPath, shellRegistryDir } from './runRegistry'
import { OTHERS_SHUT } from './shellKey'
import { trashLedgerDir, trashLedgerFile, trashOrigins, type TrashOrigin } from './trashOrigins'
import { modConsentDir } from './mods/modConsent'
import { hasAgentSettings, readyAgentSettingsDir } from './claudeArgs'
import { asideFolder, copiesFolder, copiesOf, copyRecordsDir, readyAsideFolder, strayCheck, strayCopies } from './hiddenFreeCopy'
import { mapWithConcurrency } from './concurrency'
import { foldCase, nameFoldFor, type NameFold } from './diskNames'
import { claudeProjectDirs, decodeText, isNoFile, NO_WAIT, NOT_A_FILE, readChatVisibility, restrictedChatFiles } from '@bismuth/memory'

/** What parts the names of a path. A backslash is part of a name anywhere but on Windows. */
const SEPARATORS = sep === '/' ? '/' : /[\\/]/
/** Where the absolute path `path`, written in `from`, starts: on Windows one without a drive is on that of `from`. */
const rootOf = (path: string, from: string) => (/^[\\/](?![\\/])/.test(path) ? parse(resolve(from)).root : parse(path).root)

export type Visibility = 'all' | 'chat-only' | 'hidden'
/** A file's own explicit frontmatter value; `undefined` = absent = inherit. */
export type FileVisibility = Visibility | undefined
/** Which consumer is asking — the two enforcement channels named in the plan. */
export type VisibilityChannel = 'chat' | 'daemon'

function isVisibilityLiteral(v: unknown): v is Visibility {
    return v === 'all' || v === 'chat-only' || v === 'hidden'
}

/** Ancestor folder paths of `path`, deepest-first. `includeSelf` treats `path` itself
 *  as a folder — used to resolve a DIRECTORY's own effective visibility (its own
 *  `folderVisibility` entry counts before its parents'). For a FILE, pass `false` so
 *  only its containing folders (not the file path itself) are considered. */
function ancestorFolders(path: string, includeSelf: boolean): string[] {
    const segs = path.split('/').filter(Boolean)
    const dirSegs = includeSelf ? segs : segs.slice(0, -1)
    const out: string[] = []
    for (let i = dirSegs.length; i > 0; i--)
        out.push(dirSegs.slice(0, i).join('/'))
    return out
}

/** The folder rules under the keys the disk gives them: names that are one name to the disk are one key,
 *  and the stricter rule of two such keys holds. Made once per map and fold. */
const foldedRules = new WeakMap<object, WeakMap<NameFold, Record<string, Visibility>>>()

function foldRules(rules: Record<string, Visibility>, fold: NameFold): Record<string, Visibility> {
    let byFold = foldedRules.get(rules)
    if (!byFold) foldedRules.set(rules, (byFold = new WeakMap()))
    let out = byFold.get(fold)
    if (!out) {
        out = Object.create(null) as Record<string, Visibility> // a folder may be named `constructor`
        for (const [k, v] of Object.entries(rules)) {
            const key = fold(k)
            const had = out[key]
            if (had === undefined || VISIBILITY_RANK[v] > VISIBILITY_RANK[had]) out[key] = v
        }
        byFold.set(fold, out)
    }
    return out
}

/** The rule on the nearest of `folders` (deepest first) that has one. With a `fold`, a folder and a key
 *  match when the disk reads their names as one. */
function nearestRule(
    folders: string[],
    rules: Record<string, Visibility>,
    fold?: NameFold,
): Visibility | undefined {
    const byName = fold ? foldRules(rules, fold) : rules
    for (const folder of folders) {
        const key = fold ? fold(folder) : folder
        if (Object.hasOwn(byName, key)) return byName[key]
    }
    return undefined
}

/**
 * Resolve a FILE's effective visibility: an explicit frontmatter value wins; else the
 * nearest ancestor folder's `folderVisibility` entry (deepest wins); else "all". Pure —
 * no I/O, so a stray `visibility: "all"` inside an otherwise-hidden folder is honored
 * as an explicit per-file override (see docs/vault/visibility.md for the tradeoff vs.
 * a "folder is a hard floor" policy). Given the `fold` of the vault's disk, a folder is
 * matched to a rule the way the disk matches the two names.
 */
export function resolveVisibility(
    path: string,
    fileVisibility: FileVisibility,
    folderVisibility: Record<string, Visibility>,
    fold?: NameFold,
): Visibility {
    if (isVisibilityLiteral(fileVisibility)) return fileVisibility
    return nearestRule(ancestorFolders(path, false), folderVisibility, fold) ?? 'all'
}

/**
 * Resolve a FOLDER's own effective visibility (folders have no frontmatter, so there is
 * no "explicit value" tier beyond the folder's own `folderVisibility` entry): its own
 * entry wins, else its ancestors' (deepest wins), else "all". Pure — no I/O. Given the
 * `fold` of the vault's disk, a folder is matched to a rule the way the disk matches the two names.
 */
export function resolveFolderVisibility(
    path: string,
    folderVisibility: Record<string, Visibility>,
    fold?: NameFold,
): Visibility {
    return nearestRule(ancestorFolders(path, true), folderVisibility, fold) ?? 'all'
}

/** The rule written for the folder `path` itself, or undefined when none is. With a `fold`, a key matches
 *  when the disk reads its name as the folder's. */
export function ownFolderRule(
    path: string,
    folderVisibility: Record<string, Visibility>,
    fold?: NameFold,
): Visibility | undefined {
    return nearestRule([path], folderVisibility, fold)
}

/** Chat may read anything except explicitly hidden notes (chat-only files ARE visible
 *  to chat — that's the tier's whole point). */
export function isVisibleToChat(v: Visibility): boolean {
    return v !== 'hidden'
}

/** The daemon (and memory recall) may only read notes with NO restriction at all. */
export function isVisibleToDaemon(v: Visibility): boolean {
    return v === 'all'
}

export function isVisibleToChannel(
    v: Visibility,
    channel: VisibilityChannel,
): boolean {
    return channel === 'chat' ? isVisibleToChat(v) : isVisibleToDaemon(v)
}

/**
 * Thrown when the walk cannot enumerate what this vault restricts. Distinct from an ordinary error
 * so callers can tell "the vault said nothing is hidden" from "the vault did not say". See
 * {@link DenyPlan}.
 */
export class VisibilityUndeterminedError extends Error {
    constructor(reason: string) {
        super(reason)
        this.name = 'VisibilityUndeterminedError'
    }
}

/**
 * Upper bound on directory entries the walk will consider. Symlinked directories are followed
 * (see listVisibilityFiles), and following links makes the reachable set a graph rather than a
 * tree: N sibling links into a directory holding N more can multiply out far past the file count.
 * Cycles are caught exactly (the descent chain below); this bounds the acyclic-but-huge shapes,
 * and a vault that hits it is UNDETERMINED, not empty.
 */
export const MAX_WALK_ENTRIES = 200_000

/** Walk bounds, overridable per call. `maxEntries` exists so the budget MECHANISM can be exercised
 *  at a small bound instead of by materializing 200k reachable entries; production callers pass
 *  nothing and get {@link MAX_WALK_ENTRIES}. A test that sets the bound cannot also be the thing
 *  that pins it — the default is asserted independently. */
export interface WalkLimits {
    maxEntries?: number
    /** Leaves out what the other vaults hide of a file that has a second name there. */
    isAlone?: boolean
    /** Filled with the real place of each file and folder under the root, of what a link that leads to nothing yet
     *  names, and of the settings, git folder and run records when they are links. The value is whether the
     *  root's own rules show it. */
    places?: Map<string, boolean>
}

/** One walked file: its vault-relative path, and the absolute path with every symlinked DIRECTORY
 *  on the way to it resolved. */
interface WalkedFile {
    rel: string
    canonicalAbs: string
    /** The file a symlink leads to, resolved. Only on an entry that is itself a link. */
    target?: string
    /** A link that leads to nothing yet, to `target` where that is known. */
    dangling?: true
    /** A hidden folder that could not be listed, in place of its files. */
    closed?: true
    /** A note that another vault hides. */
    hidden?: true
    /** Set for what no rule can name by the path the walk took, or what leads to such a thing. */
    odd?: Odd
}

/** Something with a name that is no text in UTF-8, judged by the bytes of its path. */
interface Odd {
    /** What is read for it. */
    at: Buffer
    /** The folder of the vault above it that a rule can name, closed whole when it is hidden. `real` is where that is. */
    in?: { rel: string; real?: string }
    /** Where it really is, when what is around it there is to be closed for it too: the folder above it that a rule
     *  can name. */
    end?: Buffer
    /** A link with a name that is text, which has a rule of its own. */
    isNamed?: true
}

/** A hidden file that no rule can name, in a folder that cannot be closed for it: the folder, and its name as far
 *  as it reads. */
type Unnamed = { folder: string; name: string }

/** What a walk notes of the names that are no text. `pseudo` are the paths it took by way of such a name, under which
 *  no rule of the vault names anything. */
type Odds = { unnamed: Unnamed[]; pseudo: Set<string> }

/**
 * Walk EVERY regular file under `root` — any extension, any directory, INCLUDING
 * dot-directories (a note stashed in `.stash/` or similar is still a note; excluding
 * dot-directories was a verified leak). Skips only two names: `.git` (handled as its own
 * subtree deny by sandboxDenyRead — not walked as vault content) and `.settings` (Bismuth's own
 * config, file or interim-directory shape, never vault content).
 *
 * The OLD version of this walk surfaced only an extension allowlist (`.md`/`.draw`/`.sheet`/
 * `.yaml`/`.yml` + a few image/pdf types) — so a `.txt`/`.json`/`.csv` file living in a folder
 * the user marked `hidden` was invisible to this walk and therefore unenforced on every channel,
 * even though the sidebar badged its FOLDER as hidden. Widening to every extension is what makes
 * the folder cascade (in buildDenyPaths) a hard floor instead of a suggestion.
 *
 * SYMLINKED DIRECTORIES are followed. `Dirent.isDirectory()` is false for a link that points at a
 * directory, so such an entry used to be pushed as a FILE; readOwnVisibility then hit EISDIR and
 * returned undefined, and the entire subtree behind the link — including files carrying an explicit
 * `visibility: hidden` — produced no deny entry at all while reading fine through the link's path.
 * Following them means the reachable set is a graph, so two bounds apply: the descent CHAIN of
 * canonical directory paths catches a link back to an ancestor exactly, and MAX_WALK_ENTRIES bounds
 * the rest. A link is followed once per distinct path it is reachable at, on purpose — each spelling
 * needs its own deny entry.
 *
 * FAILURE IS NOT EMPTINESS. A readdir that fails is a subtree we cannot see into, and this walk is
 * the whole enforcement surface: returning what we did manage to read would report a SHORTER
 * restricted list than the truth, which every consumer reads as "less is hidden". So it throws
 * {@link VisibilityUndeterminedError} instead. The one exception is a subtree that has ENOENT'd
 * out from under us mid-walk — it existed when its parent was listed and does not now, so there is
 * nothing behind it to miss. (ENOENT on the ROOT is not that case: the vault we were asked about is
 * not there, which is a question we cannot answer rather than an answer of "nothing".) The other is a
 * folder that the sandbox of this very process shuts and `hiddenFolder` says a rule hides, by this path or by
 * another that leads to the same place: whatever it holds is hidden, so the folder stands for its files.
 */
async function listVisibilityFiles(
    root: string,
    canonicalRoot: string,
    maxEntries: number = MAX_WALK_ENTRIES,
    /** Filled with each folder that has a `.git`. */
    repos: WalkedFile[] = [],
    hiddenFolder: (rel: string, real: string) => boolean = () => false,
    /** Filled with each folder below the root that could be listed, and where it really is. */
    dirs: Map<string, string> = new Map(),
    /** Whether a rule of any level is on the folder or on one in it. */
    hasRule: (rel: string) => boolean = () => true,
    /** The names of the vault's disk: git opens `.GIT` where the disk ignores case. */
    fold: NameFold = nameFoldFor(canonicalRoot),
    /** What another vault hides, which is looked for in the folders that the walk passes by too. */
    elsewhere?: HiddenElsewhere,
    /** Takes in what is outside the vault, so that a change there is noticed. */
    outside?: OutsideLinks,
    /** Filled with what no rule can name. */
    odds: Odds = { unnamed: [], pseudo: new Set() },
): Promise<WalkedFile[]> {
    const out: WalkedFile[] = []
    let budget = maxEntries
    /** The real places of the folders a rule hides, and the shut folders no rule hides by the path walked. */
    const hiddenPlaces = new Set<string>()
    const shut: { place: string; error: VisibilityUndeterminedError }[] = []
    /** Those of them that no rule is on or in. */
    const bare: typeof shut = []
    let own: string[] | undefined
    const isPseudo = (rel: string) => Array.from(odds.pseudo).some(p => isWithin(rel, p))
    const spend = (): void => {
        if (--budget < 0) throw new VisibilityUndeterminedError(`vault has more than ${maxEntries} reachable entries (symlink fan-out?) — the walk stopped early`)
    }

    /** Judges `at`, the bytes of the path of something that no rule can name, which the walk calls `rel`. `isPassing`
     *  where only what is outside the vault counts, as in the folder of git. */
    const judgeOdd = async (at: Buffer, rel: string, held: Omit<Odd, 'at'>, chain: string[], isPassing: boolean): Promise<void> => {
        spend()
        const st = await lstat(at).catch(e => (isGone(e) ? ('gone' as const) : undefined))
        if (st === 'gone') return
        const text = at.toString()
        const odd = { at, ...held }
        /** What cannot be looked at counts as hidden. */
        const close = (): void => {
            out.push({ rel, canonicalAbs: text, closed: true, odd })
        }
        if (!st) return close()
        await outside?.odd(at, st.isDirectory())
        if (st.isSymbolicLink()) return oddLink(at, rel, chain, isPassing)
        if (st.isDirectory()) {
            const names = await readdir(at, { encoding: 'buffer' }).catch(async e => (isGone(e) || (await isShutByOther(e, at, LIST)) ? [] : undefined))
            if (!names) return close()
            for (const bytes of names) {
                const name = bytes.toString()
                const isGit = fold(name) === '.git'
                // the history of a repository there holds its notes
                if (isGit && held.in?.real !== undefined && hiddenFolder(held.in.rel, held.in.real)) close()
                await judgeOdd(inFolder(at, bytes), `${rel}/${name}`, held, chain, isPassing || isGit || name === '.settings')
            }
            return
        }
        if (st.isFile() && (!isPassing || (!isWithin(text, canonicalRoot) && !GIT_OBJECT.test(basename(text))))) out.push({ rel, canonicalAbs: text, odd })
    }

    /** The link at `at`, whose own name no rule can name. */
    const oddLink = async (at: Buffer, rel: string, chain: string[], isPassing: boolean): Promise<void> => {
        const to = await endByBytes(at)
        if (to.odd) return oddTarget(rel, at.toString(), to.odd, to.isFolder === true, chain, isPassing, false)
        const { real, isFolder } = to
        // nothing there, or judged at its own place
        if (real === undefined || isWithin(real, canonicalRoot)) return
        if (!isFolder) {
            out.push({ rel, canonicalAbs: at.toString(), target: real, odd: { at: Buffer.from(real) } })
            return
        }
        if (chain.includes(real)) return
        odds.pseudo.add(rel)
        if (hiddenFolder(splitRelPath(rel).dir, real)) out.push({ rel, canonicalAbs: real, closed: true, odd: { at: Buffer.from(real), end: Buffer.from(real) } })
        if (!isPassing) return walk(real, rel, real, [...chain, real])
        const entry = { name: basename(real), isFile: () => false, isDirectory: () => true, isSymbolicLink: () => false }
        return passBy(entry, rel, dirname(real), chain)
    }

    /** The link `rel`, at `link`, to `to`, a path that no rule can name. `isNamed` when one can name the link itself. */
    const oddTarget = async (rel: string, link: string, to: Buffer, isFolder: boolean, chain: string[], isPassing: boolean, isNamed: boolean): Promise<void> => {
        const isOut = !isWithin(to.toString(), canonicalRoot)
        // what is in the vault is judged at its own place, and only a name for the link leads to it by text
        if (!isOut && (isPassing || !isNamed)) return
        await outside?.odd(to, isFolder)
        if (!isFolder) {
            out.push({ rel, canonicalAbs: link, target: to.toString(), odd: { at: to, ...(isOut && { end: to }), ...(isNamed && { isNamed }) } })
            return
        }
        const key = to.toString('latin1')
        if (chain.includes(key)) return
        if (!isNamed) odds.pseudo.add(rel)
        // what is hidden by the path of the link is closed where it is as well
        await judgeOdd(to, rel, { ...(isNamed && { in: { rel } }), end: to }, [...chain, key], isPassing)
    }

    /** Judges each name in the folder `rel`, at the real place `real`, that is no text. */
    const oddIn = (rel: string, real: string, chain: string[], isPassing: boolean) => (at: Buffer, name: string) =>
        judgeOdd(at, rel ? `${rel}/${name}` : name, isPseudo(rel) ? { end: at } : { in: { rel, real } }, chain, isPassing)

    /** Closes what other vaults hide, for the link `rel` to `real`, a folder that holds the vault. */
    const closeElsewhere = async (rel: string, real: string): Promise<void> => {
        if (!elsewhere) return
        const places = elsewhere.places()
        if (!places) throw cannotTell(real, 'nothing tells what another vault hides')
        const relOf = (p: string) => `${rel}/${toPosix(relative(isWithin(p, real) ? real : parse(p).root, p))}`
        const close = (p: string): void => {
            out.push({ rel: relOf(p), canonicalAbs: p, closed: true })
        }
        // the vault goes by its own rules in a hidden folder too, and it may have been opened by a link in one
        const kept = [canonicalRoot, ...linksOn(root)]
        /** Closes `p`, or all beside the ways to the vault when it holds one. */
        const closeAround = async (p: string): Promise<void> => {
            if (kept.includes(p)) return
            if (!kept.some(k => isWithin(k, p))) return close(p)
            const listed = await outside?.folder(p, { isHidden: true })
            const beside = await readdir(p, { withFileTypes: true }).catch(e => {
                if (isGone(e)) return 'gone' as const
                throw cannotTell(p, e)
            })
            listed?.(beside)
            if (beside === 'gone') return
            // no rule can name it, and the folder it is in holds a way to the vault
            if (beside.some(e => e.name.includes(NO_TEXT))) {
                const names = await readdir(p, { encoding: 'buffer' }).catch(e => {
                    throw cannotTell(p, e)
                })
                for (const bytes of names) if (!isText(bytes) && (await holdsFile(inFolder(Buffer.from(p), bytes)))) odds.unnamed.push({ folder: p, name: bytes.toString() })
            }
            for (const { name } of beside) {
                const next = join(p, name)
                if (name.includes(NO_TEXT) && !(await lstat(next).catch(() => undefined))) continue
                const to = isLink(next) ? leadsTo(next) : undefined
                // a link there may lead back
                if (to === undefined || !(isWithin(to, canonicalRoot) || kept.some(k => isWithin(k, to)))) await closeAround(next)
            }
        }
        for (const p of places) await closeAround(p)
        // a note that hides itself, in a folder that no rule hides
        for (const p of await elsewhere.notes(outside)) if (!places.some(folder => isWithin(p, folder))) out.push({ rel: relOf(p), canonicalAbs: p, hidden: true })
        for (const u of elsewhere.unnamed()) if (!places.some(folder => isWithin(u.folder, folder))) odds.unnamed.push(u)
    }

    /** Looks through what the walk passes by, such as the folder of git, for files outside the vault: a script can leave a
     *  link there as well. Nothing else in it is listed. `seen` counts what was looked at. */
    const passBy = async (d: Entry, rel: string, canonDir: string, chain: string[], seen = { entries: 0 }): Promise<void> => {
        const at = join(canonDir, d.name)
        const isLink = d.isSymbolicLink()
        const to: LinkEnd | undefined = isLink ? await passedLink(canonDir, d.name) : { real: at }
        if (isLink) outside?.link(at, to?.real, endText(to), async () => endText(await passedLink(canonDir, d.name)), 'passed')
        // a link back into the vault is judged at its own place
        if (to?.isUnnamed) {
            out.push({ rel, canonicalAbs: at, closed: true })
            return
        }
        if (to?.odd) return oddTarget(rel, at, to.odd, to.isFolder === true, chain, true, !isPseudo(rel))
        if (to?.real === undefined || (isLink && isWithin(to.real, canonicalRoot))) return
        const { real, dangling } = to
        if (dangling) {
            out.push({ rel, canonicalAbs: at, target: real, dangling })
            return
        }
        const kind = isLink ? to.kind : d
        if (!kind?.isDirectory()) {
            const isFile = !kind || kind.isFile()
            if (isFile && !isWithin(real, canonicalRoot) && (isLink || !GIT_OBJECT.test(d.name))) out.push({ rel, canonicalAbs: at, ...(isLink && { target: real }) })
            return
        }
        if (chain.includes(real)) return
        // a folder that holds the vault, such as the root of the disk, opens nothing that `..` does not, and is not looked
        // through: all that other vaults hide is closed where it is
        if (isLink && isWithin(canonicalRoot, real)) return closeElsewhere(rel, real)
        if (elsewhere?.isHidden(real)) return walk(real, rel, real, [...chain, real])
        const listed = await outside?.folder(real, { isOfLinks: true })
        const inner = await access(real, constants.R_OK | constants.X_OK)
            .then(() => readdir(real, { withFileTypes: true }))
            .then(found => {
                listed?.(found)
                // outside the vault a file may be a hidden note too
                return textEntries(real, found, oddIn(rel, real, [...chain, real], true), outside)
            })
            .catch(async e => {
                if (e instanceof VisibilityUndeterminedError) throw e
                if (isGone(e)) {
                    listed?.('gone')
                    return []
                }
                listed?.()
                if (await isShutByOther(e, real, SEARCH)) return []
                // what is in it may open by its name: closed whole, where nothing else in the vault goes by what it holds
                if (!(!isLink && RUN_FOLDERS.includes(rel)) && !(await isShutByOther(e, real, LIST))) throw cannotTell(real, e)
                out.push({ rel, canonicalAbs: real, closed: true })
                return []
            })
        seen.entries += inner.length
        // too much to look through: closed, since nothing tells what is behind it
        if (seen.entries > maxEntries) {
            listed?.()
            out.push({ rel, canonicalAbs: real, closed: true })
        } else for (const e of inner) await passBy(e, `${rel}/${e.name}`, real, [...chain, real], seen)
    }

    const walk = async (
        absDir: string,
        relDir: string,
        canonDir: string,
        chain: string[],
    ): Promise<void> => {
        let entries
        const hiddenHere = relDir !== '' && hiddenFolder(relDir, canonDir)
        if (hiddenHere) hiddenPlaces.add(canonDir)
        // the walk of another vault goes by the rules of that one
        const listed = await outside?.folder(canonDir, elsewhere === nothingElsewhere ? {} : { rel: relDir, isHidden: hiddenHere && (!isOfApp(relDir, canonDir, canonicalRoot) || elsewhere?.isHidden(canonDir) === true) })
        // by its real place, since a link on the way may lead elsewhere by now
        const dir = relDir === '' ? absDir : canonDir
        try {
            entries = await readdir(dir, { withFileTypes: true })
        } catch (e) {
            // Vanished mid-walk: nothing behind it to miss. Anything else (EACCES, EIO, ELOOP…) is a
            // subtree that exists and is opaque to us — the honest answer is "we don't know".
            if (
                relDir !== '' &&
                (e as NodeJS.ErrnoException)?.code === 'ENOENT'
            ) {
                listed?.('gone')
                return
            }
            // EPERM is the sandbox's answer. EACCES is a `chmod`, which an agent can do to hide from the checks
            // what a folder holds, and outside a sandbox no folder is shut to begin with.
            const error = new VisibilityUndeterminedError(
                `cannot list ${relDir === '' ? 'the vault root' : relDir}: ${e instanceof Error ? e.message : String(e)}`,
            )
            if (relDir === '' || (e as NodeJS.ErrnoException)?.code !== 'EPERM' || !inShutShell()) throw error
            // closed by a rule of its own, by whichever path the walk met it
            own ??= [...worktreeFolders(root), ...runFolders(root)]
            if (own.some(p => isWithin(canonDir, p))) return
            listed?.()
            out.push({ rel: relDir, canonicalAbs: canonDir, closed: true })
            if (!hiddenHere) (hasRule(relDir) ? shut : bare).push({ place: canonDir, error })
            return
        }
        listed?.(entries)
        entries = await textEntries(dir, entries, oddIn(relDir, canonDir, chain, false), outside).catch(e => {
            throw e instanceof VisibilityUndeterminedError ? e : cannotTell(relDir || 'the vault root', e)
        })
        if (relDir !== '' && !isPseudo(relDir)) dirs.set(relDir, canonDir)
        for (const d of entries) {
            const isGit = fold(d.name) === '.git'
            if (isGit && !isPseudo(relDir)) repos.push({ rel: relDir, canonicalAbs: canonDir })
            if (isGit || d.name === '.settings') {
                // an agent's own commands go by the rules of the vault itself, wherever those are kept
                if (relDir === '' && !isGit) continue
                await passBy(d, relDir ? `${relDir}/${d.name}` : d.name, canonDir, chain)
                continue
            }
            spend()
            const rel = relDir ? `${relDir}/${d.name}` : d.name
            // denied as a folder, like `.git`: an agent's own sandbox cannot list it, and that must
            // not make the whole vault undetermined for the commands the agent runs
            const abs = join(absDir, d.name)
            if (RUN_FOLDERS.includes(rel)) {
                await passBy(d, rel, canonDir, chain)
                continue
            }
            if (d.isDirectory()) {
                const next = join(canonDir, d.name)
                await walk(abs, rel, next, [...chain, next])
                continue
            }
            if (d.isSymbolicLink()) {
                const at = join(canonDir, d.name)
                const end = await endOfLink(canonDir, d.name)
                const { real, isFolder, isUnnamed } = end
                outside?.link(at, real, endText(end), async () => endText(await endOfLink(canonDir, d.name)))
                if (isUnnamed) {
                    out.push({ rel, canonicalAbs: at, closed: true })
                    continue
                }
                if (end.odd) {
                    await oddTarget(rel, at, end.odd, isFolder === true, chain, false, !isPseudo(rel))
                    continue
                }
                if (real !== undefined && isFolder) {
                    if (chain.includes(real)) continue // link back onto our own descent: a cycle
                    await walk(abs, rel, real, [...chain, real])
                    continue
                }
                // A link to a FILE (or a broken link): one entry, which takes its target's level too
                // (applyLinkTargets).
                out.push({ rel, canonicalAbs: at, ...(real !== undefined && { target: real }), ...(isFolder === undefined && { dangling: true }) })
                continue
            }
            out.push({ rel, canonicalAbs: join(canonDir, d.name) })
        }
    }

    await walk(root, '', canonicalRoot, [canonicalRoot])
    // the sandbox shuts a folder that has no rule of its own only when it is a linked worktree, whose record is in a
    // git folder, of the vault or of a repository in it, which is shut as well. A shut folder that a rule hides may
    // be such a repository, and cannot be asked.
    const gits = () => [...gitHistoryPaths(root), ...repos.map(r => join(r.canonicalAbs, '.git')), ...hiddenPlaces]
    if (bare.length > 0 && !gits().some(closedToThisShell)) shut.push(...bare)
    for (const { place, error } of shut) if (!Array.from(hiddenPlaces).some(h => isWithin(place, h))) throw error
    return out
}

const cannotTell = (path: string, e: unknown) => new VisibilityUndeterminedError(`cannot look into ${path}: ${e instanceof Error ? e.message : String(e)}`)

const isGone = (e: unknown) => ['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException)?.code ?? '')

type Entry = Pick<Dirent, 'name' | 'isFile' | 'isDirectory' | 'isSymbolicLink'>

/** What a name that is no text in UTF-8 has in place of its odd bytes when it is read as one. Such a name finds nothing. */
const NO_TEXT = '\uFFFD'

const isText = (bytes: Buffer) => Buffer.from(bytes.toString()).equals(bytes)

const inFolder = (folder: Buffer, name: Buffer) => Buffer.concat([folder, Buffer.from(sep), name])

/** Those of `entries`, the listing of the folder `dir`, whose name is text. The others cannot be judged by a path, so
 *  `odd` is given the bytes of each. */
async function textEntries(dir: string, entries: Entry[], odd: (at: Buffer, name: string) => Promise<void>, outside?: OutsideLinks): Promise<Entry[]> {
    if (!entries.some(e => e.name.includes(NO_TEXT))) return entries
    // git may remove one meanwhile, which says nothing of the others
    const orGone = (e: unknown) => {
        if (!isGone(e)) throw e
        outside?.gone(dir)
    }
    const found: Entry[] = entries.filter(e => !e.name.includes(NO_TEXT))
    for (const bytes of (await readdir(dir, { encoding: 'buffer' }).catch(orGone)) ?? []) {
        const name = bytes.toString()
        if (!name.includes(NO_TEXT)) continue
        const at = inFolder(Buffer.from(dir), bytes)
        if (!isText(bytes)) {
            await odd(at, name)
            continue
        }
        const st = await lstat(at).catch(orGone)
        if (st) found.push({ name, isFile: () => st.isFile(), isDirectory: () => st.isDirectory(), isSymbolicLink: () => st.isSymbolicLink() })
    }
    return found
}

/** Whether `at` is a file or holds one, or may: one that cannot be looked at counts. */
async function holdsFile(at: Buffer): Promise<boolean> {
    try {
        const st = await lstat(at)
        if (!st.isDirectory()) return st.isFile()
        for (const name of await readdir(at, { encoding: 'buffer' })) if (await holdsFile(inFolder(at, name))) return true
        return false
    } catch (e) {
        return !isGone(e)
    }
}

/** The folder above `path` that is the nearest one a rule can name, and the first name below it, which is no text.
 *  A `path` that is text is its own folder. */
function namedAbove(path: Buffer): { folder: string; name: string } {
    const names: string[] = []
    for (let from = 1; from <= path.length; ) {
        const cut = path.indexOf(sep, from)
        const end = cut < 0 ? path.length : cut
        const name = path.subarray(from, end)
        if (!isText(name)) return { folder: `${sep}${names.join(sep)}`, name: name.toString() }
        names.push(name.toString())
        from = end + 1
    }
    return { folder: path.toString(), name: '' }
}

/** Where the link at `path` leads by the bytes of the names, for one with a name on the way that is no text. Empty
 *  where nothing opens. `odd` is an end that is no text. */
async function endByBytes(path: string | Buffer): Promise<LinkEnd> {
    try {
        const bytes = await realpath(path, { encoding: 'buffer' })
        const isFolder = (await stat(bytes)).isDirectory()
        return isText(bytes) ? { real: bytes.toString(), isFolder } : { odd: bytes, isFolder }
    } catch (e) {
        if (isGone(e) || ['ELOOP', 'ENAMETOOLONG'].includes((e as NodeJS.ErrnoException)?.code ?? '') || (await isShutOnTheWay(e, path))) return {}
        throw cannotTell(path.toString(), e)
    }
}

/** Whether `e` says that the link at `path` goes into a folder that another user or the sandbox keeps shut
 *  ({@link isShutByOther}): the last one that can be seen on the way to what it leads to. */
async function isShutOnTheWay(e: unknown, path: string | Buffer): Promise<boolean> {
    const above = (at: Buffer) => at.subarray(0, at.lastIndexOf(sep))
    let at: Buffer = Buffer.from(path)
    let rest: Buffer = Buffer.alloc(0)
    for (let links = 0; links < TOO_MANY_LINKS; ) {
        const st = await lstat(at).catch(() => undefined)
        if (st?.isSymbolicLink()) {
            const to = await readlink(at, { encoding: 'buffer' }).catch(() => undefined)
            if (!to) return false
            at = Buffer.concat([to.toString().startsWith(sep) ? to : inFolder(above(at), to), rest])
            rest = Buffer.alloc(0)
            links++
        } else if (st) return isShutByOther(e, at, SEARCH)
        else if (at.lastIndexOf(sep) > 0) {
            rest = Buffer.concat([at.subarray(at.lastIndexOf(sep)), rest])
            at = above(at)
        } else return false
    }
    return false
}

/** The permission to go through a folder, and to list it. */
const SEARCH = 0o1
const LIST = 0o4

/** Whether `e`, from a look into the folder at the real place `dir`, says that another user such as root, or the sandbox of
 *  this process, keeps it shut. A script can shut a folder of the person's own to have it passed by, and open it later.
 *  `needs` are the permission bits of the look. */
async function isShutByOther(e: unknown, dir: string | Buffer, needs: number): Promise<boolean> {
    const code = (e as NodeJS.ErrnoException)?.code
    if (code === 'EPERM') return true
    const st = code === 'EACCES' ? await stat(dir).catch(() => null) : null
    if (!st || st.uid === process.getuid?.()) return false
    // by its own mode: `e` may be of a folder above it, which was shut for a moment
    const mode = [process.getgid?.(), ...(process.getgroups?.() ?? [])].includes(st.gid) ? st.mode >> 3 : st.mode
    return (mode & needs) !== needs
}

/** More links than any system follows on one path. */
const TOO_MANY_LINKS = 64

/** More names than the way of any link that a person made has. A script can leave links that take thousands of looks. */
const TOO_MANY_LOOKS = 2_000

/** What reading a link says of a file that is none. Windows has more words for it, by the kind of disk. */
const NOT_A_LINK = process.platform === 'win32' ? ['EINVAL', 'UNKNOWN', 'EISDIR'] : ['EINVAL']

/** The bytes of the longest path that the system opens. */
const LONGEST_PATH = process.platform === 'darwin' ? 1024 : 4096

/** Where the link `name` in the folder at the real place `dir` leads, one step at a time, also when nothing is there yet:
 *  what is missing, a file on the way and a link round in a circle may each be a folder later. Undefined when it is gone,
 *  is longer than a path can be, or goes through a folder that another user keeps shut. Throws at a step that cannot be told, since the rest of the way would be a guess. */
async function followLink(dir: string, name: string): Promise<LinkEnd | undefined> {
    let at = dir
    let names = [name]
    let links = 0
    let looks = 0
    let isMissing = false
    while (names.length > 0) {
        const [next, ...rest] = names as [string, ...string[]]
        names = rest
        if (next === '' || next === '.') continue
        if (next === '..') {
            at = dirname(at)
            isMissing = false
            continue
        }
        if (isMissing) {
            // a script can leave thousands of names in a link
            const isLast = !rest.includes('..')
            at = join(at, next, isLast ? rest.join(sep) : '')
            if (isLast) names = []
            continue
        }
        const step = join(at, next)
        if (++looks > TOO_MANY_LOOKS) throw cannotTell(step, 'too long a way')
        let to: string
        try {
            const bytes = await readlink(step, { encoding: 'buffer' })
            if (!isText(bytes)) return await endByBytes(join(dir, name))
            to = bytes.toString()
        } catch (e) {
            if (e instanceof VisibilityUndeterminedError) throw e
            const code = (e as NodeJS.ErrnoException)?.code
            if (NOT_A_LINK.includes(code ?? '')) at = step
            else if (code === 'ENAMETOOLONG' && Buffer.byteLength(step) >= LONGEST_PATH) return { isUnnamed: true }
            else if (isGone(e) && links > 0) {
                at = step
                isMissing = true
            } else if (isGone(e) || (code === 'ENAMETOOLONG' && next.length > 255) || (await isShutByOther(e, at, SEARCH))) return undefined
            else throw cannotTell(step, e)
            continue
        }
        if (++links > TOO_MANY_LINKS) {
            // back up from there the way goes on, by links that would not be followed
            if (names.includes('..')) throw cannotTell(step, 'too many links')
            at = step
            isMissing = true
            continue
        }
        const { root } = parse(to)
        if (root) at = root
        names = [...to.slice(root.length).split(sep), ...rest]
    }
    // past this size the system opens nothing
    if (isMissing) return Buffer.byteLength(at) >= LONGEST_PATH ? undefined : { real: at, dangling: true }
    // as the disk spells it, and by its own name: it may have several
    return { real: await realpath(at).then(real => ownPlace(at, real), () => at) }
}

/** `isUnnamed`: the link opens something whose path is longer than the system takes, so no rule can name it there.
 *  `odd`: it opens something whose path is no text, at these bytes. */
type LinkEnd = { real?: string; isFolder?: boolean; dangling?: true; kind?: Stats; isUnnamed?: true; odd?: Buffer }

/** What tells one end of a link from another. */
const endText = (end: LinkEnd | undefined): string => JSON.stringify(end && [end.real, end.dangling, end.isFolder ?? end.kind?.isDirectory(), end.isUnnamed, end.odd?.toString('latin1')])

/** The end of the link `name`, in the folder at the real place `dir`, that leads to a path the system does not take. */
async function unnamedEnd(dir: string, name: string): Promise<LinkEnd | undefined> {
    const at = join(dir, name)
    // the names of the link itself may be too long as well, and then it opens nothing
    const isOpen = await stat(at).then(() => true, e => {
        if (isGone(e) || (e as NodeJS.ErrnoException).code === 'ENAMETOOLONG') return false
        throw cannotTell(at, e)
    })
    return isOpen ? { isUnnamed: true } : undefined
}

/** {@link followLink} with what is at the end. */
async function passedLink(dir: string, name: string): Promise<LinkEnd | undefined> {
    const to = await followLink(dir, name)
    if (to?.isUnnamed) return unnamedEnd(dir, name)
    if (to?.real === undefined || to.dangling) return to
    const { real } = to
    try {
        return { ...to, kind: await stat(real) }
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENAMETOOLONG') return unnamedEnd(dir, name)
        if (!isGone(e)) throw cannotTell(real, e)
        return to
    }
}

/** Where the link `name` in the notes leads, in the folder at the real place `dir`, and whether that is a folder.
 *  `isFolder` is undefined where nothing opens, and `real` too when nothing tells of the place. A script can shut a folder
 *  on the way for a moment to have the link taken for one to nothing, so then each step is looked at ({@link followLink}). */
async function endOfLink(dir: string, name: string): Promise<LinkEnd> {
    const look = async (path: string) => {
        const bytes = await realpath(path, { encoding: 'buffer' })
        if (!isText(bytes)) return { odd: bytes, isFolder: (await stat(bytes)).isDirectory() }
        const real = ownPlace(path, bytes.toString())
        // the place itself, for the link may lead elsewhere by now
        return { real, isFolder: (await stat(real)).isDirectory() }
    }
    try {
        return await look(join(dir, name))
    } catch (e) {
        if (e instanceof VisibilityUndeterminedError) throw e
        if ((e as NodeJS.ErrnoException)?.code === 'ENAMETOOLONG') return (await unnamedEnd(dir, name)) ?? {}
        // another error is of the disk or the system, and no script's doing
        if (!isGone(e) && (e as NodeJS.ErrnoException)?.code !== 'EACCES') return {}
    }
    const to = await followLink(dir, name)
    if (to?.isUnnamed) return (await unnamedEnd(dir, name)) ?? {}
    if (to?.real === undefined || to.dangling) return { ...to }
    const { real } = to
    // open again by now
    return look(real).catch(async e => {
        if (e instanceof VisibilityUndeterminedError) throw e
        if (isGone(e) || (await isShutByOther(e, dirname(real), SEARCH))) return {}
        throw cannotTell(real, e)
    })
}

/** The name of a file that git keeps a version in, of which there may be very many. */
const GIT_OBJECT = /^([0-9a-f]{38}|[0-9a-f]{62})$/

const HEAD_BYTES = 512
/** How long an empty base is given to be filled by a write under way before it counts as empty. */
const EMPTY_BASE_REREAD_MS = 50
export const MAX_FRONTMATTER_BYTES = 64 * 1024
/** Just the opening fence — cheap enough to run against every file the walk finds. */
const FRONTMATTER_OPEN_RE = /^---\r?\n/
/** The FULL frontmatter block (opening fence through closing fence) — mirrors
 *  frontmatter.ts's own FRONTMATTER_REGEX shape exactly, used only to check whether a closing
 *  fence already lies within whatever slice we've read so far. */
const FRONTMATTER_CLOSED_RE = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/

/** A text without the mark some programs start a file with. Text in two or four bytes a character that was read as UTF-8
 *  has a NUL beside each plain character, and what its mark became at the start: both go, so a rule in it still reads. */
function plainText(s: string): string {
    if (s.includes('\0')) return s.replace(/^[\ufeff\ufffd\0]+/, '').replaceAll('\0', '')
    return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s
}

/** Reads up to `max` bytes from the start of one file's content. */
type HeadReader = (max: number) => Promise<{ text: string; truncated: boolean }>

/** Takes what a file was when it was opened, or nothing for one that was gone. */
type SeenFile = (st?: Stats) => void

/** Read up to `maxBytes` from the START of a file — a partial read, never the whole file.
 *  `truncated` is true iff the file is longer than what was read, so the caller knows whether a
 *  bigger re-read could still reveal a closing fence this slice missed. */
async function readHeadBytes(
    absPath: string | Buffer,
    maxBytes: number,
    seen?: SeenFile,
    /** Told of a file that has more names than one. */
    onOpen?: (file: BigIntStats) => void,
): Promise<{ text: string; truncated: boolean }> {
    const fh = await open(absPath, constants.O_RDONLY | NO_WAIT).catch(e => {
        if (isGone(e)) seen?.()
        throw e
    })
    try {
        seen?.(await fh.stat())
        // the wide numbers take longer to make, and only a file with more names needs them
        if (onOpen && fstatSync(fh.fd).nlink > 1) onOpen(fstatSync(fh.fd, { bigint: true }))
        const buf = Buffer.alloc(maxBytes)
        const { bytesRead } = await fh.read(buf, 0, maxBytes, 0).catch(async (e: unknown) => {
            // a named pipe cannot be read from a place; asked here alone, as this runs for every note
            throw isNoFile(await fh.stat()) ? Object.assign(new Error('not a file'), { code: NOT_A_FILE }) : e
        })
        return {
            text: decodeText(buf.subarray(0, bytesRead)),
            truncated: bytesRead === maxBytes,
        }
    } finally {
        await fh.close()
    }
}

/** What a failed read of a file means: a file that is not there carries no value, and one that cannot
 *  be read (mode 000, a device error) reads as hidden, since an agent running as the same user could
 *  make it readable again. A named pipe holds nothing to hide. */
function unreadableVisibility(e: unknown): FileVisibility {
    const code = (e as NodeJS.ErrnoException | undefined)?.code
    return code === 'ENOENT' || code === 'ENOTDIR' || code === NOT_A_FILE ? undefined : 'hidden'
}

/** A `.base.jsonl` base carries its config (incl. `visibility`) as JSON on line 1. Fails CLOSED
 *  for a `.base.jsonl` path whose line 1 cannot be read or parsed; any other file that merely
 *  starts with `{` is not a base and yields no explicit value. A base with nothing in it, as one just
 *  created is, has no rule and nothing to hide: read as hidden, it would close the trash to agents. */
async function readJsonlBaseVisibility(
    path: string,
    readHead: HeadReader,
    headText: string,
    truncated: boolean,
): Promise<FileVisibility> {
    const isBase = isBasePath(path)
    const closed: FileVisibility = isBase ? 'hidden' : undefined
    let text = headText.trimStart()
    if (text === '' && !truncated) return undefined
    if (!text.includes('\n') && truncated) {
        try {
            const big = await readHead(MAX_FRONTMATTER_BYTES)
            text = plainText(big.text).trimStart()
            if (!text.includes('\n') && big.truncated) return closed
        } catch (e) {
            return unreadableVisibility(e)
        }
    }
    const nl = text.indexOf('\n')
    const line = (nl === -1 ? text : text.slice(0, nl)).trim()
    let data: unknown
    try {
        data = JSON.parse(line)
    } catch {
        return closed
    }
    if (data === null || typeof data !== 'object' || Array.isArray(data))
        return closed
    const o = data as Record<string, unknown>
    // A `.base.jsonl` path is a base by name: a typeless line 1 still carries its visibility.
    if (!isBase && o.type !== 'base') return undefined
    const v = o.visibility
    if (v === undefined || v === null || v === '') return undefined
    return isVisibilityLiteral(v) ? v : 'hidden'
}

/**
 * A file's OWN explicit `visibility:` value, read as cheaply as possible: a 512-byte head
 * covers essentially every real note's frontmatter block; only when that head is BOTH truncated
 * (there is more file beyond it) AND doesn't already contain a closing fence do we re-read up to
 * 64 KiB; if the fence is STILL not closed within 64 KiB the file reads as `hidden` (an uncapped
 * parser elsewhere could see a rule this bounded read cannot). Never throws — a non-frontmatter-shaped file costs one small read and
 * returns undefined ("no explicit value", the folder cascade decides). A file that cannot be read
 * (a mode-000 note) reads as `hidden`; one deleted mid-walk is not there and carries no value.
 *
 * Fails CLOSED on what the author plausibly meant as a rule: a CLOSED frontmatter fence whose YAML
 * does not parse (or is not a map) AND whose text names `visibility`, or a `visibility:` value
 * present but not `all`/`chat-only`/`hidden` (wrong case, a list, a number), reads as `hidden`. A
 * tolerant read (`parseFrontmatter` swallows YAML errors as `{}`) would turn a typo into "visible",
 * un-hiding the note. A broken block that never mentions `visibility` (a markdown link such as
 * `reference: [site](https://…)` is the common case) carries no rule to honour and inherits —
 * hiding it would restrict ordinary notes and, through them, the whole vault. An empty/null value
 * is an ordinary draft and inherits; an unclosed opening fence is not frontmatter at all.
 *
 * Checked on EVERY file the walk finds, regardless of extension — NOT gated on `.md`. The old
 * "only `.md` carries frontmatter" assumption was itself a deny-list hole: a hidden note copied,
 * renamed, or hard-linked to an untracked extension carries the exact same frontmatter BYTES,
 * and a walk that only opens `.md` files never sees them. The cost is bounded regardless: a file
 * that doesn't start with `---` is rejected after one 512-byte read no matter how large it is.
 * `name` is the one it is judged by, when a link gives it another.
 */
async function readOwnVisibility(absPath: string | Buffer, seen?: SeenFile, onOpen?: (file: BigIntStats) => void, name = absPath.toString()): Promise<FileVisibility> {
    const key = typeof absPath === 'string' ? `${isBasePath(name) ? 'base' : 'file'}:${absPath}` : undefined
    const known = key === undefined ? undefined : levelsRead.get(key)
    if (known) {
        const st = await stat(absPath).catch(() => undefined)
        if (st && known.version === versionRead(st)) {
            seen?.(st)
            return known.level
        }
    }
    levelsAsked.count++
    const asked = Date.now()
    let version: string | undefined
    const noteSeen: SeenFile = st => {
        // a second read of the same file counts only when nothing changed since the first
        const now = st?.isFile() && st.nlink === 1 && st.ctimeMs < asked - SETTLED_MS ? versionRead(st) : ''
        version = version === undefined || version === now ? now : ''
        seen?.(st)
    }
    let failed = false
    const level = await ownVisibility(name, async max => {
        try {
            const head = await readHeadBytes(absPath, max, noteSeen, onOpen)
            if (!isBasePath(name) || head.truncated || plainText(head.text).trim() !== '') return head
            // A base saved in place is empty for a moment, its rule gone with the rest: look again.
            await new Promise(r => setTimeout(r, EMPTY_BASE_REREAD_MS))
            return await readHeadBytes(absPath, max, noteSeen, onOpen)
        } catch (e) {
            failed = true
            throw e
        }
    })
    if (key !== undefined) {
        levelsRead.delete(key)
        if (version && !failed) {
            if (levelsRead.size >= MOST_LEVELS) levelsRead.clear()
            levelsRead.set(key, { version, level })
        }
    }
    return level
}

/** The level that the text of each file was read to give it, by the path and by whether its name is that of a base. Before
 *  each chat message all the vaults are walked, and to open every note again takes most of that time. */
const levelsRead = new Map<string, { version: string; level: FileVisibility }>()
const MOST_LEVELS = 200_000
/** How many files were opened for their level so far, for the tests. */
export const levelsAsked = { count: 0 }

/** How long a file must have been left alone before its level is remembered: the coarsest step in which a disk counts the
 *  time of a change. A second edit within the same step would leave no trace. */
const SETTLED_MS = 2_000

/** Another one for each edit, rename or change of the permissions, whatever a script does to the times it can set. */
const versionRead = (st: Stats): string => `${st.dev}:${st.ino}:${st.nlink}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`

/** The own `visibility` of a file that is not on disk, from its name and its bytes: the same
 *  answer `readOwnVisibility` gives for that file. */
export function visibilityOfBytes(path: string, bytes: Uint8Array): Promise<FileVisibility> {
    return ownVisibility(path, async max => ({
        text: decodeText(bytes.subarray(0, max)),
        truncated: bytes.length >= max,
    }))
}

async function ownVisibility(path: string, readHead: HeadReader): Promise<FileVisibility> {
    let head: { text: string; truncated: boolean }
    try {
        head = await readHead(HEAD_BYTES)
    } catch (e) {
        return unreadableVisibility(e)
    }
    let text = plainText(head.text)
    const lead = text.trimStart()
    // A `.base.jsonl` path always goes through the JSONL reader unless it opens a frontmatter
    // fence: leading whitespace past the 512-byte head must not read as "visible".
    if (
        lead.startsWith('{') ||
        (isBasePath(path) && !lead.startsWith('---'))
    )
        return readJsonlBaseVisibility(path, readHead, text, head.truncated)
    // A base that opens with `---` and holds no closed block is neither form of a base: fail closed.
    const unfenced: FileVisibility = isBasePath(path) ? 'hidden' : undefined
    if (!FRONTMATTER_OPEN_RE.test(text)) return unfenced // not frontmatter-shaped — no more I/O
    if (head.truncated && !FRONTMATTER_CLOSED_RE.test(text)) {
        try {
            const big = await readHead(MAX_FRONTMATTER_BYTES)
            text = plainText(big.text)
            // Still no closing fence within the cap: parseFrontmatter (uncapped) may well see a
            // `visibility: hidden` that this bounded read cannot, so fail closed.
            if (big.truncated && !FRONTMATTER_CLOSED_RE.test(text))
                return 'hidden'
        } catch (e) {
            return unreadableVisibility(e)
        }
    }
    if (!FRONTMATTER_REGEX.test(text)) return unfenced // unclosed fence — not frontmatter
    return frontmatterVisibility(text)
}

/** The `visibility` that the frontmatter of a whole text gives; undefined where it has none. */
export function frontmatterVisibility(text: string): FileVisibility {
    const m = plainText(text).match(FRONTMATTER_REGEX)
    if (!m) return undefined
    // null = YAML error or a non-map document: fail closed when the block names `visibility`,
    // else inherit. An empty block is {} and inherits.
    const data = parseFrontmatterData(m[1] ?? '')
    if (data === null) return brokenBlockVisibility(m[1] ?? '')
    const v = data.visibility
    if (v === undefined || v === null || v === '') return undefined
    return isVisibilityLiteral(v) ? v : 'hidden'
}

/** A closed frontmatter block that does not parse to a map: `hidden` when its raw text names
 *  `visibility` anywhere (any case, any quoting), since a rule may be in there; otherwise no
 *  explicit value, so the folder cascade decides. */
function brokenBlockVisibility(block: string): FileVisibility {
    return /visibility/i.test(block) ? 'hidden' : undefined
}

/** Memoized per-directory folder-cascade lookup: many files share a directory, and
 *  resolveFolderVisibility's ancestor walk would otherwise be redone once per file for nothing. */
function cascadeForDir(
    dir: string,
    folderVisibility: Record<string, Visibility>,
    cache: Map<string, Visibility>,
    fold?: NameFold,
): Visibility {
    let v = cache.get(dir)
    if (v === undefined) {
        v = resolveFolderVisibility(dir, folderVisibility, fold)
        cache.set(dir, v)
    }
    return v
}

function splitRelPath(rel: string): { dir: string; base: string } {
    const idx = rel.lastIndexOf('/')
    return idx === -1
        ? { dir: '', base: rel }
        : { dir: rel.slice(0, idx), base: rel.slice(idx + 1) }
}

/** The part of a basename before its FIRST dot — "sketch.draw.png" and "sketch.draw" both stem
 *  to "sketch", which is what lets applyStemInheritance catch export sidecars. A LEADING dot is
 *  treated as part of the name, not a separator (a dotfile like ".env" stems to itself, not to
 *  ""), so unrelated dotfiles in the same directory don't collide on an empty stem. */
export function preDotStem(base: string): string {
    const start = base.startsWith('.') ? 1 : 0
    const idx = base.indexOf('.', start)
    return idx === -1 ? base : base.slice(0, idx)
}

/** Whether two vault files sit in one folder under one name before the first dot, by the `fold` of the
 *  vault's disk, so that one takes the other's level (see `applyStemInheritance`). */
export function sameStem(a: string, b: string, fold: NameFold): boolean {
    const [x, y] = [splitRelPath(fold(a)), splitRelPath(fold(b))]
    return x.dir === y.dir && preDotStem(x.base) === preDotStem(y.base)
}

const VISIBILITY_RANK: Record<Visibility, number> = {
    all: 0,
    'chat-only': 1,
    hidden: 2,
}

interface ResolvedFile {
    rel: string
    /** `rel` joined onto the canonical vault root — the spelling that follows the walked path. */
    abs: string
    /** The same file with symlinked directories on the way to it resolved; equals `abs` unless the
     *  walk crossed a link. */
    canonicalAbs: string
    /** Where it leads when it is a symlink (see WalkedFile). */
    target?: string
    dangling?: true
    dir: string
    stem: string
    visibility: Visibility
    /** True iff `visibility` came from this file's OWN frontmatter. Stem inheritance never
     *  overrides an explicit value, in either direction (see applyStemInheritance). */
    explicit: boolean
    closed?: true
    odd?: Odd
    /** The file itself, by its number on the disk, when it has more names than this one. */
    file?: { id: string; names: number }
}

/**
 * Stem inheritance: a file with NO explicit visibility of its own, whose pre-first-dot stem
 * matches a restricted sibling's stem IN THE SAME DIRECTORY, by the `fold` of the vault's disk, inherits the STRICTEST such
 * sibling's resolved visibility.
 *
 * This is deliberately over-inclusive: an unrelated `note.png` sitting beside a hidden `note.md`
 * becomes restricted too. That's the safe direction, and it's the only one available, because a
 * non-markdown file has no frontmatter of its own with which to opt back out (documented in
 * docs/vault/visibility.md). It's what closes the export-sidecar gap: `sketch.draw.png` /
 * `sketch.draw.pdf` share the stem "sketch" with `sketch.draw`, so a restricted drawing's
 * rendered exports are restricted too, rather than reachable under a name the deny list used to
 * explicitly skip as an "export artifact".
 *
 * An EXPLICIT visibility (frontmatter, checked on every file — see readOwnVisibility) always
 * wins over whatever a file's stem-mates would otherwise contribute, in both directions: a
 * `visibility: all` note stays visible even beside a hidden stem-mate, and a `visibility: hidden`
 * note stays hidden even beside an all-visible one. Only non-explicit members are upgraded.
 */
function applyStemInheritance(files: ResolvedFile[], fold: NameFold): void {
    const groups = new Map<string, ResolvedFile[]>()
    const dirs = new Map<string, string>()
    for (const f of files) {
        let dir = dirs.get(f.dir)
        if (dir === undefined) dirs.set(f.dir, (dir = fold(f.dir)))
        // JSON-encode the (dir, stem) pair rather than joining with a plain separator: a real
        // vault's folder/file names commonly contain spaces or other punctuation, so a naive join
        // could collide two distinct pairs into one group ("a" + "b c" vs "a b" + "c").
        const key = JSON.stringify([dir, fold(f.stem)])
        const g = groups.get(key)
        if (g) g.push(f)
        else groups.set(key, [f])
    }
    for (const group of groups.values()) {
        if (group.length < 2) continue
        let strictest: Visibility = 'all'
        for (const f of group)
            if (VISIBILITY_RANK[f.visibility] > VISIBILITY_RANK[strictest])
                strictest = f.visibility
        if (strictest === 'all') continue
        for (const f of group) {
            if (
                !f.explicit &&
                VISIBILITY_RANK[strictest] > VISIBILITY_RANK[f.visibility]
            )
                f.visibility = strictest
        }
    }
}

/** Whether `rel`, whose real place is `real`, is the trash or the `.daemon` in the vault, or in one: the app puts files there all
 *  the time, and a new one is no sign that somebody hid something. One kept outside may be reached in other ways too. */
const isOfApp = (rel: string, real: string, canonicalRoot: string): boolean => (inTrash(rel) || inDaemon(rel)) && isWithin(real, canonicalRoot)

const inDaemon = (rel: string): boolean => /^\.daemon(\/|$)/i.test(rel)

/** Whether `rel` is the vault's trash or in it, in any spelling the disk opens it by. */
export const inTrash = (rel: string): boolean => rel.startsWith('.') && foldCase(rel.split('/', 1)[0]!) === '.trash'

/**
 * A path that reaches a file through a symlink, the link itself or a folder on the way, is at least as
 * restricted as the file at its own place: the folder rules are looked up by name, so `Public/link.md`
 * leading to `Private/secret.md` would otherwise read as visible. For a file of the vault only its own
 * place counts, so a link that sits in a hidden folder does not hide the visible file it leads to.
 *
 * A file outside the vault has no level of its own, so the strictest path that leads to it counts for all
 * of them. A visible path must not open it: an agent's script can make a link, and nothing on the disk tells
 * it from one the person made. The person opens such a file with a `visibility` key in it. A link in the
 * trash counts too: it may be all that is left of a hidden path. Only a file with a key is spared by it.
 */
function applyLinkTargets(files: ResolvedFile[]): void {
    const linked = files.filter(f => f.target !== undefined || f.canonicalAbs !== f.abs)
    if (linked.length === 0) return
    const real = new Map<string, Visibility>()
    // two names that are no text may read the same: the stricter one speaks for both
    for (const f of files)
        if (f.target === undefined && f.canonicalAbs === f.abs && VISIBILITY_RANK[f.visibility] >= VISIBILITY_RANK[real.get(f.abs) ?? 'all']) real.set(f.abs, f.visibility)
    const outside = new Map<string, Visibility>()
    for (const f of linked) {
        const place = f.target ?? f.canonicalAbs
        if (!(inTrash(f.rel) && f.explicit) && !real.has(place) && VISIBILITY_RANK[f.visibility] > VISIBILITY_RANK[outside.get(place) ?? 'all']) outside.set(place, f.visibility)
    }
    for (const f of linked) {
        const place = f.target ?? f.canonicalAbs
        const v = real.get(place) ?? outside.get(place)
        if (v !== undefined && VISIBILITY_RANK[v] > VISIBILITY_RANK[f.visibility]) f.visibility = v
    }
}

/**
 * Two names of one file (hard links) open the same text, so each name is as restricted as the strictest of them: a
 * script can give a hidden note a second name in a visible folder. A name in the trash counts too. A file whose names
 * are not all in the vault may be a hidden one of another. Its own `visibility` key, which every name of it
 * has, wins as it does over a folder.
 */
function applyFileNames(files: ResolvedFile[], isHiddenFile: (id: string) => boolean): boolean {
    let changed = false
    for (const [id, all] of byFile(files)) {
        // a link to the file is no name of it: one in a hidden folder leaves the file visible
        const names = all.filter(f => f.target === undefined && f.canonicalAbs === f.abs)
        const counted = [...names, ...all.filter(f => !names.includes(f) && !names.some(n => n.abs === (f.target ?? f.canonicalAbs)))]
        let strictest: Visibility = 'all'
        for (const f of counted) if (VISIBILITY_RANK[f.visibility] > VISIBILITY_RANK[strictest]) strictest = f.visibility
        if (strictest !== 'hidden' && hasMoreNames(all) && isHiddenFile(id)) strictest = 'hidden'
        for (const f of all) {
            if (f.explicit || VISIBILITY_RANK[strictest] <= VISIBILITY_RANK[f.visibility]) continue
            f.visibility = strictest
            changed = true
        }
    }
    return changed
}

/** The paths to each file with more names than one, by its number on the disk. */
const byFile = (files: ResolvedFile[]): Map<string, ResolvedFile[]> => Map.groupBy(files.filter(f => f.file !== undefined && !f.dangling), f => f.file!.id)

/** Whether the file that `paths` lead to has a name at none of them. */
const hasMoreNames = (paths: ResolvedFile[]): boolean => new Set(paths.map(f => f.target ?? f.canonicalAbs)).size < paths[0]!.file!.names

/** The number on the disk of each file that one of `vaults` hides from `channel`, for whatever reason. Undefined when that
 *  cannot be told of one of them. It is asked anew for each list. Of the files `asked` about, `besideHidden` looks at each
 *  place they have there too, which has a later change of the files named like them count ({@link changedElsewhere}). */
async function hiddenFilesIn(vaults: string[] | undefined, channel: VisibilityChannel, asked: Set<string>, besideHidden: (place: string) => Promise<boolean>): Promise<Set<string> | undefined> {
    if (!vaults) return undefined
    try {
        const lists = await Promise.all(vaults.map(of => buildDenyPaths(of, channel, { isAlone: true })))
        const places = lists.flatMap(l => placesTwiceByList.get(l) ?? []).filter(({ id }) => asked.has(id))
        const beside = await mapWithConcurrency(places, READ_CONCURRENCY, ({ at }) => besideHidden(at))
        return new Set([
            ...lists.flatMap(absDenyPaths).flatMap(p => lstatSync(p, { bigint: true, throwIfNoEntry: false }) ?? []).map(st => `${st.dev}:${st.ino}`),
            ...lists.flatMap(l => oddFilesByList.get(l) ?? []),
            ...places.filter((_, i) => beside[i]).map(({ id }) => id),
        ])
    } catch {
        return undefined
    }
}

type HiddenElsewhere = {
    /** Whether the place `real`, outside the vault, is hidden there, or may be. `holds` for a folder that counts as hidden
     *  with one hidden file in it. */
    isHidden: (real: string, holds?: boolean) => boolean
    /** Whether the file with this number on the disk has a name in a folder hidden there, or may have. */
    isHiddenFile: (id: string) => boolean
    /** Every real place outside the vault that is hidden there. Undefined when that cannot
 *  be told, or when it hides a file that no rule can name. */
    places: () => string[] | undefined
    /** The real place of every note outside the vault that is hidden in another vault, by a rule or by itself. It takes a
     *  walk of each, whose folders and links `outside` takes in. */
    notes: (outside?: OutsideLinks) => Promise<string[]>
    /** What another vault hides and no rule can name, as far as {@link HiddenElsewhere.notes} found. */
    unnamed: () => Unnamed[]
    /** The other vaults, as they were at the first question. Undefined when the list of them cannot be read. */
    vaults: () => string[] | undefined
    /** Whether one of the places asked about has another answer by now. */
    hasChanged: () => boolean
}

/** What the rules of the other vaults on this machine hide of the places outside the vault that its links lead to. The
 *  notes there are the person's, whichever vault they were hidden in, and a script can make such a link. */
function hiddenElsewhere(root: string, canonicalRoot: string, channel: VisibilityChannel): HiddenElsewhere {
    const rules = () => otherVaultsCheck(root, level => !isVisibleToChannel(level, channel))
    let check: ReturnType<typeof rules> | undefined
    const answers = { file: new Map<string, boolean>(), inbox: new Map<string, boolean>(), id: new Map<string, boolean>() }
    const placesBy = (vaults: ReturnType<typeof rules>) => vaults.places()?.filter(p => !isWithin(p, canonicalRoot))
    let all: { was: string[] | undefined } | undefined
    let noted: Promise<string[]> | undefined
    const unnamed: Unnamed[] = []
    // one look for all that rests on it: a vault may be moved away and back between two
    let known: { vaults: string[] | undefined } | undefined
    const vaultsNow = () => (known ??= { vaults: otherVaults(root) }).vaults
    const notesBy = async (outside?: OutsideLinks): Promise<string[]> => {
        const vaults = vaultsNow()
        if (!vaults) throw cannotTell(root, 'nothing tells what another vault hides')
        const found: string[] = []
        for (const vault of vaults) {
            const list = await walkDenyEntries(vault, channel, { isAlone: true }, { elsewhere: nothingElsewhere, outside }).catch(e => {
                throw e instanceof VisibilityUndeterminedError ? cannotTell(vault, e) : e
            })
            unnamed.push(...(unnamedByList.get(list) ?? []))
            for (const { abs } of list.filter(isNoteEntry)) {
                const real = leadsTo(abs)
                // a link, or the name that the vault had while it was moved away for a moment
                if (real !== abs) outside?.link(abs, real, real, async () => leadsTo(abs), 'vault')
                found.push(real)
            }
        }
        return Array.from(new Set(found)).filter(p => !isWithin(p, canonicalRoot))
    }
    const isInner = innerVaultCheck(root, canonicalRoot)
    // a vault elsewhere whose rules cannot be read says nothing of a place in this one
    const innerRules = () => otherVaultsCheck(root, level => !isVisibleToChannel(level, channel), v => isWithin(realOr(v), canonicalRoot))
    let innerCheck: ReturnType<typeof rules> | undefined
    return {
        isHidden(real, holds = false) {
            // what is in the vault goes by its own rules, but for a vault inside it, which keeps what it hides
            if (isWithin(real, canonicalRoot) && !isInner(real)) return false
            const known = answers[holds ? 'inbox' : 'file']
            const answer = known.get(real) ?? (isWithin(real, canonicalRoot) ? (innerCheck ??= innerRules()) : (check ??= rules())).isHidden(real, holds) !== false
            known.set(real, answer)
            return answer
        },
        isHiddenFile(id) {
            const answer = answers.id.get(id) ?? (check ??= rules()).isHiddenFile(id) !== false
            answers.id.set(id, answer)
            return answer
        },
        places: () => (all ??= { was: placesBy((check ??= rules())) }).was,
        notes: outside => (noted ??= notesBy(outside)),
        unnamed: () => unnamed,
        vaults: vaultsNow,
        hasChanged() {
            if (known && String(known.vaults) !== String(otherVaults(root))) return true
            if (answers.file.size + answers.inbox.size + answers.id.size === 0 && !all) return false
            const now = rules()
            const nowInner = innerRules()
            const places = all && placesBy(now)
            if (places && String(places) !== String(all!.was)) return true
            // rules that cannot be read, such as half a save, say nothing of a change
            const isOther = (holds: boolean) => ([real, was]: [string, boolean]) => ((isWithin(real, canonicalRoot) ? nowInner : now).isHidden(real, holds) ?? was) !== was
            return Array.from(answers.file).some(isOther(false)) || Array.from(answers.inbox).some(isOther(true)) || Array.from(answers.id).some(([id, was]) => (now.isHiddenFile(id) ?? was) !== was)
        },
    }
}

/** For a vault that is walked by its own rules alone. */
const nothingElsewhere: HiddenElsewhere = { isHidden: () => false, isHiddenFile: () => false, places: () => [], notes: async () => [], unnamed: () => [], vaults: () => [], hasChanged: () => false }

/** Tells of a file outside the vault whether one beside it, of the same name before the first dot, hides itself: a
 *  drawing and its exports are hidden together there as well, and a link to one of them shows no other. */
function hiddenBeside(canonicalRoot: string, channel: VisibilityChannel, outside: OutsideLinks): (place: string | Buffer) => Promise<boolean> {
    /** The files of a folder outside, by that part of their names: the path of each, or its bytes for a name that is
     *  no text. Null for one that is shut and can be opened again. */
    const byStem = async (dir: string | Buffer): Promise<Map<string, (string | Buffer)[]> | null> => {
        const listed = typeof dir === 'string' ? await outside.folder(dir) : undefined
        const shut = async (e: unknown) => (isGone(e) ? 'gone' : (await isShutByOther(e, dir, LIST)) ? 'shut' : null)
        const listing = await readdir(dir, { withFileTypes: true }).catch(shut)
        listed?.(listing === 'shut' ? undefined : (listing ?? undefined))
        if (!listing) return null
        if (typeof listing === 'string') return new Map()
        const found: { name: string; at: string | Buffer }[] = listing.filter(d => d.isFile() && !d.name.includes(NO_TEXT)).map(d => ({ name: d.name, at: join(dir.toString(), d.name) }))
        if (listing.some(d => d.name.includes(NO_TEXT)))
            for (const bytes of await readdir(dir, { encoding: 'buffer' }).catch(() => [])) {
                if (!bytes.toString().includes(NO_TEXT)) continue
                const at = inFolder(Buffer.from(dir), bytes)
                if ((await lstat(at).catch(() => undefined))?.isFile()) found.push({ name: bytes.toString(), at })
            }
        const fold = nameFoldFor(dir.toString())
        return new Map(Array.from(Map.groupBy(found, f => fold(preDotStem(f.name))), ([stem, files]) => [stem, files.map(f => f.at)] as const))
    }
    const folders = new Map<string, Promise<Map<string, (string | Buffer)[]> | null>>()
    /** Those of `paths` that hide themselves. */
    const hidersIn = async (paths: (string | Buffer)[]): Promise<(string | Buffer)[]> => {
        const levels = await mapWithConcurrency(paths, READ_CONCURRENCY, async at => {
            if (typeof at !== 'string') {
                await outside.odd(at)
                return readOwnVisibility(at)
            }
            const level = await readOwnVisibility(at, st => outside.file(at, st))
            outside.level(at, level)
            return level
        })
        return paths.filter((_, i) => isVisibilityLiteral(levels[i]) && !isVisibleToChannel(levels[i], channel))
    }
    const hiders = new Map<string, Promise<(string | Buffer)[]>>()
    return async place => {
        const bytes = Buffer.from(place)
        if (isWithin(place.toString(), canonicalRoot)) return false
        const cut = bytes.lastIndexOf(sep)
        const above = bytes.subarray(0, cut || 1)
        const dir = isText(above) ? above.toString() : above
        const id = above.toString('latin1')
        const folder = folders.get(id) ?? byStem(dir)
        folders.set(id, folder)
        const stem = nameFoldFor(dir.toString())(preDotStem(bytes.subarray(cut + 1).toString()))
        const files = await folder
        if (!files) return true
        const beside = files.get(stem) ?? []
        const isOther = (p: string | Buffer) => !bytes.equals(Buffer.from(p))
        if (!beside.some(isOther)) return false
        const key = JSON.stringify([id, stem])
        const hiding = hiders.get(key) ?? hidersIn(beside)
        hiders.set(key, hiding)
        return (await hiding).some(isOther)
    }
}

/** What tells of a change outside the vault, by list. */
const elsewhereByList = new WeakMap<DenyEntry[], { elsewhere: HiddenElsewhere; outside: OutsideLinks }>()

/** Whether the rules of another vault hide more or less of what links of this one lead to than when `entries`, a list
 *  {@link buildDenyPaths} returned, was made, or a link outside this vault changed. For a list of {@link withOtherVaults}
 *  also whether a single note there was hidden or shown. No change in this vault tells of that. */
export async function changedElsewhere(entries: DenyEntry[]): Promise<boolean> {
    const by = elsewhereByList.get(entries)
    const others = othersByList.get(entries)
    return (
        (by?.elsewhere.hasChanged() ?? false) ||
        (others !== undefined && (haveOthersChanged(others) || (others.kept.length === 0 && hasAgentSettings()))) ||
        ((await by?.outside.hasChanged()) ?? false) ||
        (others !== undefined && (await haveNotesOfOthersChanged(entries, others)))
    )
}

/** The folder rules of each vault besides the one at `own`, as text to compare; undefined for rules that cannot be read. */
const rulesOfOthers = (own: string): Map<string, string | undefined> =>
    new Map((otherVaults(own) ?? []).map(of => [of, readFolderVisibilitySync(of)] as const).map(([of, rules]) => [of, rules.ok ? JSON.stringify(rules.map) : undefined]))

/** Whether a vault besides the one at `own` has other folder rules than in `was`. Rules that cannot be read, such as half
 *  a save, say nothing of a change. */
const haveOthersChanged = ({ own, rules: was }: Others): boolean =>
    Array.from(rulesOfOthers(own)).some(([of, rules]) => rules !== undefined && was.get(of) !== rules)

/** What the vault at `root` closes to a session in the one at the real place `own`, and where it hides something also the
 *  copies made for its agents, which may still hold a note from before it was hidden (hiddenFreeCopy.ts), and the rules of
 *  its sessions, which name what is hidden. Undefined when that cannot be told. */
const placesIn = (root: string, own: string, channel: VisibilityChannel): Promise<Places | undefined> =>
    buildDenyPaths(root, channel).then(
        theirs => {
            if (unnamedByList.has(theirs)) return undefined
            const places = besides(theirs, own, realOr(root))
            return places.paths.length + places.unseen.length > 0 ? withAgentFolders(places, root, own) : places
        },
        () => undefined,
    )

function withAgentFolders(places: Places, root: string, own: string): Places {
    const more = [...copiesOf(root), ...bothSpellings(readyAsideFolder()), ...strayCopies([own, ...(otherVaults(own) ?? [])]), ...bothSpellings(readyAgentSettingsDir())]
    return { ...places, paths: [...places.paths, ...more], alone: [...places.alone, ...more], folders: [...places.folders, ...more] }
}

/** Whether `path` or a folder around it is one of `places`. */
function isUnder(path: string, places: Set<string>): boolean {
    for (let at = path; ; at = dirname(at)) {
        if (places.has(at)) return true
        if (dirname(at) === at) return false
    }
}

/** Whether another vault hides something that `entries` or a shell made for them does not close, or shows a file that it hid, which takes a walk of
 *  each. A vault that cannot be read says nothing of a change. */
async function haveNotesOfOthersChanged(entries: DenyEntry[], { own, channel, was, shut }: Others): Promise<boolean> {
    const roots = otherVaults(own) ?? []
    const isStray = strayCheck([own, ...roots])
    const isOther = async (root: string) => {
        const now = await placesIn(root, own, channel)
        if (!now) return false
        const before = was.get(root)
        if (!before) return true
        // a folder of copies that is of no vault now is closed to the sessions that start, and starts none again (hiddenFreeCopy.ts)
        const paths = now.paths.filter(p => !isStray(p))
        const hidden = new Set(paths)
        const top = realOr(root)
        // the shell is told of fewer whole folders than the file tools
        const alone = now.alone.filter(p => !isStray(p) && (root === top || !isWithin(p, root)))
        if (shut && alone.some(p => !isUnder(p, shut))) return true
        return paths.some(p => !before.has(p) && !entryOfOthers(entries, p, process.platform)) || Array.from(before).some(p => !hidden.has(p) && !isStray(p) && existsSync(p))
    }
    return (await Promise.all(roots.map(isOther))).includes(true)
}

/**
 * `entries`, the list of a session in `vault`, which from now on also closes what the other vaults of this machine hide
 * from `channel`: a session may name a path in one by itself, with no link there. Those are no entries, so what goes by
 * whether this vault hides anything, such as a count or the sandbox of the shell, stays as it was.
 *
 * A vault whose rules cannot be read is closed whole. The rules of a session have to fit in one argument of a command
 * line, so where the others hide more than that, `ruled` has what fits and the check before each tool call holds the rest
 * (agentWriteGuard.ts), note by note. The sandbox of a shell has no such check: there the folders around are closed
 * (`folded`). Throws when the list of vaults cannot be read.
 */
export async function withOtherVaults(entries: DenyEntry[], vault: string, channel: VisibilityChannel): Promise<DenyEntry[]> {
    const own = realOr(vault)
    const rules = rulesOfOthers(own)
    const roots = otherVaults(own)
    if (!roots) throw new VisibilityUndeterminedError('cannot read the list of the vaults on this computer')
    const keptOpen = [own, copiesFolder(channel, own), ...[...claudeProjectDirs([vault]), homedir(), tmpdir()].flatMap(p => [p, realOr(p)])]
    const found = await Promise.all(
        roots.map(async root => {
            const top = realOr(root)
            const told = await placesIn(root, own, channel)
            const whole = told ? [] : closedWhole(top, own)
            const places = told ?? withAgentFolders({ ...NONE, paths: whole, alone: whole }, root, own)
            // the list has each path by the link that the vault is known by as well: those follow the real ones
            return { root, top, was: told && new Set(told.paths), places: root === top ? places : { ...places, paths: places.paths.filter(p => !isWithin(p, root)), alone: places.alone.filter(p => !isWithin(p, root)) } }
        }),
    )
    const queue = found.filter(f => f.places.paths.length + f.places.unseen.length > 0).sort((a, b) => a.places.paths.length - b.places.paths.length)
    const listOf = ({ root, top, places }: (typeof queue)[number], paths = places.paths) => {
        const byLink = root === top ? [] : paths.filter(p => isWithin(p, top)).map(p => join(root, relative(top, p)))
        return entriesOf([...paths, ...byLink], places)
    }
    const lists: Others['lists'] = queue.map(f => ({ root: f.root, alone: f.places.alone, entries: listOf(f), ruled: [], folded: [] }))
    // the sandbox of a vault that hides something takes room for the same argument
    let left = hidesAnything(entries) ? MOST_BYTES / 2 : MOST_BYTES
    for (const list of lists) {
        list.ruled = asManyAsFit(list.entries, left)
        left -= rulesSize(list.ruled)
    }
    let room = process.platform === 'darwin' ? SANDBOX_ROOM_MAC : SANDBOX_ROOM
    const isStray = strayCheck([own, ...roots])
    const strays = Array.from(new Set(queue.flatMap(f => f.places.paths.filter(isStray))))
    for (const [n, f] of queue.entries()) {
        // which folders are closed does not go by the strays, or one that comes would change the rules for the rest. The
        // first list names them for all
        const most = Math.max(LEAST_OF_ONE, Math.floor(room / (queue.length - n)))
        const paths = foldUp(f.places.paths.filter(p => !isStray(p)), most, keptOpen, f.top)
        room = Math.max(0, room - paths.length)
        lists[n]!.folded = listOf(f, [...paths, ...(n === 0 ? strays : [])])
    }
    // where the folders are too many as well, the vault that hides the most is shut to the shell as a whole. What it hides
    // outside its folder, such as its chats, stays on the list
    const whole = new Set<number>()
    const sizeOf = (list: DenyEntry[]) => rulesSize(list.filter(e => !isStray(e.abs)))
    while (whole.size < queue.length && sizeOf(lists.flatMap(l => l.folded)) > MOST_BYTES) {
        const sizes = lists.map((l, n) => (whole.has(n) ? -1 : sizeOf(l.folded)))
        const n = sizes.indexOf(Math.max(...sizes))
        whole.add(n)
        const { top, places } = queue[n]!
        const isOutside = (p: string) => !isWithin(p, top) && !isWithin(p, queue[n]!.root)
        const outside = lists[n]!.folded.map(e => e.abs).filter(isOutside)
        lists[n]!.folded = entriesOf([...closedWhole(top, own), ...outside], {
            ...NONE, paths: places.paths, kinds: places.kinds, folders: places.folders.filter(f => outside.includes(f)),
            unseen: places.unseen.filter(isOutside), worktrees: places.worktrees.filter(isOutside), later: places.later.filter(l => isOutside(l.folder)),
        })
    }
    const hiding = roots.filter(root => lists.some(l => l.root === root) || limitsAgents(rules.get(root)))
    // rules in a file may be those of a daemon, in a vault that hides nothing from a chat
    const holdsRules = hiding.length > 0 || hasAgentSettings()
    const kept = holdsRules ? Array.from(new Set([...hiding.flatMap(settingsFilesOf), ...bothSpellings(readyAgentSettingsDir())])) : []
    othersByList.set(entries, { own, channel, lists, rules, hiding, was: new Map(found.map(f => [f.root, f.was])), twice: new Map(found.flatMap(f => Array.from(f.places.twice))), kept })
    return entries
}

/** Whether folder rules, as {@link rulesOfOthers} has them, keep a folder from any agent. Those that cannot be read may. */
const limitsAgents = (rules: string | undefined): boolean => rules === undefined || Object.values(JSON.parse(rules) as Record<string, unknown>).some(level => level !== 'all')

/** The settings files of the vault at `root`: by name, and by each link that leads to one. A link that leads to a folder
 *  around one is none: this vault may be in that folder too. */
function settingsFilesOf(root: string): string[] {
    const named = ['.settings', 'settings.yaml'].map(p => join(root, p))
    const real = new Set(named.map(leadsTo))
    return [...named.flatMap(bothSpellings), ...protectedPlaces(root).filter(p => real.has(leadsTo(p)))]
}

/** The settings files of each other vault that keeps something from agents, for a list of {@link withOtherVaults}, which say
 *  what is hidden there, and the folder with the rules of its sessions (claudeArgs.ts). A session writes neither. */
export const settingsOfOthers = (entries: DenyEntry[]): string[] => othersByList.get(entries)?.kept ?? []

/** The numbers on the disk of the files with a second name that the other vaults hide, for a list of {@link withOtherVaults}.
 *  A shell that is kept from those files cannot look them up itself. */
export function secondNamesOfOthers(entries: DenyEntry[]): string[] {
    const others = othersByList.get(entries)
    const hidden = Array.from(others?.was.values() ?? []).flatMap(places => Array.from(places ?? []))
    // one variable holds no more than about 100,000 letters
    return Array.from(new Set([...(others?.twice.keys() ?? []), ...namedTwice(hidden)])).slice(0, 2_500)
}

/** The numbers on the disk of those of the files `paths` that have a second name now. */
const namedTwice = (paths: string[]): string[] =>
    paths.flatMap(p => {
        const st = lstatSync(p, { bigint: true, throwIfNoEntry: false })
        return st?.isFile() && st.nlink > 1n ? [`${st.dev}:${st.ino}`] : []
    })

/** Tells of a path outside every vault whether the file there is one that `vaultRoot`, whose list `entries` are, or another
 *  vault hides by another name (a hard link). In a vault the rules of its list say what is hidden. For one check: a second
 *  name made after the first question is not seen. */
export function hiddenByAnyName(entries: DenyEntry[], vaultRoot: string): (path: string) => boolean {
    const others = othersByList.get(entries)
    const vaults = [vaultRoot, ...otherVaultsOf(entries)].map(realOr)
    let now: Set<string> | undefined
    return path => {
        let st: BigIntStats
        try {
            st = statSync(path, { bigint: true })
        } catch {
            // what cannot be looked at opens to no tool either
            return false
        }
        if (!st.isFile() || st.nlink < 2n) return false
        const real = realOr(path)
        // no rule names a file in a git folder
        if (!/[\\/]\.git[\\/]/.test(real) && vaults.some(v => isWithin(real, v))) return false
        const id = `${st.dev}:${st.ino}`
        if (twiceByList.get(entries)?.has(id) || others?.twice.has(id)) return true
        // one that got its second name since the list was made
        now ??= new Set([entries, ...(others?.lists ?? []).map(l => l.entries)].flatMap(list => namedTwice(absDenyPaths(list.filter(isNoteEntry)))))
        return now.has(id)
    }
}

/** Whether a hidden file has a name that no vault holds, for a list of {@link withOtherVaults}. */
export const hasNameOutside = (entries: DenyEntry[]): boolean =>
    [twiceByList.get(entries), othersByList.get(entries)?.twice].some(twice => Array.from(twice?.values() ?? []).some(t => t.isOutside))

/** The other vaults that keep something from agents, of this channel or of another, for a list of {@link withOtherVaults}. */
export const vaultsThatHide = (entries: DenyEntry[]): string[] => othersByList.get(entries)?.hiding ?? []

/** How long the rules for `entries` are, in bytes. */
const rulesSize = (entries: DenyEntry[]): number => Buffer.byteLength(JSON.stringify(buildAgentDeny(entries, 'linux')))

/** The first of `entries`, a list of {@link entriesOf}, whose rules take at most `most` bytes. */
function asManyAsFit(entries: DenyEntry[], most: number): DenyEntry[] {
    if (rulesSize(entries) <= most) return entries
    // each has rules of its own, so half of them take about half
    let [fits, over] = [0, entries.length]
    while (over - fits > 1) {
        const mid = Math.floor((fits + over) / 2)
        if (rulesSize(entries.slice(0, mid)) <= most) fits = mid
        else over = mid
    }
    return entries.slice(0, fits)
}

/** How many paths of other vaults the sandbox of a shell is told, in a vault that hides something itself: all has to fit
 *  in one argument of a command line, and on macOS some versions of Claude Code write several rules for each. */
const SANDBOX_ROOM = 200
const SANDBOX_ROOM_MAC = 60
/** How many of one vault are named before its folders are closed in their place, however many vaults there are. */
const LEAST_OF_ONE = 20
/** The most bytes the rules of the other vaults may take, half of what Linux allows for one argument. */
const MOST_BYTES = 64 * 1024

/** `paths` with those that share a folder replaced by it, the fullest folder first, until there are at most `most`: that
 *  closes more than was asked. Folders of the vault at `top` go before those outside it. No folder that one of `open` is
 *  in is closed so, and none around `top`. There may be more left than `most`. */
function foldUp(paths: string[], most: number, open: string[], top: string): string[] {
    const isFoldable = (folder: string) =>
        dirname(folder) !== folder && !open.some(o => isWithin(o, folder)) && (folder === top || !isWithin(top, folder))
    const depth = (folder: string) => folder.split(sep).length
    type Held = [folder: string, paths: string[]]
    let out = Array.from(new Set(paths))
    const fullest = (from: Held[]): Held[] => {
        let over = out.length - most
        return from.filter(([, held]) => held.length > 1).sort(([, a], [, b]) => b.length - a.length).filter(([, held]) => over > 0 && (over -= held.length - 1, true))
    }
    const deepest = (from: Held[]): Held[] => {
        const at = Math.max(0, ...from.map(([folder]) => depth(folder)))
        return from.filter(([folder]) => depth(folder) === at)
    }
    while (out.length > most) {
        const folders = Array.from(Map.groupBy(out, p => dirname(p))).filter(([folder]) => isFoldable(folder))
        const inside = folders.filter(([folder]) => isWithin(folder, top))
        // where no two share a folder, the deepest go a folder up
        const closed = [() => fullest(inside), () => (inside.length > 1 ? deepest(inside) : []), () => fullest(folders)].reduce<Held[]>((found, next) => (found.length > 0 ? found : next()), [])
        if (closed.length === 0) break
        const next = closed.map(([folder]) => folder)
        out = foldInto([...out, ...next], next)
    }
    return out
}

/** One path for the folder `root`. When that holds the place `own`, one for each thing beside the way to it. */
export function closedWhole(root: string, own: string): string[] {
    if (!isWithin(own, root)) return [root]
    const out: string[] = []
    for (let at = own; at !== root; at = dirname(at)) for (const name of readdirSync(dirname(at))) if (join(dirname(at), name) !== at) out.push(join(dirname(at), name))
    return out
}

/** What a list of {@link buildDenyPaths} closes, as paths alone. `folders` are those among `paths` that are hidden whole. */
/** `alone` is `paths` without the git worktrees that are closed for the copies they may hold. */
type Places = { paths: string[]; alone: string[]; kinds: Map<string, DenyEntry['kind']>; folders: string[]; repos: string[]; unseen: string[]; worktrees: string[]; later: NamesIn[]; depth: number; twice: Map<string, SecondNames> }
const NONE: Places = { paths: [], alone: [], kinds: new Map(), folders: [], repos: [], unseen: [], worktrees: [], later: [], depth: 0, twice: new Map() }

/** The places `entries` closes that are neither in the folder `own` nor around it, one path for a folder that is hidden
 *  whole. So is a hidden trash: no session of this vault puts anything there. What is hidden in `own` itself is in its own
 *  list, but for the folders of a vault there, at `top`, that are missing for now. */
function besides(entries: DenyEntry[], own: string, top: string): Places {
    const isBeside = (p: string) => !isWithin(p, own) && !isWithin(own, p)
    const trash = trashHiddenLists.has(entries)
        ? entries.filter(e => e.kind === undefined && inTrash(e.rel)).flatMap(e => absForms(e).filter(f => f.endsWith(`/${e.rel}`)).map(f => f.slice(0, f.length - e.rel.length) + e.rel.split('/', 1)[0]))
        : []
    const folders = [...(wholeByList.get(entries) ?? []), ...trash].filter(isBeside)
    const paths = absDenyPaths(entries).filter(isBeside)
    // git's own list of worktrees may name any place, and one that is hidden by itself or by a rule stays so
    const hides = new Set([...absDenyPaths(entries.filter(e => e.kind !== 'runs')), ...(ruledByList.get(entries) ?? [])])
    const trees = new Set((worktreesByList.get(entries) ?? []).filter(p => !hides.has(p)))
    return {
        paths: foldInto(paths, folders),
        alone: foldInto(paths.filter(p => !trees.has(p)), folders.filter(f => !trees.has(f))),
        kinds: new Map(entries.flatMap(e => absForms(e).map(f => [f, e.kind] as const))),
        folders,
        repos: entries[0]?.repos?.filter(isBeside) ?? [],
        unseen: unseenForms(entries).filter(isWithin(top, own) ? () => true : isBeside),
        worktrees: (worktreesByList.get(entries) ?? []).filter(isBeside),
        later: (laterWorktreesByList.get(entries) ?? []).filter(l => isBeside(l.folder)),
        depth: depthByList.get(entries) ?? 0,
        twice: new Map(Array.from(twiceByList.get(entries) ?? []).filter(([, { paths }]) => paths.some(isBeside))),
    }
}

/** A list of `paths`, which are those of `places` or folders around them, with all else that `places` closes. */
function entriesOf(paths: string[], places: Places): DenyEntry[] {
    const asked = new Set(places.paths)
    const folders = new Set(places.folders)
    const out: DenyEntry[] = paths.map(abs => {
        const kind = folders.has(abs) || !asked.has(abs) ? 'folder' : places.kinds.get(abs)
        return { rel: basename(abs), abs, ...(kind && { kind }) }
    })
    if (out[0] && places.repos.length) out[0].repos = places.repos
    unseenByList.set(out, places.unseen)
    // no rule against writing names a folder that is missing
    worktreesByList.set(out, [...places.worktrees, ...places.folders.filter(f => !existsSync(f))])
    laterWorktreesByList.set(out, places.later)
    depthByList.set(out, places.depth)
    return out
}

/** The other vaults whose hidden places a list of {@link withOtherVaults} closes. */
export const otherVaultsOf = (entries: DenyEntry[]): string[] => (othersByList.get(entries)?.lists ?? []).map(l => l.root)

/** Tells a folder of copies that is of no vault of this machine ({@link strayCheck}), for a list of {@link withOtherVaults}. */
export function strayCheckOf(entries: DenyEntry[]): (path: string) => boolean {
    const others = othersByList.get(entries)
    return others ? strayCheck([others.own, ...others.rules.keys()]) : () => false
}

/** Whether another vault hides what the path `candidate` names, for a list of {@link withOtherVaults}. A relative path
 *  starts in the vault. */
function entryOfOthers(entries: DenyEntry[], candidate: string, platform: NodeJS.Platform): DenyEntry | undefined {
    const others = othersByList.get(entries)
    if (!others || others.lists.length === 0) return undefined
    const home = /^~(?=[\\/]|$)/.test(candidate) ? homedir() + candidate.slice(1) : candidate
    const abs = isRootedForCompare(home, platform) ? home : `${others.own}/${home}`
    for (const { entries: theirs } of others.lists) {
        const hit = findDeniedEntry(theirs, abs, platform)
        if (hit) return hit
        const at = normalizeForCompare(abs, platform)
        const folder = [...unseenForms(theirs), ...(worktreesByList.get(theirs) ?? [])].find(f => `${at}/`.startsWith(`${normalizeForCompare(f, platform)}/`))
        if (folder !== undefined) return { rel: folder, abs: folder, kind: 'folder' }
    }
    return undefined
}

/** Whether another vault hides `path`, for a list of {@link withOtherVaults}. */
export const isHiddenByOthers = (entries: DenyEntry[], path: string): boolean => entryOfOthers(entries, path, process.platform) !== undefined

/** Whether another vault hides more than the rules of the session name, for a list of {@link withOtherVaults}. */
export const hasUnruledOfOthers = (entries: DenyEntry[]): boolean => (othersByList.get(entries)?.lists ?? []).some(l => l.ruled.length < l.entries.length)

/** Whether the folder at `path` holds something another vault hides that no rule of the session names. */
export function holdsUnruledOfOthers(entries: DenyEntry[], path: string): boolean {
    const others = othersByList.get(entries)
    if (!others) return false
    const at = normalizeForCompare(leadsTo(resolve(others.own, path)))
    const isIn = (p: string) => normalizeForCompare(p).startsWith(at === '/' ? at : `${at}/`)
    return others.lists.some(({ entries: all, ruled }) => {
        if (ruled.length === all.length) return false
        const named = new Set([...absDenyPaths(ruled), ...unseenForms(ruled)])
        return [...absDenyPaths(all), ...unseenForms(all)].some(p => !named.has(p) && isIn(p))
    })
}

/** Whether the folder or file at `path` is, or holds, something another vault hides, for a list of {@link withOtherVaults}. */
export function holdsHiddenOfOthers(entries: DenyEntry[], path: string): boolean {
    const others = othersByList.get(entries)
    if (!others || others.lists.length === 0) return false
    const at = normalizeForCompare(leadsTo(resolve(others.own, path)))
    if (entryOfOthers(entries, at, process.platform)) return true
    return others.lists.some(({ entries: theirs }) => [...absDenyPaths(theirs), ...unseenForms(theirs)].some(p => normalizeForCompare(p).startsWith(at === '/' ? at : `${at}/`)))
}

const COMPANION = /\.(md|draw)$/i

/** The note and the drawing beside a picture, PDF or epub (`x.png.md`, `x.png.draw`) hold its text and marks, so
 *  they are at least as hidden as it is, also when only the place it leads to hides it. Returns whether any changed. */
function applyToCompanions(files: ResolvedFile[], fold: NameFold): boolean {
    if (files.every(f => f.visibility === 'all')) return false
    const byRel = new Map<string, ResolvedFile>()
    for (const f of files) {
        const key = fold(f.rel)
        const had = byRel.get(key)
        // a disk that tells Unicode forms apart may hold both: the stricter one speaks for the name
        if (!had || VISIBILITY_RANK[f.visibility] > VISIBILITY_RANK[had.visibility]) byRel.set(key, f)
    }
    let changed = false
    for (const f of files) {
        const of = f.explicit || !COMPANION.test(f.rel) ? undefined : byRel.get(fold(f.rel.replace(COMPANION, '')))
        if (!of || VISIBILITY_RANK[of.visibility] <= VISIBILITY_RANK[f.visibility]) continue
        f.visibility = of.visibility
        changed = true
    }
    return changed
}

/**
 * One restricted note — ONE entry per restricted file, so `entries.length` is a count of notes and
 * can be shown to a user as one.
 *
 * `abs` is the file's path under the canonical vault root. That is not always the only absolute
 * path it is readable at: a file under a symlinked DIRECTORY is equally readable at the path with
 * the link resolved, and which of the two a tool reports depends on whether it resolved the link.
 * The other spellings go in `aliases`, and every consumer that emits absolute paths (absDenyPaths,
 * buildAgentDeny, denyPathSet, the isDeniedPath index) emits all of them.
 */
export interface DenyEntry {
    /** Vault-relative path (e.g. "private/secret.md"); for a chat log, its absolute path. */
    rel: string
    /** This file's path under the canonical vault root — always `<canonicalRoot>/<rel>`. */
    abs: string
    /** Further absolute paths the same file is readable at; absent when there are none. */
    aliases?: string[]
    /** `chat` for a past chat's session file (outside the vault, see memory/src/chatVisibility.ts);
     *  `runs` for the folder of daemon run records or a folder of git worktrees; `folder` for a hidden folder this process may not list
     *  (an agent's own sandbox keeps it shut), which stands for all it holds; absent for a vault file. */
    kind?: 'chat' | 'runs' | 'folder'
    /** On the first entry: every folder that a rule hides and that has a `.git`. Such a folder may hold no
     *  file any more, so no entry leads to it, and its history still holds what was there. */
    repos?: string[]
}

/** Every spelling of each folder that a rule hides and that holds no file now (its disk may not be mounted
 *  yet), by the list {@link buildDenyPaths} returned. What is put there later is as hidden as what was there
 *  before. They are no entries: such a folder names no note, so a count of hidden notes and the lists of
 *  notes leave them out. */
const unseenByList = new WeakMap<DenyEntry[], string[]>()

/** The spellings of the folders `entries` leaves unseen; none for a list this module did not return. */
export function unseenForms(entries: DenyEntry[]): string[] {
    return unseenByList.get(entries) ?? []
}

/** Every spelling of each folder that is hidden whole: a rule hides it and nothing visible is in it. By the
 *  list {@link buildDenyPaths} returned. One rule for such a folder stands in for a rule per file. */
const wholeByList = new WeakMap<DenyEntry[], string[]>()
/** Those of {@link wholeByList} that a rule hides, without the worktrees that are closed for the copies they may hold. */
const ruledByList = new WeakMap<DenyEntry[], string[]>()

/** Where Claude Code checks out a git worktree. It runs git itself, outside its sandbox, so a worktree of a
 *  vault holds a copy of every committed note, the hidden ones too, under a path no rule of the person names. */
const WORKTREES = '.claude/worktrees'

/** The folders of worktrees closed for a list that hides notes, those that are not there yet included. */
const worktreesByList = new WeakMap<DenyEntry[], string[]>()

/** The worktrees that `entries`, a list {@link buildDenyPaths} returned, keeps closed, in the vault or elsewhere. */
export const closedWorktrees = (entries: DenyEntry[]): string[] => worktreesByList.get(entries) ?? []

/** The worktrees that agents may get later beside a vault that is in one itself, by name. */
const laterWorktreesByList = new WeakMap<DenyEntry[], NamesIn[]>()

/** Each `.claude` folder below the top of the vault, at its real place, by list. */
const nestedByList = new WeakMap<DenyEntry[], string[]>()

/** Whether a path leads through a link to a place that is closed already, by list ({@link closedAgain}). */
const againByList = new WeakMap<DenyEntry[], (path: string) => boolean>()

/** What the other vaults of this machine hide, by the list of a session of this one ({@link withOtherVaults}): `lists`
 *  has theirs, without what is in this vault, at the real place `own`, or holds it. `rules` are theirs as they were, `was`
 *  is every place that each of them hid, `twice` is their {@link twiceByList}, `hiding` is {@link vaultsThatHide}, `shut`
 *  is what {@link shutPlacesOfOthers} answered, `ruled` is those that
 *  have rules, `folded` is what the sandbox of a shell is told and `kept` is {@link settingsOfOthers}. */
type Others = {
    own: string
    channel: VisibilityChannel
    lists: { root: string; alone: string[]; entries: DenyEntry[]; ruled: DenyEntry[]; folded: DenyEntry[] }[]
    rules: Map<string, string | undefined>
    hiding: string[]
    was: Map<string, Set<string> | undefined>
    twice: Map<string, SecondNames>
    shut?: Set<string>
    kept: string[]
}
const othersByList = new WeakMap<DenyEntry[], Others>()

/** The hidden files of each list that no rule can name, in a folder that cannot be closed for them. */
const unnamedByList = new WeakMap<DenyEntry[], Unnamed[]>()

/** The number on the disk of each hidden file of a list that has a name that is no text, and more names than one. */
const oddFilesByList = new WeakMap<DenyEntry[], string[]>()

/** Where a file with more names than one was found, and whether one of those was not: it is outside the vault, where no rule
 *  names it. */
type SecondNames = { paths: string[]; isOutside: boolean }

/** {@link SecondNames} of each hidden file of a list, by its number on the disk. A package manager gives the files of a package
 *  one name in each project that has it, so those are none. */
const twiceByList = new WeakMap<DenyEntry[], Map<string, SecondNames>>()

/** Each place in the vault of a file with more names than one, with its number on the disk. */
const placesTwiceByList = new WeakMap<DenyEntry[], { id: string; at: string }[]>()

/**
 * Why no session with a shell may start on `entries`: they hide something that no rule can name, which only a new
 * name ends. Null when there is none. The text is for the person. What the daemon is told stays where its own runs
 * read, so it names the folder alone.
 */
export function unnamedRefusal(entries: DenyEntry[], runs: VisibilityChannel = 'chat'): string | null {
    const [first] = unnamedByList.get(entries) ?? []
    if (!first) return null
    const which = runs === 'chat' ? `the file or folder "${first.name}" in ${first.folder}` : `the file or folder in ${first.folder} whose name is not valid UTF-8`
    return `Something hidden from AI has a name that is not valid UTF-8, so nothing can keep it from a shell. Rename ${which}, then try again.`
}

/** The lists that hide the whole trash. */
const trashHiddenLists = new WeakSet<DenyEntry[]>()

/** By each list that restricts the trash, the time of the oldest deletion that it leaves something open of. */
const openSinceByList = new WeakMap<DenyEntry[], number>()

/** The time that the name of the item of the trashed file `rel` starts with. A name with no such time counts as the
 *  oldest when a pattern of {@link trashNames} could match it, and as none when not. */
function deletedAt(rel: string): number {
    const name = rel.split('/')[1] ?? ''
    const stamp = TRASHED.exec(name)?.[1]
    return stamp !== undefined ? Number(stamp) : /^\d/.test(name) ? 0 : Infinity
}

/** Every spelling of the {@link WORKTREES} folder of the vault, of each repository around it and of the one
 *  whose worktree the vault is, and of each {@link linkedWorktrees} elsewhere. In place of a folder that the
 *  vault itself is in, the worktrees beside it. */
function worktreeFolders(vaultRoot: string): string[] {
    const { closed, beside } = worktreePlaces(vaultRoot)
    return [...closed, ...beside]
}

/** What Claude Code calls the worktree it makes for an agent whose own file, or whose caller, asks for one. */
const AGENT_WORKTREES = 'agent-*'

/** The worktrees that git lists for the repository whose git folder is `git`, wherever they are, one whose disk is
 *  not mounted now included. The shared git folder has a record of each, which names the worktree's own `.git`.
 *  What that `.git` says is not asked: it is out of date once the repository has moved, and a script may change it. */
function linkedWorktrees(git: string, vaultRoot: string): string[] {
    const there = new Map<string, boolean>()
    const isThere = (path: string): boolean => {
        const known = there.get(path) ?? existsSync(path)
        there.set(path, known)
        return known
    }
    return childDirs(join(git, 'worktrees')).flatMap(record =>
        // past this size the system opens nothing
        namedPaths(gitText(join(record, 'gitdir')), '').filter(p => basename(p) === '.git' && p.length <= MAX_PATH).map(dirname).flatMap(named => {
            const tree = isAbsolute(named) && !named.split(SEPARATORS).includes('..') ? resolve(named) : stepTo(record, named)
            return [...(isCheckout(tree, vaultRoot) ? [tree] : []), ...movedWith(git, tree, basename(record), isThere)]
        }),
    )
}

/** {@link linkedWorktrees} for one walk, which asks for the same git folder at each place that leads to it. */
function worktreeLister(vaultRoot: string): (git: string) => string[] {
    const known = new Map<string, string[]>()
    return git => {
        const real = realOr(git)
        const trees = known.get(real) ?? linkedWorktrees(real, vaultRoot)
        known.set(real, trees)
        return trees
    }
}

/** Where the worktree that git records at `tree` under the name `id` is once a folder that holds both it and `git`
 *  has another name or was copied: a last part of its path, in one of the folders above `git`, with a `.git` for
 *  that name. Each place is asked for by name, since a folder above may hold any number of entries. */
function movedWith(git: string, tree: string, id: string, isThere: (path: string) => boolean): string[] {
    const names = tree.split(SEPARATORS).filter(Boolean).slice(-MAX_LINKS)
    const isRecord = (p: string) => basename(p) === id && basename(dirname(p)) === 'worktrees'
    const out: string[] = []
    for (let dir = dirname(git); ; dir = dirname(dir)) {
        for (let i = 0; i < names.length; i++) {
            if (!isThere(join(dir, names[i]!))) continue
            const at = join(dir, ...names.slice(i))
            if (at !== tree && namedPaths(gitText(join(at, '.git')), 'gitdir: ').some(isRecord)) out.push(at)
        }
        if (dir === dirname(dir)) return out
    }
}

/** Whether a folder that git lists as a worktree is one. A folder that has no `.git` is not, and may be any folder
 *  of the system, unless a script could have deleted that. One that is not there or is empty may be a disk that is
 *  not mounted now. */
function isCheckout(tree: string, vaultRoot: string): boolean {
    if (existsSync(join(tree, '.git')) || scriptMayWrite(tree, vaultRoot)) return true
    try {
        return readdirSync(tree).length === 0
    } catch (e) {
        // a file is no worktree
        return (e as NodeJS.ErrnoException).code !== 'ENOTDIR'
    }
}

/** Whether `path` is in the vault or another place that the shell of a session writes. */
function scriptMayWrite(path: string, vaultRoot: string): boolean {
    return [vaultRoot, tmpdir(), '/tmp', ...sandboxAllowWrite()].flatMap(bothSpellings).some(folder => isWithin(realOr(path), folder))
}

/** The git folders of the vault, and of each repository in it that holds one of `entries`. */
function gitFolders(vaultRoot: string, entries: DenyEntry[]): string[] {
    // a git folder that cannot be held whole is listed by its parts
    const all = gitHistoryPaths(vaultRoot, entries).map(p => realOr(basename(p) === 'objects' ? dirname(p) : p))
    return Array.from(new Set(all)).filter(isGitFolder)
}

/** Whether closing `folder` whole would shut a session out of the vault, or of a place it needs. */
function isNeeded(folder: string, vaultRoot: string): boolean {
    return [vaultRoot, homedir(), tmpdir(), ...sandboxAllowWrite()].flatMap(bothSpellings).some(p => isWithin(p, folder))
}

/**
 * The {@link WORKTREES} folders and the {@link linkedWorktrees} that are `closed` whole, and, for a folder of
 * worktrees that the vault itself is in, what is closed there: each worktree beside the vault's own (`beside`), and
 * by name those that agents get later (`later`). When the vault's own worktree has such a name, only those that
 * are there are closed. `entries` are the hidden files.
 */
function worktreePlaces(vaultRoot: string, entries: DenyEntry[] = [], treesOf = worktreeLister(vaultRoot)): { closed: string[]; beside: string[]; later: NamesIn[] } {
    const roots = bothSpellings(vaultRoot)
    const repos = gitHistoryPaths(vaultRoot).filter(p => basename(p) === '.git').map(dirname)
    const out: ReturnType<typeof worktreePlaces> = { closed: [], beside: [], later: [] }
    for (const folder of new Set([...roots, ...repos].flatMap(d => bothSpellings(join(d, WORKTREES))))) {
        const own = roots.filter(r => isWithin(r, folder)).map(r => r.slice(folder.length + 1).split(sep)[0]!)
        // a worktree that is a link holds its notes at another place
        const alsoAt = (names: string[]) => names.flatMap(bothSpellings).filter(p => !roots.some(r => isWithin(r, p) || isWithin(p, r)))
        if (own.length === 0) out.closed.push(folder, ...alsoAt(childDirs(folder).filter(isLink)))
        // a vault that is the folder itself holds its worktrees as its own notes
        else if (!own.includes('')) {
            const same = (name: string) => own.some(o => normalizeForCompare(o) === normalizeForCompare(name))
            out.beside.push(...alsoAt(childDirs(folder, name => !same(name))))
            if (!own.some(o => o.startsWith('agent-'))) out.later.push({ folder, names: AGENT_WORKTREES })
        }
    }
    const held = [...out.closed, ...out.beside]
    for (const tree of new Set(gitFolders(vaultRoot, entries).flatMap(treesOf).flatMap(bothSpellings)))
        if (!held.some(f => isWithin(tree, f)) && !bothSpellings(tree).some(t => isNeeded(t, vaultRoot))) out.closed.push(tree)
    return out
}

/**
 * Where a path of the vault is in the other checkouts of its repository that are not closed whole: the main one,
 * when the vault is in a git worktree, and a worktree that holds the vault or a place a session needs. Git keeps a
 * second copy of each committed note there. A path that is a link there is also named where it leads, unless that
 * is in the copy of the vault, whose notes count for themselves. Nothing for a path that holds the vault itself. A
 * repository inside the worktree does not hide the worktree.
 */
export function otherCheckoutForms(vaultRoot: string, treesOf = worktreeLister(vaultRoot)): (rel: string) => string[] {
    const real = realOr(vaultRoot)
    const above: string[] = []
    for (let d = real; ; d = dirname(d)) {
        above.push(d)
        if (d === dirname(d)) break
    }
    const copies: string[] = []
    for (let top = real; ; top = dirname(top)) {
        const dot = join(top, '.git')
        for (const gitDir of [realOr(dot), ...namedPaths(gitText(dot), 'gitdir: ').map(p => stepTo(top, p))]) {
            const shared = namedPaths(gitText(join(gitDir, 'commondir')), '').map(p => stepTo(gitDir, p)).filter(isGitFolder)
            const main = shared.flatMap(git => mainCheckouts(git, above, vaultRoot))
            const trees = [gitDir, ...shared].flatMap(treesOf).map(realOr).filter(t => isNeeded(t, vaultRoot))
            for (const checkout of [...main, ...trees]) {
                const copy = join(checkout, real.slice(top.length))
                // what is in the vault counts for itself, and a `.git` that a script made may name any repository
                if (!isWithin(copy, real) && !copies.includes(copy)) copies.push(copy)
            }
        }
        if (top === dirname(top)) break
    }
    return rel =>
        copies.flatMap(copy => {
            const at = join(copy, rel)
            return linkPlaces(at).filter(p => p === at || !(isWithin(p, copy) || isWithin(p, real)))
        }).filter(p => !isWithin(real, p))
}

/**
 * The main checkouts of the repository whose shared git folder is `git`. One beside its `.git` is the folder around
 * it. A submodule's git folder names its checkout (`core.worktree`). Git writes down nowhere where the one made
 * with `--separate-git-dir` is, so it is looked for by name in each folder `above` the vault and above the git folder:
 * that folder itself, and one named as the git folder is, without `.git` (or as the folder around it, for one named `.git`). Such a folder counts when its own `.git`
 * leads to `git`.
 */
function mainCheckouts(git: string, above: string[], vaultRoot: string): string[] {
    const named = ['config', 'config.worktree'].flatMap(f => coreWorktree(gitText(join(git, f)))).map(p => stepTo(git, p)).filter(p => isCheckout(p, vaultRoot))
    const folders = new Set(above)
    for (let d = dirname(git); !folders.has(d); d = dirname(d)) folders.add(d)
    const around = basename(git) === '.git' ? [dirname(git)] : []
    const name = basename(around[0] ?? git).replace(/^\.|\.git$/g, '')
    const real = realOr(git)
    const leadsHere = (dir: string) => namedPaths(gitText(join(dir, '.git')), 'gitdir: ').some(p => realOr(stepTo(dir, p)) === real) || realOr(join(dir, '.git')) === real
    const found = Array.from(folders).flatMap(d => (name ? [d, join(d, name)] : [d])).filter(leadsHere)
    return Array.from(new Set([...around, ...named, ...found].map(realOr)))
}

/** As many repositories as a walk from clone to clone goes through. */
const MAX_CLONES = 16

export const hasGit = (dir: string): boolean => existsSync(join(dir, '.git'))

/** The checkouts that the folder `dir` is in. */
export function checkoutsAround(dir: string): string[] {
    const out: string[] = []
    for (let d = dir; ; d = dirname(d)) {
        if (hasGit(d)) out.push(d)
        if (d === dirname(d)) return out
    }
}

/** The repository whose checkout is the folder `top`. `checkouts` are its others on this disk, those of the repositories
 *  there that it was cloned from included. `names` are the git folders and the addresses it goes by: two checkouts that
 *  share one are copies of each other. Throws when that cannot be told. */
export function repositoryOf(top: string): { names: Set<string>; checkouts: Set<string> } {
    const checkouts = new Set<string>()
    const names = new Set<string>()
    const gits = new Set<string>()
    const above: string[] = []
    for (let d = realOr(top); ; d = dirname(d)) {
        above.push(d)
        if (d === dirname(d)) break
    }
    const queue = gitFoldersOf(top)
    for (let git = queue.shift(); git !== undefined; git = queue.shift()) {
        const real = realOr(git)
        if (gits.has(real) || !isGitFolder(real)) continue
        if (gits.size === MAX_CLONES) throw new Error(`cannot tell which repositories ${top} is a copy of`)
        gits.add(real)
        names.add(real)
        queue.push(...namedPaths(gitText(join(real, 'commondir')), '').map(p => stepTo(real, p)))
        for (const tree of [...mainCheckouts(real, above, top), ...linkedWorktrees(real, top)]) checkouts.add(realOr(tree))
        // a clone that shares the objects of another repository names the folder they are in
        const shared = gitText(join(real, 'objects/info/alternates')).split(/\r?\n/).filter(l => l && !l.startsWith('#')).map(l => dirname(stepTo(join(real, 'objects'), l)))
        const from = remotesOf(real).map(url => clonedFrom(url, real))
        for (const at of [...shared, ...from.flatMap(f => f.folder ?? [])]) {
            names.add(realOr(at))
            // git also finds `x.git` by the name `x`
            queue.push(at, `${at}.git`, ...gitFoldersOf(at))
        }
        for (const f of from) if (f.address) names.add(f.address)
    }
    checkouts.delete(realOr(top))
    return { names, checkouts }
}

/** The git folder of the checkout at `top`, by its real place. Undefined when what it has holds no history. */
export const gitFolderOf = (top: string): string | undefined => gitFoldersOf(top).map(realOr).find(isGitFolder)

/** The git folder that the `.git` of the checkout at `top` is, or names. */
function gitFoldersOf(top: string): string[] {
    const dot = join(top, '.git')
    if (!existsSync(dot)) return []
    return [realOr(dot), ...namedPaths(gitText(dot), 'gitdir: ').map(p => stepTo(top, p))]
}

/** The addresses of the remotes of the git folder `git`, as git itself reads them, which runs nothing the file names. */
function remotesOf(git: string): string[] {
    const config = join(git, 'config')
    if (!existsSync(config)) return []
    const r = spawnSync('git', ['config', '--file', config, '--includes', '-z', '--get-regexp', '^remote\\..*\\.url$'], { encoding: 'utf8', timeout: 10_000, maxBuffer: 1 << 26 })
    // 1: there is none
    if (r.status !== 0 && r.status !== 1) throw new Error(`cannot tell which repositories ${git} is a copy of`)
    return r.stdout.split('\0').flatMap(entry => (entry.includes('\n') ? [entry.slice(entry.indexOf('\n') + 1)] : []))
}

/** What the address `url` of a remote names: a folder on this disk, or a place elsewhere, as one spelling of it. */
function clonedFrom(url: string, git: string): { folder?: string; address?: string } {
    const isWindows = process.platform === 'win32'
    if (/^file:/i.test(url)) {
        try {
            return { folder: fileURLToPath(url) }
        } catch {
            return { folder: url.replace(/^file:\/\/[^/]*/i, '') }
        }
    }
    if (!/^[^/]*:/.test(url) || (isWindows && /^[A-Za-z]:[\\/]/.test(url))) return { folder: (isWindows ? resolve : stepTo)(basename(git) === '.git' ? dirname(git) : git, url) }
    const [, host, path] = /^(?:[a-z+.-]+:\/\/)?(?:[^@/]*@)?([^:/]+)(?::\d+(?=\/))?[:/]+(.*)$/i.exec(url) ?? []
    return { address: host === undefined ? url : `${host}/${path!.replace(/\/+$/, '').replace(/\.git$/i, '')}`.toLowerCase() }
}

/** The values of `core.worktree` in the text of a git config file. */
function coreWorktree(config: string): string[] {
    const out: string[] = []
    let section = ''
    for (const line of config.split(/\r?\n/)) {
        const head = /^\s*\[\s*([^\]]*?)\s*\]/.exec(line)
        if (head) section = head[1]!.toLowerCase()
        const value = section === 'core' ? /^(?:\s*\[[^\]]*\])?\s*worktree\s*=\s*(.*?)\s*$/i.exec(line)?.[1] : undefined
        // quoted when it holds a `#`, a `;` or a space at its end, which else starts a comment
        const quoted = value && /^"((?:[^"\\]|\\.)*)"/.exec(value)?.[1]
        const plain = (quoted ?? value?.replace(/\s*[#;].*$/, ''))?.replace(/\\(["\\])/g, '$1')
        if (plain) out.push(plain)
    }
    return out.filter(p => !p.includes('\0'))
}

/** `paths` with `folders` in place of everything inside them. Each path is in the result or under a folder
 *  that is, so a rule list made from it covers every path. */
export function foldInto(paths: string[], folders: string[]): string[] {
    const set = new Set(folders)
    const inside = new Map<string, boolean>()
    /** Whether `dir` is one of the folders or inside one. */
    const isInside = (dir: string): boolean => {
        let v = inside.get(dir)
        if (v === undefined) {
            v = set.has(dir) || (dir !== dirname(dir) && isInside(dirname(dir)))
            inside.set(dir, v)
        }
        return v
    }
    return Array.from(new Set([...folders, ...paths])).filter(p => !isInside(dirname(p)))
}

/** Every place an agent of the vault may not open, or may not change because it decides what is hidden: what its
 *  sandbox closes, each folder that is hidden whole, and the {@link AGENT_PROTECTED_PATHS}. */
export function closedPlaces(entries: DenyEntry[], vaultRoot: string): string[] {
    return [
        ...buildSandboxDenyPaths(entries, vaultRoot),
        ...(wholeByList.get(entries) ?? []),
        ...AGENT_PROTECTED_PATHS.flatMap(p => bothSpellings(join(vaultRoot, p))),
    ]
}

/** Whether `entries` hides anything: a file, a past chat, or a folder a rule hides that holds no file yet. */
export function hidesAnything(entries: DenyEntry[]): boolean {
    return entries.length > 0 || unseenForms(entries).length > 0
}

/** Where the daemon records what its runs changed (core/src/daemonRuns/store.ts), and where core notes
 *  the app's own saves while a run records (core/src/daemonRuns/userWrites.ts). Both name hidden files. */
const RUN_FOLDERS = ['.daemon/logs/runs', '.daemon/state']

export const runFolders = (vaultRoot: string): string[] =>
    RUN_FOLDERS.flatMap(r => (leadsAround(vaultRoot, join(vaultRoot, r)) ? [] : bothSpellings(join(vaultRoot, r))))

/** Whether `path` leads to a folder that holds the vault, which would be closed with it. */
const leadsAround = (vaultRoot: string, path: string): boolean => isWithin(leadsTo(vaultRoot), leadsTo(path))

/** A note or other vault file the vault itself marks off-limits, or a closed folder of them: what a count
 *  of hidden notes counts. */
export const isNoteEntry = (e: DenyEntry): boolean => e.kind === undefined || e.kind === 'folder'

/** Whether `e` is a linked worktree in the vault, closed whole. Its path is one the person chose, often a plain
 *  word, unlike the other folders of its kind. */
export const isWorktreeEntry = (e: DenyEntry): boolean => e.kind === 'runs' && ![...RUN_FOLDERS, WORKTREES].includes(e.rel)

/** What a deny list hides, for a message: notes, and past chats by session file (a chat's subagent
 *  folder is an entry of its own). */
export function hiddenCounts(entries: DenyEntry[]): { notes: number; chats: number } {
    return {
        notes: entries.filter(isNoteEntry).length,
        chats: entries.filter(e => e.kind === 'chat' && e.abs.endsWith('.jsonl')).length,
    }
}

/** Every absolute spelling of one entry. */
function absForms(e: DenyEntry): string[] {
    return e.aliases === undefined ? [e.abs] : [e.abs, ...e.aliases]
}

/**
 * The result of a visibility walk, with its third state made explicit.
 *
 * `determined: false` is NOT "nothing is restricted". It is "this vault did not tell us what is
 * restricted" — an unreadable subtree, a `.settings` that does not parse, a root that isn't there.
 * The two used to be the same value (`[]`), which meant every fail-safe written against the walk
 * — `sandboxFailIfUnavailable`, `sandboxDenyRead`'s `.git` deny, the CLI gate's refusal,
 * `resolveVisibilityGate`'s "an unreadable vault refuses" — silently reported "unrestricted" for a
 * vault it had simply failed to read. A boundary that opens when it malfunctions is worse than one
 * that is absent, because it is trusted; the type is what keeps a consumer from spelling that bug
 * again.
 */
export type DenyPlan =
    | { determined: true; entries: DenyEntry[] }
    | { determined: false; reason: string }

// Bounded concurrency here (see core/src/concurrency.ts) is what keeps this from opening as many
// file descriptors as the vault has files at once and risking EMFILE on a large vault, while still
// reading every file's head in parallel, not serially (serial whole-file reads were the old
// implementation's actual performance bug).
const READ_CONCURRENCY = 64

/**
 * Pure: the body text for a `"visibility-refused"` error frame — pushed INSTEAD of opening a
 * session, when this vault restricts one or more notes and Bismuth has no VERIFIED mechanism to
 * enforce that on the chosen backend+channel (the per-backend table in docs/vault/visibility.md).
 *
 * Takes only COUNTS of restricted notes and chats, never their names or paths: naming a hidden note
 * in an error message would defeat the entire point of hiding it. `backendLabel` is the backend's
 * already-resolved display name (e.g. "Cline", "Codex") — this module has no dependency on the
 * backend catalog, so the caller (whichever chokepoint resolves the per-channel capability — see
 * docs/vault/visibility.md) is responsible for resolving the id to a label before calling this.
 *
 * The two ways out are stated explicitly, matching the non-negotiable that a refusal must never be
 * a dead end: pick another agent (Claude Code enforces it), or unhide the
 * restricted notes.
 */
export function visibilityRefusalMessage(
    backendLabel: string,
    restrictedCount: number,
    chatCount = 0,
): string {
    const plural = (n: number, one: string) => (n === 1 ? `1 ${one}` : `${n} ${one}s`)
    const counted = restrictedCount > 0 || chatCount > 0
    const notes = [
        ...(restrictedCount ? [plural(restrictedCount, 'note')] : []),
        ...(chatCount ? [plural(chatCount, 'chat')] : []),
    ].join(' and ')
    const hides = counted
        ? `marks ${notes} off-limits to AI sessions`
        : 'has a hidden folder that AI sessions may not read'
    return (
        `This vault ${hides}, and Bismuth cannot yet keep ${backendLabel} ` +
        `away from single files. Rather than run unprotected, this chat won't start: pick another agent ` +
        `(Claude Code is one), or unhide ${counted ? 'them' : 'it'}.`
    )
}

/** Can this platform confine a session's own shell to the deny list? The Claude Code sandbox that
 *  does it runs on macOS and Linux; Windows has none. Where it is missing, the permission rules
 *  alone stop only the file tools: `cat` in a Bash call would read a hidden note. So a vault with
 *  hidden notes refuses to chat there instead of running unprotected. */
export function osSandboxAvailable(platform: NodeJS.Platform = process.platform): boolean {
    return platform !== 'win32'
}

/** Pure: the `visibility-refused` body for a platform with no OS sandbox. Counts only, like
 *  {@link visibilityRefusalMessage}: a message must never name a hidden note. With no note and no chat
 *  to count, what is hidden is a folder that holds nothing yet, and the message says so. */
export function noSandboxRefusalMessage(restrictedCount: number, chatCount = 0): string {
    const plural = (n: number, one: string) => (n === 1 ? `1 ${one}` : `${n} ${one}s`)
    const counted = restrictedCount > 0 || chatCount > 0
    const hides = counted
        ? `marks ${[
              ...(restrictedCount ? [plural(restrictedCount, 'note')] : []),
              ...(chatCount ? [plural(chatCount, 'chat')] : []),
          ].join(' and ')} off-limits to AI sessions`
        : 'has a hidden folder that AI sessions may not read'
    const them = counted ? 'them' : 'it'
    return (
        `This vault ${hides}, and Windows has no OS sandbox to keep an ` +
        `AI session's shell away from ${them}. Rather than run unprotected, this chat won't start — unhide ` +
        `${them}, or open the vault on macOS or Linux.`
    )
}

/** The refusal for a chat whose deny list `entries` hides something on a platform with no OS sandbox, or
 *  null when the chat may start. */
export function noSandboxRefusal(
    entries: DenyEntry[],
    platform: NodeJS.Platform = process.platform,
): string | null {
    if (osSandboxAvailable(platform) || !hidesAnything(entries)) return null
    const { notes, chats } = hiddenCounts(entries)
    return noSandboxRefusalMessage(notes, chats)
}

/**
 * Resolve every file's effective visibility and return the RESTRICTED subset for `channel` —
 * per-file entries, not folder globs, so an explicit file-level override inside a restricted
 * folder is honored by simply not appearing here. The list is made anew on every call:
 * callers (chat.ts, the daemon's sendMessage) are expected to call this per session/message so a
 * visibility edit or a file move takes effect on the very next turn.
 *
 * Resolution order per file: (1) the folder cascade is resolved first, with ZERO I/O
 * (cascadeForDir, memoized per directory) — this alone covers any extension inside a restricted
 * folder; (2) the file's own frontmatter, if any (readOwnVisibility — checked on every file, not
 * just `.md`), overrides the cascade when present; (3) a stem-inheritance pass
 * (applyStemInheritance) then covers export sidecars and same-stem siblings that have neither a
 * restricting folder nor frontmatter of their own; (4) a path through a symlink takes the level of the
 * file it leads to (applyLinkTargets), and so do the note and drawing beside it
 * (applyToCompanions). A place outside that the rules of another vault hide is hidden here too
 * (hiddenElsewhere), unless the note's own frontmatter shows it. See each helper's doc comment for why.
 */
export async function resolveDenyPlan(
    root: string,
    channel: VisibilityChannel,
    opts: WalkLimits = {},
): Promise<DenyPlan> {
    try {
        return {
            determined: true,
            entries: await steadyDenyEntries(root, channel, opts),
        }
    } catch (e) {
        if (e instanceof VisibilityUndeterminedError)
            return { determined: false, reason: e.message }
        throw e
    }
}

/**
 * {@link resolveDenyPlan}'s entries, or a thrown {@link VisibilityUndeterminedError}.
 *
 * For the callers whose response to "we cannot tell" is already to refuse and say so — the chat
 * drivers, the CLI gate, the HTTP route dispatch, the daemon's sendMessage. Anything that wants to
 * branch on the reason should call resolveDenyPlan instead. What no caller can do any more is
 * receive an empty list for a vault that was never read.
 */
export async function buildDenyPaths(
    root: string,
    channel: VisibilityChannel,
    opts: WalkLimits = {},
): Promise<DenyEntry[]> {
    return steadyDenyEntries(resolve(root), channel, opts)
}

/** How often a list is made at the most while a link or a folder outside the vault changes under it. */
const LIST_TRIES = 3

/** {@link walkDenyEntries}, made again when something outside the vault changed meanwhile: a script can lead a link
 *  elsewhere, or take a folder away, for just the moment it is looked at. The last one counts as {@link changedElsewhere}. */
async function steadyDenyEntries(root: string, channel: VisibilityChannel, opts: WalkLimits): Promise<DenyEntry[]> {
    for (let i = 1; ; i++) {
        opts.places?.clear()
        const list = await walkDenyEntries(root, channel, opts)
        if ((await elsewhereByList.get(list)!.outside.isSteady()) || i === LIST_TRIES) return list
        await new Promise(r => setTimeout(r, 20))
    }
}

async function walkDenyEntries(
    root: string,
    channel: VisibilityChannel,
    opts: WalkLimits = {},
    by?: { elsewhere: HiddenElsewhere; outside?: OutsideLinks },
): Promise<DenyEntry[]> {
    const folders = await readFolderVisibilityResult(root)
    // A `.settings` that exists but does not parse is the single sharpest instance of the
    // determined/undetermined confusion: `folderVisibility: {Private: hidden}` and a syntax error two
    // lines below it both used to yield `{}`, so appending one stray character to the settings file
    // silently un-hid every folder-hidden note with no error and no change to the sidebar badge.
    if (!folders.ok) throw new VisibilityUndeterminedError(folders.reason)
    const ownRules = folders.map
    // Canonicalize the root before joining: the SDK's own tools resolve symlinks in the paths they
    // report (e.g. on macOS a vault under a tmp dir is really under /private/var or /private/tmp),
    // so a deny path built from a non-canonical root would silently never match theirs and the
    // "deny" would be a no-op. A root that cannot be resolved is undetermined for the same reason
    // the walk is: every absolute deny path we would emit could be one no tool ever reports.
    const canonicalRoot = await realpath(root).catch((e: unknown) => {
        throw new VisibilityUndeterminedError(
            `cannot resolve the vault root ${root}: ${e instanceof Error ? e.message : String(e)}`,
        )
    })
    // another vault may be moved away and back while it is walked, and be found by the name it had in between
    by?.outside?.link(root, canonicalRoot, canonicalRoot, () => realpath(root).catch(() => ''), 'vault')
    const repos: WalkedFile[] = []
    const fold = nameFoldFor(canonicalRoot)
    const elsewhere = by?.elsewhere ?? hiddenElsewhere(root, canonicalRoot, channel)
    const hides = (level: FileVisibility) => isVisibilityLiteral(level) && !isVisibleToChannel(level, channel)
    const inMemory = (rel: string) => rel === '.daemon/memory' || rel.startsWith('.daemon/memory/')
    const hidesBy = (rules: Record<string, Visibility>, cache = new Map<string, Visibility>()) => (dir: string) =>
        !isVisibleToChannel(cascadeForDir(dir, rules, cache, fold), channel)
    const ownHides = hidesBy(ownRules)
    // an agent's sandbox may shut a trashed folder whole, whichever rule hid what was in it
    const hiddenFolder = (rel: string, real: string) => inTrash(rel) || (!inMemory(rel) && ownHides(rel)) || elsewhere.isHidden(real)
    const hidesItself = async (path: string): Promise<boolean | undefined> => {
        for (let i = 1; ; i++) {
            let was: Stats | undefined
            const own = await readOwnVisibility(path, st => (was = st))
            const now = was && (await stat(path).catch(() => undefined))
            // one that cannot be opened reads as hidden
            if (!was || !now) return hides(own) || undefined
            // a second name of a file, which may be hidden by another one
            if (was.nlink > 1) return true
            // one that is saved in place is empty for a moment, its rule gone with the rest
            const isBeingSaved = was.ino !== now.ino || was.ctimeMs !== now.ctimeMs || was.size !== now.size || (now.size === 0 && now.ctimeMs > Date.now() - EMPTY_BASE_REREAD_MS)
            if (hides(own) || !isBeingSaved) return hides(own)
            // written to again and again: what it holds now tells
            if (i === LIST_TRIES && now.size > 0) return false
            if (i === 2 * LIST_TRIES) return true
            await new Promise(r => setTimeout(r, EMPTY_BASE_REREAD_MS / 4))
        }
    }
    const outside =
        by?.outside ??
        outsideLinks(
            canonicalRoot,
            (real, rel) => (rel === undefined || isOfApp(rel, real, canonicalRoot) ? elsewhere.isHidden(real) : hiddenFolder(rel, real)),
            hidesItself,
            (path, name) => readOwnVisibility(path, undefined, undefined, name),
        )
    const odds: Odds = { unnamed: [], pseudo: new Set() }
    const dirs = new Map<string, string>()
    const walked = await listVisibilityFiles(
        root,
        canonicalRoot,
        opts.maxEntries,
        repos,
        hiddenFolder,
        dirs,
        rel => Object.keys(ownRules).some(f => isWithin(fold(f), fold(rel))),
        fold,
        elsewhere,
        outside,
        odds,
    )
    // A folder of the vault that is really in a hidden one of another vault is as hidden as by a rule of this one. An
    // inbox is so already with one hidden file in it: there are no pages in such a folder (strayLink.ts).
    const inPages = (rel: string) => `${fold(rel)}/`.startsWith(fold('.daemon/pages/'))
    const shutElsewhere = new Set(Array.from(dirs).flatMap(([rel, real]) => (elsewhere.isHidden(real, inPages(rel)) ? [rel] : [])))
    const folderVisibility: Record<string, Visibility> = Object.assign(Object.create(null), ownRules)
    for (const rel of shutElsewhere) folderVisibility[rel] = 'hidden'
    const cascadeCache = new Map<string, Visibility>()
    const ruleHides = hidesBy(folderVisibility, cascadeCache)

    const besideHidden = hiddenBeside(canonicalRoot, channel, outside)

    const resolved = await mapWithConcurrency(
        walked,
        READ_CONCURRENCY,
        async (file): Promise<ResolvedFile> => {
            const { rel, canonicalAbs, dangling, closed, hidden, odd } = file
            const { dir, base } = splitRelPath(rel)
            // `explicit`: a neighbour's rule never reaches it by its name, nor its own a neighbour.
            if (closed || hidden) return { rel, abs: join(canonicalRoot, rel), canonicalAbs, dir, stem: rel, visibility: 'hidden', explicit: true, ...(closed && { closed }), ...(odd && { odd }) }
            // Memory notes (.daemon/memory/**) are gated by their OWN frontmatter only, NEVER folder
            // cascade — this keeps the native-tool deny list in agreement with the `recall` MCP tool /
            // searchMemory, which filter memory notes by frontmatter visibility and know nothing of the
            // folder-visibility map (documented in docs/vault/visibility.md). Applying the cascade here
            // would deny reading a memory .md that recall would still surface — a badge/enforcement split.
            // What another vault hides is the exception, there as anywhere.
            const cascade = inMemory(rel) && !shutElsewhere.has(dir)
                ? 'all'
                : cascadeForDir(dir, folderVisibility, cascadeCache, fold)
            // at its real place: the way there by a link may be missing, or lead elsewhere by now
            const path = file.target ?? canonicalAbs
            const at = odd?.at ?? path
            // another vault is outside whole. A name that is no text is taken in by its bytes
            const seen = dangling || odd ? undefined : (st?: Stats) => outside.file(path, st)
            let held: ResolvedFile['file']
            const onOpen = ({ dev, ino, nlink }: BigIntStats) => {
                if (nlink > 1n) held = { id: `${dev}:${ino}`, names: Number(nlink) }
            }
            const byPlace = await readOwnVisibility(at, seen, onOpen)
            if (!odd) outside.level(path, byPlace)
            // a link may name it as a base, whose rule is read in another way
            const isOtherKind = isBasePath(rel) !== isBasePath(at.toString())
            const byName = isOtherKind ? await readOwnVisibility(at, seen, onOpen, rel) : byPlace
            if (isOtherKind && !odd) outside.level(path, byName, rel)
            const rank = (level: FileVisibility) => (isVisibilityLiteral(level) ? VISIBILITY_RANK[level] : -1)
            const own = rank(byName) > rank(byPlace) ? byName : byPlace
            const explicit = isVisibilityLiteral(own)
            // where a link to nothing yet leads, what is made there later is as hidden as its folder
            const place = odd ? (odd.end ? namedAbove(odd.end).folder : (odd.in?.real ?? dirname(path))) : (file.target ?? (dangling ? leadsTo(canonicalAbs) : canonicalAbs))
            const linked = odd ? odd.end : file.target
            const isShut = !explicit && (elsewhere.isHidden(place) || (!dangling && linked !== undefined && (await besideHidden(linked))))
            const target = dangling && isShut ? place : dangling && !explicit ? undefined : file.target
            return {
                rel,
                abs: join(canonicalRoot, rel),
                canonicalAbs,
                ...(target !== undefined && { target }),
                ...(dangling && { dangling }),
                dir,
                stem: preDotStem(base),
                visibility: isVisibilityLiteral(own) ? own : isShut ? 'hidden' : cascade,
                explicit,
                ...(odd && { odd }),
                ...(held && { file: held }),
            }
        },
    )

    applyStemInheritance(resolved, fold)
    // the sandbox of an agent's shell closes such a file by itself, and keeps from this process what would tell
    const named = Array.from(byFile(resolved)).filter(([, paths]) => hasMoreNames(paths)).map(([id]) => id)
    const looksOutside = !opts.isAlone && named.length > 0 && !inShutShell()
    const others = looksOutside ? await hiddenFilesIn(elsewhere.vaults(), channel, new Set(named), besideHidden) : undefined
    const isHiddenFile = (id: string) => looksOutside && (elsewhere.isHiddenFile(id) || !others || others.has(id))
    // a level that a file has by its second name reaches those named like it, which may have a second name too
    const applyNames = () => {
        while (applyFileNames(resolved, isHiddenFile)) applyStemInheritance(resolved, fold)
    }
    applyNames()
    const byRule = new Set(resolved.filter(f => !f.explicit && !isVisibleToChannel(f.visibility, channel)))

    // Deleting a note moves it to `.trash/<ms>-<name>`, away from the folder rule that may hide it. So once the
    // vault restricts ANYTHING for this channel (a note, or a folderVisibility rule, its folder gone or not), a
    // trashed file is closed unless its item has a record of where it came from (trashOrigins.ts), and the level
    // recorded there, the rules of now for that place, its own level and those beside it in the item all show it.
    // When nothing is restricted the trash adds nothing: non-Claude chat backends refuse to start when any entry
    // is restricted, so a rule-free vault must stay at zero even with a non-empty trash.
    const folderRestricts = Object.values(folderVisibility).some(
        v => !isVisibleToChannel(v, channel),
    )
    const trashRestricts =
        folderRestricts ||
        resolved.some(
            f => !inTrash(f.rel) && !isVisibleToChannel(f.visibility, channel),
        )
    const origins = trashRestricts ? trashOrigins(root) : new Map<string, TrashOrigin>()
    /** What the record of its item gives the trashed file or folder `rel`. */
    const trashLevel = (rel: string, isFolder = false): Visibility => {
        const [, name, ...rest] = rel.split('/')
        const record = origins.get(`.trash/${name}`)
        if (!record) return 'hidden'
        const from = [record.from, ...rest].join('/')
        const dir = isFolder ? from : splitRelPath(from).dir
        const now = inMemory(from) && !shutElsewhere.has(dir) ? 'all' : cascadeForDir(dir, folderVisibility, cascadeCache, fold)
        return VISIBILITY_RANK[now] > VISIBILITY_RANK[record.level] ? now : record.level
    }
    if (trashRestricts) {
        for (const f of resolved) {
            if (!inTrash(f.rel)) continue
            const level = trashLevel(f.rel)
            if (VISIBILITY_RANK[level] > VISIBILITY_RANK[f.visibility]) f.visibility = level
        }
        applyStemInheritance(resolved, fold)
    }
    applyNames()
    applyLinkTargets(resolved)
    if (applyToCompanions(resolved, fold)) applyLinkTargets(resolved)
    const trashed = trashRestricts ? resolved.filter(f => inTrash(f.rel)) : []
    const openTrash = trashed.filter(f => isVisibleToChannel(f.visibility, channel))
    // a repository holds earlier text of what was in its folder, so all of that must be open
    const isShutRepo = (rel: string) =>
        trashRestricts &&
        inTrash(rel) &&
        (!isVisibleToChannel(trashLevel(rel, true), channel) || trashed.some(f => f.rel.startsWith(`${rel}/`) && !isVisibleToChannel(f.visibility, channel)))
    const hiddenRepos = repos.filter(r => isShutRepo(r.rel) || ruleHides(r.rel))

    // Past chats hidden from this channel (`.settings` chatVisibility) are entries too, so every
    // consumer — the sandbox, managedSettings, the CLI gate, isDeniedPath — denies their session files
    // exactly as it denies a hidden note. They do not restrict the trash: a chat is not a vault file.
    const chatEntries = await chatDenyEntries(root, canonicalRoot, channel)

    // The absolute spellings one restricted file is readable at, deduped, minus `abs` itself.
    //
    // Three produce an alias, and all are the same class of aliasing:
    //  - a symlinked DIRECTORY on the way to the file (canonicalAbs), and
    //  - the CALLER's own spelling of the vault root, when it differs from the canonical one. On
    //    macOS a vault opened as `/var/…` or `/tmp/…` canonicalizes to `/private/var/…` through a
    //    firmlink, and a tool reporting the path the session was actually started with would have
    //    matched nothing at all. Vaults under /Users are unaffected, which is why this hid so well.
    //  - a link to a FILE outside the vault (target). One to a file of this vault gives no alias: that
    //    file is an entry of its own when it is hidden, and a link in a hidden folder leaves it visible.
    //    Nor does a link in the trash to a file that its own `visibility` key shows.
    const shown = new Set(resolved.filter(f => f.explicit && isVisibleToChannel(f.visibility, channel)).map(f => f.target ?? f.canonicalAbs))
    const isPseudo = (rel: string) => Array.from(odds.pseudo).some(p => isWithin(rel, p))
    const entries: DenyEntry[] = (
        resolved
            .filter(f => !isVisibleToChannel(f.visibility, channel) && (!f.odd || f.odd.isNamed) && !isPseudo(f.rel))
            // One ENTRY per file — `entries.length` stays a count of NOTES, which is what the refusal
            // messages report — with the other spellings in `aliases` (absent in an ordinary vault).
            // Both candidates collapse into `abs` for a vault with no symlink and a canonical root, so the
            // dedupe below is what makes this a no-op there; no separate "are they equal" branch is needed.
            .map(f => {
                const aliases = [
                    ...new Set([
                        f.canonicalAbs,
                        join(root, f.rel),
                        ...(f.target !== undefined && !f.odd && !f.target.startsWith(join(canonicalRoot, sep)) && !(inTrash(f.rel) && shown.has(f.target)) ? [f.target] : []),
                    ]),
                ].filter(a => a !== f.abs)
                return {
                    rel: f.rel,
                    abs: f.abs,
                    ...(aliases.length > 0 && { aliases }),
                    ...(f.closed && { kind: 'folder' as const }),
                }
            })
    )
    const visible = resolved.filter(f => isVisibleToChannel(f.visibility, channel)).map(f => f.dir)
    for (const [rel, v] of Object.entries(folderVisibility)) if (isVisibleToChannel(v, channel)) visible.push(rel)
    const whole = wholeFolders({ root, canonicalRoot, dirs, visible, ruleHides, fold })
    // What no rule can name is kept shut by a rule on what is around it
    const around = [canonicalRoot, homedir(), tmpdir(), '/tmp', ...sandboxAllowWrite()].flatMap(bothSpellings)
    const isWide = (place: string) => around.some(p => isWithin(p, place))
    const added = new Set<string>()
    const add = (e: DenyEntry): void => {
        const key = JSON.stringify([e.abs, e.kind])
        if (!added.has(key)) entries.push(e)
        added.add(key)
    }
    /** The place outside the vault, which the walk did not reach by a path of the vault. */
    const addOutside = (place: string, kind?: 'folder') => add({ rel: place, abs: place, ...(kind && { kind }) })
    for (const f of resolved.filter(f => !isVisibleToChannel(f.visibility, channel))) {
        const { odd, target } = f
        if (!odd) {
            // by way of a link with a name that is no text, only the real place has a path
            if (isPseudo(f.rel) && !isWithin(target ?? f.canonicalAbs, canonicalRoot)) addOutside(target ?? f.canonicalAbs, f.closed && 'folder')
            continue
        }
        if (odd.in) {
            const { rel, real } = odd.in
            // the folder the daemon works in is never closed whole, no more than the vault
            if (rel === '' || fold(rel) === '.daemon' || (real !== undefined && !isWithin(real, canonicalRoot) && isWide(real))) {
                odds.unnamed.push({ folder: real ?? join(canonicalRoot, rel), name: f.rel.slice(rel ? rel.length + 1 : 0).split('/')[0]! })
            } else {
                const abs = join(canonicalRoot, rel)
                const aliases = Array.from(new Set([...(real === undefined ? [] : [real]), join(root, rel)])).filter(a => a !== abs)
                add({ rel, abs, ...(aliases.length > 0 && { aliases }), kind: 'folder' })
            }
        }
        if (odd.end) {
            const { folder, name } = namedAbove(odd.end)
            const rel = isWithin(folder, canonicalRoot) ? toPosix(relative(canonicalRoot, folder)) : undefined
            if (isWide(folder) || (rel !== undefined && fold(rel) === '.daemon')) odds.unnamed.push({ folder, name: name || basename(folder) })
            else if (rel === undefined) addOutside(folder, 'folder')
            else add({ rel, abs: folder, kind: 'folder' })
        }
        // a link with such a name to a file outside, which is closed where it is
        if (!odd.in && !odd.end && !odd.isNamed && target !== undefined && !isWithin(target, canonicalRoot)) addOutside(target)
    }
    const unseen = unseenFolders(root, canonicalRoot, folderVisibility, channel, resolved, hiddenRepos, fold)
    if (hiddenRepos.length > 0) {
        // A hidden folder with only its `.git` left still hides something: the `.git` is the entry.
        // A `.git` link to a folder that is no repository names none, and a rule on it would reach that folder.
        const only = entries.length === 0 && hiddenRepos.find(r => !isStrayGitLink(join(r.canonicalAbs, '.git')))
        if (only) {
            const { rel, canonicalAbs } = only
            const abs = join(canonicalRoot, rel, '.git')
            const aliases = Array.from(new Set([join(canonicalAbs, '.git'), join(root, rel, '.git')])).filter(a => a !== abs)
            entries.push({ rel: join(rel, '.git'), abs, ...(aliases.length > 0 && { aliases }) })
        }
        if (entries[0]) entries[0].repos = Array.from(new Set(hiddenRepos.flatMap(r => [join(canonicalRoot, r.rel), r.canonicalAbs])))
    }
    const notes = entries.length > 0
    const treesOf = worktreeLister(root)
    const places = notes || unseen.length > 0 ? worktreePlaces(root, entries, treesOf) : { closed: [], beside: [], later: [] }
    const worktrees = [...places.closed, ...places.beside]
    const inVault = worktrees.filter(w => isWithin(w, canonicalRoot)).map(w => w.slice(canonicalRoot.length + 1))
    const runs = (await Promise.all([...new Set([...(notes ? [...RUN_FOLDERS, WORKTREES] : []), ...inVault])].map(r => runRecordsEntry(root, canonicalRoot, r)))).flat()
    const mirrored = otherCheckoutForms(root, treesOf)
    for (const e of entries) {
        const more = isAbsolute(e.rel) ? [] : mirrored(e.rel)
        if (more.length > 0) e.aliases = Array.from(new Set([...(e.aliases ?? []), ...more]))
    }
    const list = [...entries, ...runs, ...chatEntries]
    if (odds.unnamed.length > 0) unnamedByList.set(list, odds.unnamed)
    placesTwiceByList.set(list, resolved.flatMap(f => (f.file && !f.odd && !f.dangling ? [{ id: f.file.id, at: f.target ?? f.canonicalAbs }] : [])))
    oddFilesByList.set(list, resolved.flatMap(f => (f.odd && f.file && !isVisibleToChannel(f.visibility, channel) ? [f.file.id] : [])))
    const shutFiles = resolved.filter(f => !isVisibleToChannel(f.visibility, channel))
    const notPackaged = shutFiles.filter(f => !/(^|\/)node_modules\//.test(f.rel))
    twiceByList.set(list, new Map(Array.from(byFile(notPackaged), ([id, files]) => [id, { paths: files.map(f => f.target ?? f.canonicalAbs), isOutside: hasMoreNames(files) }] as const)))
    if (unseen.length > 0) unseenByList.set(list, Array.from(new Set(unseen.flatMap(u => [...u.forms, ...mirrored(u.rel)]))))
    elsewhereByList.set(list, { elsewhere, outside })
    worktreesByList.set(list, worktrees)
    depthByList.set(list, Math.max(...bothSpellings(root).map(p => p.split(sep).length - 1)))
    nestedByList.set(list, Array.from(dirs).flatMap(([rel, real]) => (rel.endsWith(`/${CLAUDE_FOLDER}`) && !worktrees.some(w => isWithin(real, w)) ? [real] : [])))
    laterWorktreesByList.set(list, places.later)
    const wholeRels = whole.filter(p => isWithin(p, canonicalRoot)).map(p => p.slice(canonicalRoot.length + 1))
    // a folder in the trash with nothing open in it is one rule too
    const shutItems = Array.from(Map.groupBy(trashed, f => f.rel.split('/', 2).join('/'))).flatMap(([item, files]) =>
        dirs.get(item) === join(canonicalRoot, item) && files.every(f => !isVisibleToChannel(f.visibility, channel)) ? Array.from(new Set([join(canonicalRoot, item), join(root, item)])) : [],
    )
    ruledByList.set(list, [...whole, ...wholeRels.flatMap(mirrored), ...shutItems])
    wholeByList.set(list, [...ruledByList.get(list)!, ...worktrees])
    if (trashRestricts) {
        if (openTrash.length === 0) trashHiddenLists.add(list)
        openSinceByList.set(list, openTrash.reduce((since, f) => Math.min(since, deletedAt(f.rel)), Infinity))
    }
    const again = closedAgain({ files: shutFiles, byRule, dirs, roots: [canonicalRoot, root], mirrored })
    if (again) againByList.set(list, again)
    if (opts.places) {
        const add = (place: string, shown: boolean) => opts.places!.set(place, shown || opts.places!.get(place) === true)
        for (const f of resolved) add(f.dangling ? leadsTo(f.canonicalAbs) : (f.target ?? f.canonicalAbs), isVisibleToChannel(f.visibility, channel))
        for (const [rel, real] of dirs) add(real, !shutElsewhere.has(rel) && (inMemory(rel) || !ruleHides(rel)))
        // the walk passes these by
        const settings = join(canonicalRoot, '.settings')
        for (const p of [settings, ...childDirs(settings), ...['.git', ...RUN_FOLDERS].map(n => join(canonicalRoot, n))]) if (leadsTo(p) !== p) add(leadsTo(p), true)
    }
    return list
}

/**
 * Tells a path that needs no rule on macOS: one through a link, when what it leads to is closed at its real place.
 * The file tools and the sandbox judge both the path they are given and where it leads, so a rule for the link
 * closes nothing more, and a script can make hundreds of links to one hidden folder.
 *
 * The next session finds a hidden place outside the vault through the links, so those it needs keep their rules,
 * which hold them in place: each path that a rule hides (`byRule`), one path to each such place, and every link
 * of the vault on the way. That one path has, when there is any, no other link that a script could take away.
 * `files` are the hidden ones, in the order of the walk. Undefined when no link leads to any.
 */
function closedAgain({ files, byRule, dirs, roots, mirrored }: {
    files: ResolvedFile[]
    byRule: Set<ResolvedFile>
    dirs: Map<string, string>
    roots: [canonical: string, given: string]
    mirrored: (rel: string) => string[]
}): ((path: string) => boolean) | undefined {
    const own = roots[0]
    const placeOf = (f: ResolvedFile) => f.target ?? f.canonicalAbs
    const linked = files.filter(f => placeOf(f) !== f.abs)
    if (linked.length === 0) return undefined
    const direct = new Set(files.filter(f => placeOf(f) === f.abs).map(f => f.abs))
    const ruled = new Set(linked.filter(f => byRule.has(f)))
    const firsts = new Map<string, string | undefined>([['', undefined]])
    /** The first link on the way to the folder `rel`, itself included. */
    const firstLink = (rel: string): string | undefined => {
        if (!firsts.has(rel)) {
            const { dir, base } = splitRelPath(rel)
            firsts.set(rel, firstLink(dir) ?? (dirs.get(rel) === join(dirs.get(dir) ?? own, base) ? undefined : rel))
        }
        return firsts.get(rel)
    }
    const linkOf = (f: ResolvedFile) => firstLink(f.dir) ?? f.rel

    const build = () => {
        const onWay = new Map<string, string[]>()
        const linksTo = (f: ResolvedFile): string[] => {
            const at = f.target === undefined ? dirname(f.abs) : f.abs
            const known = onWay.get(at) ?? linksOn(at)
            onWay.set(at, known)
            return known
        }
        const open = [own, tmpdir(), '/tmp', ...sandboxAllowWrite()].flatMap(bothSpellings)
        const isFirm = (f: ResolvedFile) => !linksTo(f).slice(1).some(l => open.some(o => isWithin(l, o)))
        const chosen = new Map<string, { file: ResolvedFile; firm: boolean }>()
        const kept = new Set<ResolvedFile>()
        for (const f of linked) {
            const place = placeOf(f)
            if (direct.has(place)) continue
            if (ruled.has(f)) kept.add(f)
            if (!chosen.get(place)?.firm) {
                const firm = isFirm(f)
                if (firm || !chosen.has(place)) chosen.set(place, { file: f, firm })
            }
        }
        for (const { file } of chosen.values()) kept.add(file)
        const needed = new Set<string>()
        for (const f of kept) {
            needed.add(linkOf(f))
            for (const l of linksTo(f)) if (isWithin(l, own)) needed.add(l.slice(own.length + 1))
        }
        const again = linked.filter(f => !needed.has(linkOf(f)) && (direct.has(placeOf(f)) || chosen.has(placeOf(f))))
        const rels = again.map(f => f.rel)
        const spelled = (names: string[]) => names.flatMap(rel => roots.map(r => join(r, rel)))
        // in another checkout, only a link that is there may lead somewhere else
        const paths = new Set([...spelled(rels), ...rels.flatMap(mirrored).filter(p => !existsSync(p))])
        const folders = new Set(spelled(Array.from(new Set(again.map(linkOf)))))
        const isBehind = (path: string): boolean => folders.has(path) || (path !== dirname(path) && isBehind(dirname(path)))
        return (path: string) => paths.has(path) || isBehind(path)
    }
    let tell: ReturnType<typeof build> | undefined
    return path => (tell ??= build())(path)
}

/** The real place of each link that the system follows on the way to `path`, in order. */
function linksOn(path: string): string[] {
    const out: string[] = []
    const namesOf = (p: string) => p.slice(parse(p).root.length).split(SEPARATORS).filter(Boolean)
    const left = namesOf(path)
    let at = parse(path).root || sep
    while (left.length > 0 && out.length < MAX_LINKS) {
        const name = left.shift()!
        if (name === '.') continue
        if (name === '..') {
            at = dirname(at)
            continue
        }
        const next = join(at, name)
        if (!isLink(next)) {
            at = next
            continue
        }
        out.push(next)
        const to = readlinkSync(next)
        if (isAbsolute(to)) at = rootOf(to, next)
        left.unshift(...namesOf(to))
    }
    return out
}

/**
 * The folders for {@link wholeByList}: each one that a rule hides and that is neither one of `visible` (the
 * folders that hold a visible file, or that a rule shows) nor above one, without those inside another.
 * `.daemon` is never one, because the agent works in it, and neither is the trash, where it deletes to.
 *
 * A folder reached through a link is also named at its real place, when that is outside the vault: one inside
 * is visible or hidden by its own name. A real place that holds the vault, the home folder or
 * {@link sandboxAllowWrite} stays a list of files.
 */
function wholeFolders({ root, canonicalRoot, dirs, visible, ruleHides, fold }: {
    root: string
    canonicalRoot: string
    dirs: Map<string, string>
    visible: string[]
    ruleHides: (dir: string) => boolean
    fold: NameFold
}): string[] {
    const open = new Set<string>()
    for (const dir of visible) for (let at = dir; at !== '' && !open.has(fold(at)); at = splitRelPath(at).dir) open.add(fold(at))
    const kept = (rel: string) => ['.daemon', '.trash'].includes(fold(rel.split('/')[0]!))
    const whole = (rel: string) => rel !== '' && !kept(rel) && ruleHides(rel) && !open.has(fold(rel))
    const needed = [canonicalRoot, homedir(), ...sandboxAllowWrite()].flatMap(bothSpellings)
    const out = new Set<string>()
    for (const [rel, real] of dirs) {
        if (!whole(rel)) continue
        const { dir, base } = splitRelPath(rel)
        const top = !whole(dir)
        if (top) for (const at of [canonicalRoot, root]) out.add(join(at, rel))
        // below another whole folder, only a link leads to a place that one does not cover
        const linked = real !== join(dirs.get(dir) ?? canonicalRoot, base)
        if ((top || linked) && !isWithin(real, canonicalRoot) && !needed.some(p => isWithin(p, real))) out.add(real)
    }
    return Array.from(out)
}

export const isWithin = (p: string, folder: string): boolean => p === folder || p.startsWith(folder.endsWith(sep) ? folder : folder + sep)

/** What a caller already has of a file: its text, or `true` when it was read but its text is not at hand. */
export type ReadAlready = string | true

/** Whether a file's own text hides it from `channel`; undefined when the text names no level. */
export async function textRestricted(rel: string, channel: VisibilityChannel, text: string): Promise<boolean | undefined> {
    const own = await visibilityOfBytes(rel, new TextEncoder().encode(text))
    return own === undefined ? undefined : !isVisibleToChannel(own, channel)
}

/** Tells of a real place in the vault whether it is in another vault inside this one, whose rules hide there too. While
 *  the list of vaults cannot be read, each folder with settings of its own counts as one. */
function innerVaultCheck(root: string, canonicalRoot: string): (real: string) => boolean {
    const others = otherVaults(root)
    if (others) {
        const inner = others.map(realOr).filter(v => isWithin(v, canonicalRoot))
        return real => inner.some(v => isWithin(real, v))
    }
    const hasSettings = new Map<string, boolean>()
    const isVault = (folder: string): boolean => {
        const is = hasSettings.get(folder) ?? ['.settings', 'settings.yaml'].some(name => existsSync(join(folder, name)))
        hasSettings.set(folder, is)
        return is
    }
    return real => {
        for (let at = real; at !== canonicalRoot && isWithin(at, canonicalRoot); at = dirname(at)) if (isVault(at)) return true
        return false
    }
}

/** Whether `rel` is in another vault that is inside the one at `root`. */
export const isInInnerVault = (root: string, rel: string): boolean => innerVaultCheck(root, realOr(root))(join(realOr(root), rel))

/** Whether the file at `path` has more names than one, so that its level rests on the others too. */
export const hasSecondName = (path: string): boolean => {
    const st = statSync(path, { throwIfNoEntry: false })
    return st !== undefined && st.isFile() && st.nlink > 1
}

/** Whether the file `rel` is hidden from `channel` now, by the walk's rules but from the file, its folder
 *  and the settings alone, so it costs a few small reads whatever the vault's size. A file `read` already
 *  is judged by that text even when it has gone since, and is hidden when it has gone without one. `rel`
 *  names a real place in the vault: no link on the way, not in the trash or `.daemon`, whose level rests
 *  on other files. A file that a hidden folder also reaches through a link is found by the walk only, and so
 *  is one with a second name ({@link hasSecondName}). A folder is never hidden here: its rule and the hidden files in it are the caller's to ask about. */
export async function fileRestrictedNow(
    root: string,
    rel: string,
    channel: VisibilityChannel,
    read?: ReadAlready,
): Promise<boolean> {
    const folders = await readFolderVisibilityResult(root)
    if (!folders.ok) throw new VisibilityUndeterminedError(folders.reason)
    const abs = join(root, rel)
    const fold = nameFoldFor(root)
    const found = await stat(abs).catch(() => null)
    if (found?.isDirectory()) return false
    if (!found && read === true) return true
    if (typeof read === 'string' && read !== '') {
        const byText = await textRestricted(rel, channel, read)
        if (byText !== undefined) return byText
    } else {
        const own = await readOwnVisibility(abs)
        if (own !== undefined) return !isVisibleToChannel(own, channel)
    }
    const { dir, base } = splitRelPath(rel)
    if (!isVisibleToChannel(resolveFolderVisibility(dir, folders.map, fold), channel)) return true
    if (!found && !read) return false
    const folder = dirname(abs)
    const stem = fold(preDotStem(base))
    const names = await readdir(folder).catch((e: NodeJS.ErrnoException) => {
        if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return []
        throw new VisibilityUndeterminedError(`cannot list ${folder}: ${e.message}`)
    })
    const mates = names.filter(n => n !== base && fold(preDotStem(n)) === stem)
    const hidden = await mapWithConcurrency(mates, READ_CONCURRENCY, async name => {
        const mate = join(folder, name)
        if ((await stat(mate).catch(() => null))?.isDirectory()) return false
        const own = await readOwnVisibility(mate)
        return own !== undefined && !isVisibleToChannel(own, channel)
    })
    return hidden.includes(true)
}

/** A folder that a rule hides and that holds no file the walk found, with every absolute spelling it can be
 *  reached at. */
interface UnseenFolder {
    rel: string
    forms: string[]
}

/** The folders a rule hides for `channel` that the walk found nothing in, and that have no `.git` of their
 *  own (those are held as repositories). Each is named by the rule's own spelling, joined onto the root as
 *  written and as resolved, and by each place a link at it leads to, so a disk that mounts there later is
 *  covered whatever it brings. */
function unseenFolders(
    root: string,
    canonicalRoot: string,
    rules: Record<string, Visibility>,
    channel: VisibilityChannel,
    walked: { rel: string; closed?: true }[],
    repos: WalkedFile[],
    fold: NameFold,
): UnseenFolder[] {
    const held = new Set<string>(repos.map(r => fold(r.rel)))
    const filled = new Set<string>()
    for (const f of walked)
        for (let at = f.closed ? f.rel : splitRelPath(f.rel).dir; at !== '' && !filled.has(fold(at)); at = splitRelPath(at).dir) filled.add(fold(at))
    const out: UnseenFolder[] = []
    for (const [rel, v] of Object.entries(rules)) {
        if (!rel || rel.split('/').includes('..') || isVisibleToChannel(v, channel)) continue
        if (filled.has(fold(rel)) || held.has(fold(rel))) continue
        out.push({ rel, forms: Array.from(new Set([canonicalRoot, root].flatMap(base => linkPlaces(join(base, rel))))) })
    }
    return out
}

/** One entry for a folder of daemon run state (`RUN_FOLDERS`), which names hidden files and the git ids
 *  of their old contents. Like the trash, it is restricted once a note is; nothing when it is absent. */
async function runRecordsEntry(root: string, canonicalRoot: string, rel: string): Promise<DenyEntry[]> {
    const abs = join(canonicalRoot, rel)
    const real = await realpath(abs).catch(() => null)
    if (real === null || leadsAround(canonicalRoot, abs)) return []
    const aliases = [...new Set([real, join(root, rel)])].filter(a => a !== abs)
    return [{ rel, abs, ...(aliases.length > 0 ? { aliases } : {}), kind: 'runs' }]
}

/** The deny entries for past chats hidden from `channel`. A `chatVisibility` that does not parse is
 *  undetermined, as a broken `folderVisibility` is. */
async function chatDenyEntries(
    root: string,
    canonicalRoot: string,
    channel: VisibilityChannel,
): Promise<DenyEntry[]> {
    const chats = await readChatVisibility(root)
    if (!chats.ok) throw new VisibilityUndeterminedError(chats.reason)
    const files = await restrictedChatFiles(
        [canonicalRoot, root],
        chats.rules,
        channel,
    )
    // The sandbox matches the resolved path, and `~/.claude` is often a link into a dotfiles folder.
    return files.map(abs => {
        const aliases = bothSpellings(abs).slice(1)
        return { rel: abs, abs, ...(aliases.length > 0 && { aliases }), kind: 'chat' as const }
    })
}

/** Whether each parenthesis in `text` is one of a pair with something in it. */
function hasPairs(text: string): boolean {
    let open = 0
    for (const c of text) {
        if (c === '(') open++
        if (c === ')' && --open < 0) return false
    }
    return open === 0 && !text.includes('()')
}

/** `pattern` as a rule takes it: some versions of Claude Code take none with parentheses that are no pairs, or with nothing
 *  between them. Those become a set of the few characters around them, so that no digit or letter there is closed too. */
const ruleText = (pattern: string): string => (hasPairs(pattern) ? pattern : pattern.replace(/[()]/g, "['-,]"))

/** `path` as the text a rule names it by, one per Unicode form: the file tools match a rule in one
 *  form against a name the disk may store in the other. Claude Code reads that text as a pattern, for
 *  its file tools and again for the sandbox it gives Bash, and the two do not agree on a backslash
 *  escape. So each character a pattern gives a meaning is left to `?`, any one character. */
function rulePaths(path: string): string[] {
    const pattern = path.replace(/[[\]*?!#\\]/g, '?')
    return Array.from(new Set([pattern.normalize('NFC'), pattern.normalize('NFD')]))
}

/**
 * The `managedSettings.permissions.deny` list an agent session starts with: every spelling of what `entries`
 * hides, the folders a rule hides that hold nothing yet, and the {@link machineDenyPaths}.
 *
 * Two rules per path. `Edit` covers Write and NotebookEdit too, and either one covers what is in a folder and
 * a path the model gives relative to the vault. A path is written `//path`, from the root of the disk: Claude
 * Code reads `/path` as one under the folder the rule came from. It gives the same rules to the sandbox of its
 * shell, where the whole list must fit in one command line ({@link early}).
 */
export function buildAgentDeny(entries: DenyEntry[], platform: NodeJS.Platform = process.platform): string[] {
    const others = (othersByList.get(entries)?.lists ?? []).flatMap(l => buildAgentDeny(l.ruled, platform))
    if (!hidesAnything(entries)) return Array.from(new Set(others))
    const unseen = [...unseenForms(entries), ...(worktreesByList.get(entries) ?? [])]
    const { paths, named } = foldedFor([...absDenyPaths(entries), ...unseen], entries, platform)
    const all = [...paths, ...machineDenyPaths()]
    // On Linux the sandbox stands a file in for a missing path it may not write.
    const empty = new Set(platform === 'linux' ? unseen.filter(p => !existsSync(p)) : [])
    const from = (path: string) => (platform === 'darwin' ? early(path) : path)
    const patterns = (list: string[]) => [
        ...list.flatMap(rulePaths).map(from),
        ...named.flatMap(t => rulePaths(t.folder).map(f => `${from(f)}/${t.names}`)),
    ]
    const rules = (tool: string, list: string[]) => patterns(list).map(ruleText).map(p => `${tool}(${p.startsWith('/') ? '/' : ''}${p})`)
    return Array.from(new Set([...rules('Read', all), ...rules('Edit', all.filter(p => !empty.has(p))), ...others]))
}

/** A pattern for some of what is in `folder`: `names` is matched against one name. */
type NamesIn = { folder: string; names: string }

/** How many folders below the depth of the vault macOS closes a path by itself. */
const DEEPEST = 32

/** The depth of the vault of each list, in names. */
const depthByList = new WeakMap<DenyEntry[], number>()

/** `paths`, each one deeper than {@link DEEPEST} as the folder on the way to it at that depth, which closes what is
 *  in it. For macOS, where Claude Code names every folder above a closed path in the arguments of each command: a
 *  chain of links that a script made can lead hundreds of folders deep, and no command would start. */
function cutDeep(paths: string[], entries: DenyEntry[]): string[] {
    const most = (depthByList.get(entries) ?? 0) + DEEPEST
    return Array.from(new Set(paths.map(p => (isAbsolute(p) ? p.split(sep).slice(0, most + 1).join(sep) : p))))
}

/**
 * `paths` in as few rules as macOS allows: a folder hidden whole for what is in it, and `named` for the files
 * in the trash. Linux keeps the list. There the sandbox lays an empty folder over a denied one, and what a
 * script writes in it would be lost without an error. On both, `named` holds the worktrees made later.
 */
function foldedFor(paths: string[], entries: DenyEntry[], platform: NodeJS.Platform): { paths: string[]; named: NamesIn[] } {
    const later = laterWorktreesByList.get(entries) ?? []
    if (platform !== 'darwin') return { paths: mountPlaces(paths, platform), named: later }
    const { covers, trash } = trashNames(entries)
    const again = againByList.get(entries)
    const whole = (wholeByList.get(entries) ?? []).filter(f => !covers(f))
    return { paths: foldInto(cutDeep(paths.filter(p => !covers(p) && !again?.(p)), entries), cutDeep(whole, entries)), named: [...trash, ...later] }
}

const TRASHED = /^(\d{13})-/

/**
 * The hidden files of the trash as patterns. A name there starts with the time of its deletion
 * (`stampedTrashPath`), so a few patterns cover every name up to the newest one. What an agent deletes while
 * its session runs gets a later time, and it can still restore that. The patterns end before the oldest deletion
 * that something is open of; the closed files after it are named one by one.
 */
function trashNames(entries: DenyEntry[], now = Date.now()): { covers: (path: string) => boolean; trash: NamesIn[] } {
    const folders = new Set<string>()
    let newest = 0
    const openSince = openSinceByList.get(entries)
    for (const e of openSince === undefined ? [] : entries) {
        // the folder as the disk spells it, `.trash` or `.Trash`
        const top = e.rel.split('/', 1)[0]!
        const stamp = e.kind === 'chat' || !inTrash(e.rel) ? undefined : TRASHED.exec(e.rel.slice(top.length + 1))?.[1]
        if (stamp === undefined || Number(stamp) > now || Number(stamp) >= openSince!) continue
        newest = Math.max(newest, Number(stamp))
        for (const form of absForms(e)) if (form.endsWith(`/${e.rel}`)) folders.add(form.slice(0, -e.rel.length) + top)
    }
    const covers = (path: string) => {
        for (const folder of folders) {
            const stamp = path.startsWith(`${folder}/`) ? TRASHED.exec(path.slice(folder.length + 1))?.[1] : undefined
            if (stamp !== undefined && Number(stamp) <= newest) return true
        }
        return false
    }
    const digits = String(newest)
    const names = [`${digits}-*`]
    for (let i = 0; i < digits.length; i++) {
        const d = Number(digits[i])
        if (d > 0) names.push(`${digits.slice(0, i)}${d === 1 ? '0' : `[0-${d - 1}]`}*`)
    }
    return { covers, trash: Array.from(folders).flatMap(folder => names.map(n => ({ folder, names: n }))) }
}

/** The absolute paths only — what `sandbox.filesystem.denyRead` requires. Every spelling of every
 *  entry (see {@link DenyEntry.aliases}), not one per file. */
export function absDenyPaths(entries: DenyEntry[]): string[] {
    return entries.flatMap(absForms)
}

/** The most that is read of a file git keeps a path in. Git itself takes no larger `.git` file. */
const GIT_TEXT_MAX = 1024 * 1024

/** How many times git follows one object store to the next (`objects/info/alternates`). */
const ALTERNATES_DEPTH = 5

/** What holds text in a git folder, for one that cannot be held whole. `logs/HEAD` tells git's own logs
 *  from another program's. */
const GIT_TEXT_PARTS = ['objects', 'logs/HEAD', 'logs/refs', 'modules', 'lfs', 'rr-cache', 'rebase-merge', 'rebase-apply', 'COMMIT_EDITMSG', 'MERGE_MSG', 'SQUASH_MSG']

/** The names git itself puts in a git folder or an object store. */
const GIT_NAMES =
    /^(objects|refs|logs|info|hooks|branches|worktrees|modules|lfs|annex|rr-cache|rebase-merge|rebase-apply|sequencer|reftable|config(\.worktree)?|description|index|packed-refs|shallow|commondir|gitdir|locked|gc\.(log|pid)|[A-Z_]*(HEAD|MSG|MERGE_RR|MERGE_MODE|AUTO_MERGE)|fsmonitor-.*|.*\.lock|pack|[0-9a-f]{2}|tmp_.*|\.DS_Store)$/

/** A path with a `.git` or `<name>.git` folder in it. */
const GIT_PATH = /\.git(\/|$)/

const isMissing = (e: unknown) => ['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException)?.code ?? '')

/** The start of a regular file, or '' for anything else (a pipe would never answer). */
function gitText(path: string): string {
    let fd: number | undefined
    try {
        const st = statSync(path)
        if (!st.isFile()) return ''
        const buf = Buffer.alloc(Math.min(st.size, GIT_TEXT_MAX))
        fd = openSync(path, 'r')
        return buf.toString('utf8', 0, readSync(fd, buf, 0, buf.length, 0))
    } catch {
        return ''
    } finally {
        if (fd !== undefined) closeSync(fd)
    }
}

/** The path a `.git` or `commondir` file names: all of it up to the last line end, as git reads it, and
 *  its first line trimmed, as a person would. */
function namedPaths(text: string, key: string): string[] {
    const exact = text.startsWith(key) ? text.slice(key.length).replace(/[\r\n]+$/, '') : ''
    const word = key.trim()
    const line = text.split(/\r?\n/).find(l => l.startsWith(word)) ?? ''
    return Array.from(new Set([exact, line.slice(word.length).trim()])).filter(p => p && !p.includes('\0'))
}

/** `path` from `base` one step at a time, the way the system opens it: `..` after a link leaves the
 *  folder the link leads to. */
function stepTo(base: string, path: string): string {
    const start = isAbsolute(path) ? rootOf(path, base) : ''
    const steps = path.slice(parse(path).root.length).split(SEPARATORS).filter(s => s && s !== '.')
    if (steps.length > 1024) return resolve(base, path)
    let at = start || realOr(base)
    // how many of the last names are not there: nothing below the first of them is either
    let missing = 0
    for (const s of steps) {
        if (s === '..') {
            at = dirname(at)
            missing = Math.max(0, missing - 1)
        } else if (missing > 0) {
            at = join(at, s)
            missing++
        } else
            try {
                at = realpathSync(join(at, s))
            } catch {
                at = join(at, s)
                missing = 1
            }
    }
    return at
}

/** The paths `objects/info/alternates` lists, a quoted one unquoted as git does it. */
function alternateLines(store: string): string[] {
    const unquote = (l: string) => {
        const bytes = Buffer.from(l.slice(1, l.lastIndexOf('"')), 'utf8').toString('latin1')
        const plain = bytes.replace(/\\([0-7]{3}|.)/g, (_, c: string) =>
            c.length === 3 ? String.fromCharCode(parseInt(c, 8)) : (({ n: '\n', t: '\t', r: '\r' })[c] ?? c))
        return Buffer.from(plain, 'latin1').toString('utf8')
    }
    const lines = gitText(join(store, 'info', 'alternates')).split('\n')
    return Array.from(new Set(lines.flatMap(l => [l, l.trim(), ...(l.startsWith('"') ? [unquote(l)] : [])])))
        .filter(l => l && !l.startsWith('#') && !l.includes('\0'))
}

/** The folders of an object store that hold its objects: `pack` and those named by two hex digits. */
function storeParts(store: string): string[] {
    try {
        return readdirSync(store).filter(n => n === 'pack' || /^[0-9a-f]{2}$/.test(n))
    } catch {
        return []
    }
}

function hasObjects(dir: string, name: RegExp): boolean {
    try {
        return readdirSync(dir).some(f => name.test(f))
    } catch {
        return false
    }
}

/** Whether `dir` is a git object store: it holds an object or a pack, or is laid out as an empty one. One
 *  that may not be read counts as one. */
function isObjectStore(dir: string): boolean {
    try {
        const names = readdirSync(dir)
        if (names.includes('pack') && names.includes('info')) return true
        return storeParts(dir).some(n => hasObjects(join(dir, n), n === 'pack' ? /\.pack$/ : /^[0-9a-f]{38,}$/))
    } catch (e) {
        return !isMissing(e)
    }
}

/** Whether `dir` is a git folder, or enough of one to hold history. One that may not be read counts. */
function isGitFolder(dir: string): boolean {
    try {
        readdirSync(dir)
    } catch (e) {
        return !isMissing(e)
    }
    return /^(ref:|[0-9a-f]{40})/.test(gitText(join(dir, 'HEAD'))) || isObjectStore(join(dir, 'objects'))
}

/** Whether `dot` is a link to a folder that holds no git history. */
function isStrayGitLink(dot: string): boolean {
    try {
        return lstatSync(dot).isSymbolicLink() && statSync(dot).isDirectory() && !GIT_PATH.test(realOr(dot)) && !isGitFolder(dot)
    } catch {
        return false
    }
}

/** One folder whatever it is called, or null when there is none. */
function folderId(path: string): string | null {
    try {
        const st = statSync(path, { bigint: true })
        return `${st.dev}:${st.ino}`
    } catch {
        return null
    }
}

/**
 * Collects the git folders that hold the history of a vault's hidden files. `look` takes a folder and
 * adds what its `.git` stands for: itself and, when it is a file or a link (a worktree, a submodule, a
 * separate git folder), the folder it leads to, the shared one that folder's `commondir` names, and the
 * object stores the repository borrows from, each of which may borrow in turn.
 *
 * A pointer is text anyone with write access can leave in the vault, so what it names is held only when
 * it is a git folder or an object store. One that the vault is, or is inside, and one that also holds
 * other things, is not held whole: the parts of it that hold history are. Never throws.
 */
function gitCollector(vaultRoots: string[]) {
    const found = new Set<string>()
    const around = new Set<string | null>()
    for (const root of vaultRoots)
        for (let d = root; ; d = dirname(d)) {
            const id = folderId(d)
            if (id) around.add(id)
            if (d === dirname(d)) break
        }
    const holdsVault = (path: string) => around.has(folderId(path))
    const real = new Set<string>()
    const add = (path: string) => {
        found.add(path)
        real.add(realOr(path))
    }
    const isHeld = (path: string) => {
        for (let d = path; ; d = dirname(d)) {
            if (real.has(d)) return true
            if (d === dirname(d)) return false
        }
    }
    const onlyGit = (dir: string) => {
        try {
            return GIT_PATH.test(dir) || readdirSync(dir).every(n => GIT_NAMES.test(n))
        } catch {
            return true
        }
    }
    const hold = (dir: string, parts: () => string[]) => {
        if (!holdsVault(dir) && onlyGit(dir)) add(dir)
        else for (const p of parts().map(n => join(dir, n))) if (existsSync(p) && !holdsVault(p)) add(p)
    }
    /** How far down its chain each object store was met; one met nearer is followed again. */
    const depths = new Map<string, number>()
    const addStore = (path: string, depth: number) => {
        const store = realOr(path)
        if ((depths.get(store) ?? Infinity) <= depth || !existsSync(store)) return
        if (!GIT_PATH.test(store) && !isObjectStore(store)) return
        depths.set(store, depth)
        if (!isHeld(store)) hold(store, () => storeParts(store))
        const pack = realOr(join(store, 'pack'))
        if (!isHeld(pack) && !holdsVault(pack) && hasObjects(pack, /\.pack$/)) add(pack)
        if (depth > ALTERNATES_DEPTH) return
        for (const l of alternateLines(store)) addStore(resolve(store, l), depth + 1)
    }
    // By its name too: the disk it is on may not be mounted now.
    const isGit = (path: string) => GIT_PATH.test(path) || isGitFolder(path)
    const addFolder = (dir: string) => {
        hold(dir, () => GIT_TEXT_PARTS)
        const shared = namedPaths(gitText(join(dir, 'commondir')), '').map(p => stepTo(dir, p)).filter(isGit)
        for (const s of shared) hold(s, () => GIT_TEXT_PARTS)
        for (const d of [dir, ...shared]) addStore(join(d, 'objects'), 0)
    }
    const addTarget = (path: string) => {
        if (isGit(path)) addFolder(path)
    }
    const look = (dir: string) => {
        const dot = join(dir, '.git')
        try {
            const link = lstatSync(dot).isSymbolicLink()
            if (!link && !holdsVault(dot)) add(dot)
            const st = statSync(dot)
            if (st.isDirectory()) {
                if (link) addTarget(realOr(dot))
                else addFolder(dot)
            } else if (st.isFile())
                for (const p of namedPaths(gitText(dot), 'gitdir: ')) {
                    addTarget(stepTo(dir, p))
                    addTarget(resolve(dir, p))
                }
            // Codex takes a rule on a link to mean what it leads to, so a link to anything else has none.
            if (link && isHeld(realOr(dot))) found.add(dot)
        } catch (e) {
            if (!isMissing(e) && !isLink(dot)) found.add(dot)
        }
    }
    return { found, look }
}

/**
 * Every git folder whose history holds earlier text of the vault's notes: the vault's own `.git`
 * (listed even when it is absent) and the `.git` of each folder above it. A vault kept inside a
 * bigger repository, or one whose `.git` is a file pointing elsewhere (a worktree or a submodule),
 * has its history where `<vault>/.git` is not, and `git -C .. show HEAD:<vault folder>/<note>` reads a
 * hidden note back out of it. A repository nested in the vault holds the history of the hidden notes
 * inside it, so the walk starts again from the folder of each hidden entry, each folder looked at
 * once, and stops where it meets the vault. A `.git` that leads elsewhere is followed
 * ({@link gitCollector}). A few stats per folder, no git process; every folder in both spellings, as
 * {@link bothSpellings} gives them.
 *
 * `entries` must be the files themselves: a folder standing in for its files says nothing about the
 * repositories inside it.
 */
export function gitHistoryPaths(vaultRoot: string, entries: DenyEntry[] = []): string[] {
    const roots = new Set(bothSpellings(vaultRoot))
    const { found, look } = gitCollector(Array.from(roots))
    if (!isLink(join(vaultRoot, '.git'))) found.add(join(vaultRoot, '.git'))
    const seen = new Set<string>()
    const walk = (start: string, stop: boolean) => {
        for (let d = start; !seen.has(d); d = dirname(d)) {
            seen.add(d)
            look(d)
            if (d === dirname(d) || (stop && roots.has(d))) break
        }
    }
    for (const start of roots) walk(start, false)
    for (const e of entries)
        if (e.kind !== 'chat') for (const dir of [...absForms(e).map(dirname), ...(e.repos ?? [])]) walk(dir, true)
    return Array.from(new Set(Array.from(found).flatMap(p => (isLink(p) ? linkSpellings(p) : bothSpellings(p)))))
}

/**
 * The sandbox deny-read list: every restricted file, PLUS the git history that holds their earlier text
 * and the folder of daemon run records (also when the first record is yet to be written).
 *
 * `.git` is load-bearing and easy to miss. `core/src/backup.ts` git-snapshots the vault, so a note
 * hidden today was very likely committed in plaintext yesterday — and `git show HEAD:Private/secret.md`
 * or `git log -p` reads it straight back out with no reference to the working-tree path the deny list
 * covers. Red-teaming confirmed the read succeeds without this, and that adding
 * `(deny file-read* (subpath "<vault>/.git"))` blocks `git show`/`git log -p` while an ordinary
 * `cat public.md` keeps working. The history is not always in the vault's own `.git`:
 * {@link gitHistoryPaths} lists the others.
 *
 * Deliberately NOT solved by rewriting history: the owner's backups are theirs, and scrubbing them
 * would destroy the very thing they exist for. We restrict the AGENT's view instead.
 *
 * Only applied when something is actually restricted, so an unrestricted vault's agent keeps full
 * git access (the daemon's own crons legitimately run `bismuth checkpoint diff`).
 */
export function sandboxDenyRead(
    entries: DenyEntry[],
    vaultRoot: string,
): string[] {
    const unseen = unseenForms(entries)
    if (entries.length === 0 && unseen.length === 0) return []
    const others = othersByList.get(entries)
    // Both guard earlier copies of NOTES; a vault that hides only chats leaves them readable.
    const notes = unseen.length > 0 || entries.some(isNoteEntry)
    return [
        ...absDenyPaths(entries),
        ...(notes
            ? [
                  ...gitHistoryPaths(vaultRoot, entries),
                  ...runFolders(vaultRoot),
                  ...(worktreesByList.get(entries) ?? []),
                  ...unseen.flatMap(f => [f, join(f, '.git')]),
              ]
            : []),
        ...(others ? hiddenByOthers(others) : []),
    ]
}

/** What the other vaults hide as few paths, folders in place of many files, for a sandbox that goes by a list with little room. */
export const foldedOfOthers = (entries: DenyEntry[]): string[] => (othersByList.has(entries) ? hiddenByOthers(othersByList.get(entries)!) : [])

const hiddenByOthers = ({ own, lists }: Others): string[] => [...lists.flatMap(l => sandboxDenyRead(l.folded, l.root)), ...oldCopiesOf(lists.map(l => l.root))].filter(p => !isWithin(own, p))

/** What Bismuth keeps for the vault at `root` outside it, with text or names out of its notes or the key of its core. */
const storesOf = (root: string): string[] =>
    [root, realOr(root)].flatMap(v => [
        runRecordPath(v),
        shellRecordPath(v),
        bismuthHome('cache', 'summaries', `${vaultCacheKey(v)}.jsonl`),
        bismuthHome('cache', 'cluster-names', `${vaultCacheKey(v)}.json`),
        bismuthHome('cache', 'ink-text', `${vaultCacheKey(v)}.jsonl`),
        bismuthHome('cache', 'ink-text', `${vaultCacheKey(v)}-pictures`),
        bismuthHome('user-writes', vaultCacheKey(v)),
        ...['pdf-text', 'vault-vectors', 'chat-vectors'].map(dir => bismuthHome('cache', dir, vaultCacheKey(v))),
        bismuthHome('cache', 'recall', vaultCacheKey(join(v, '.daemon', 'memory'))),
        bismuthHome('moves', movesFileOf(v)),
        trashLedgerFile(v),
    ])

/**
 * Every place outside the vault that the shell of a session in one that hides nothing is kept from, for a list of
 * {@link withOtherVaults}: the notes and chats that the other vaults hide, the keys of the app, and what Bismuth keeps of
 * their text ({@link storesOf}). Each is named by itself, however many there are, since a folder closed around them would
 * take the notes beside them away. What holds much more than those stays open for the same reason: the git history, the
 * error log and the doctor's backups, whose copies of hidden notes are kept in places of their own ({@link oldCopiesOf}),
 * and the worktrees.
 */
export function shutPlacesOfOthers(entries: DenyEntry[]): string[] {
    const others = othersByList.get(entries)
    if (!others) return []
    const { own, lists } = others
    const hidden = lists.flatMap(({ root, alone, entries: list }) => {
        const hasNotes = unseenForms(list).length > 0 || list.some(isNoteEntry)
        return [...alone, ...unseenForms(list), ...(hasNotes ? runFolders(root) : [])]
    })
    others.shut = new Set([...hidden.filter(p => !isWithin(own, p)), ...storesOfOthers(entries)])
    // those of this vault too, where a note was hidden and is gone
    for (const p of oldCopiesOf(lists.map(l => l.root))) others.shut.add(p)
    // with a key out of these a script could have the app start a shell that nothing holds. It has one of its own (shellKey.ts).
    // The layouts of every vault's graph are one folder that only the app reads, and they name each note
    const machineWide = [...ownerTokenDenyPaths(), ...[layoutCacheDir(), oldCopiesFolder(), hiddenErrorsPath(), bismuthHome('doctor-backups', '.git', OLD_STORE)].flatMap(bothSpellings)]
    if (others.shut.size > 0 || others.hiding.length > 0) for (const p of machineWide) others.shut.add(p)
    return Array.from(others.shut)
}

/** Where the git history of each vault in `roots`, and of each that hid something and hides nothing now, keeps the old copies
 *  of hidden notes (oldCopies/gitObjects.ts), whether or not there are any yet. */
function oldCopiesOf(roots: string[]): string[] {
    const before = allStates().filter(hasClosed).map(s => s.vault)
    const all = Array.from(new Set([...roots, ...before].map(realOr)))
    return all.flatMap(r => Array.from(new Set([join(r, '.git'), ...gitFolders(r, [])]))).flatMap(git => [OLD_STORE, NOW_STORE].map(s => join(git, s))).flatMap(bothSpellings)
}

/** Where the places of the graph's notes are kept, for all vaults (layout-cache.ts). */
const layoutCacheDir = () => process.env.BISMUTH_LAYOUT_CACHE_DIR || bismuthHome('layout-cache')

/** What Bismuth keeps of the text of the other vaults that hide something ({@link storesOf}), for a list of {@link withOtherVaults}. */
export const storesOfOthers = (entries: DenyEntry[]): string[] => (othersByList.get(entries)?.lists ?? []).flatMap(l => storesOf(l.root)).flatMap(bothSpellings)

/**
 * What an agent's own shell may not write either: the hidden files, the git history and the run records, and
 * the {@link AGENT_PROTECTED_PATHS}, which decide what is hidden or run outside the sandbox. A sandbox that
 * refuses a read does not refuse a write, and a script could overwrite what it cannot see.
 * Where {@link sandboxAllowWrite} opens the real place of a file reached through a link, macOS would
 * otherwise let a script overwrite the file, or rename it and read it under the new name.
 *
 * On Linux the sandbox stands a file in for a missing path, so there only what exists is named. On macOS
 * {@link pinnedFolders} are named too; on Linux a denied file stays closed when a folder above it is renamed.
 */
export function sandboxDenyWrite(
    entries: DenyEntry[],
    vaultRoot: string,
    platform: NodeJS.Platform = process.platform,
    /** More paths that a script may read and not write. */
    readOnly: string[] = [],
): string[] {
    if (!hidesAnything(entries)) return []
    const notes = unseenForms(entries).length > 0 || entries.some(isNoteEntry)
    const hidden = notes ? [...absDenyPaths(entries), ...gitHistoryPaths(vaultRoot, entries), ...runFolders(vaultRoot), ...(worktreesByList.get(entries) ?? [])] : []
    const rules = [...AGENT_PROTECTED_PATHS.flatMap(p => bothSpellings(join(vaultRoot, p))), ...readOnly, ...settingsOfOthers(entries)]
    if (platform !== 'darwin')
        return sandboxForms(withStandIns([...mountPlaces([...hidden, ...(nestedByList.get(entries) ?? [])], platform), ...rulePlaces(rules, platform)].filter(p => existsSync(p))))
    const { paths, named } = foldedFor(hidden, entries, platform)
    const all = Array.from(new Set([...paths, ...rules]))
    // a hidden folder that holds nothing yet is held itself, for what arrives in it while the session runs
    const held = cutDeep(toFirstLink([
        ...all,
        ...machineDenyPaths(),
        ...[...cutDeep(unseenForms(entries), entries), ...named.map(t => t.folder)].map(folder => join(folder, 'any')),
        // open to writes, and so open to being swapped for a link to a folder that is not
        ...[...sandboxAllowWrite(), join(vaultRoot, '.daemon/memory')].flatMap(bothSpellings).map(folder => join(folder, '.bismuth-held')),
    ], vaultRoot), entries)
    return Array.from(new Set([...sandboxRules(all, entries, platform), ...namedForms(named, platform), ...nestedPatterns(vaultRoot), ...heldFolders(held), ...pinnedFolders(held)]))
}

/** The folder that holds the settings, hooks and skills of Claude Code. */
const CLAUDE_FOLDER = '.claude'
/** {@link CLAUDE_FOLDER} in a pattern, in any case, since a disk on macOS takes each for the same folder. */
const ANY_CLAUDE_FOLDER = CLAUDE_FOLDER.replace(/[a-z]/g, c => `[${c}${c.toUpperCase()}]`)

/** What Claude Code's Linux sandbox keeps from being made in the {@link CLAUDE_FOLDER} of a session's folder
 *  after it has closed the paths it was given. */
const STAND_INS = ['commands', 'agents']

/**
 * `paths` with the {@link STAND_INS} of each {@link CLAUDE_FOLDER} before it. To keep a missing file from being
 * made, the sandbox puts an empty one in its place, which it cannot do once the folder is read-only: some
 * versions then start no command at all.
 */
const withStandIns = (paths: string[]): string[] =>
    paths.flatMap(p => (basename(p) === CLAUDE_FOLDER ? [...STAND_INS.map(name => join(p, name)), p] : [p]))

/**
 * The patterns that keep a script on macOS from making, changing or moving a {@link CLAUDE_FOLDER} below the
 * top of the vault. Claude Code runs what a skill in such a folder names outside the sandbox. The temp folders
 * and {@link sandboxAllowWrite} are named as well, so that none is made there and moved in with a folder around
 * it. One that holds the vault itself is not.
 */
function nestedPatterns(vaultRoot: string): string[] {
    const roots = bothSpellings(vaultRoot)
    const holdsVault = (top: string) => roots.some(r => isWithin(normalizeForCompare(r), normalizeForCompare(top)))
    const others = [tmpdir(), '/tmp', ...sandboxAllowWrite()].map(bothSpellings).filter(top => !top.some(holdsVault)).flat()
    return [...roots.map(r => `${bracketsOpen(r)}/*`), ...others.map(bracketsOpen)].flatMap(top => [`${top}/**/${ANY_CLAUDE_FOLDER}`, `${top}/**/${ANY_CLAUDE_FOLDER}/**/*`])
}

/**
 * `paths` with the links on the way to each followed, on Linux. A path is a mount there, which holds a file under
 * every name that leads to it, and some versions of Claude Code start no command when a path goes through a
 * link. One that is a link itself is left out: what it leads to is in the list when it is hidden.
 */
const mountPlaces = (paths: string[], platform: NodeJS.Platform): string[] =>
    platform === 'linux' ? Array.from(new Set(paths.filter(p => !isLink(p)).map(p => linkSpellings(p).at(-1)!))) : paths

/**
 * {@link mountPlaces} for paths that hold what runs with no limits. One that is a link itself is kept: some
 * versions of Claude Code then start no command, and a script would else put a file of its own in its place.
 */
const rulePlaces = (paths: string[], platform: NodeJS.Platform): string[] =>
    platform === 'linux' ? Array.from(new Set(paths.map(p => linkSpellings(p).at(-1)!))) : paths

/** What Claude Code's sandbox takes for a pattern in a path. */
export const SANDBOX_PATTERN = /[[\]*?]/

export const bracketsOpen = (path: string): string => path.replace(/[[\]]/g, '?')

/** `paths` as Claude Code's sandbox needs them on Linux. It reads a path with a pattern character as a
 *  pattern, where `[1]` is the one character `1`, so such a path is listed with its brackets left to `?` as
 *  well. */
export const sandboxForms = (paths: string[]): string[] => Array.from(new Set(paths.flatMap(p => [p, bracketsOpen(p)])))

/**
 * `path` as a pattern from its first letter on. Claude Code's macOS sandbox adds rules for every folder above a
 * path it is given, down to the first pattern character, and some versions repeat them for each path until
 * the shell's command line is too long to start. A pattern that starts at once costs one rule;
 * {@link heldFolders} names the folders above it once.
 */
export const early = (path: string): string => bracketsOpen(path).replace(/[a-z0-9]/i, '?')

/** What `named` closes, for the sandbox. Linux's looks a pattern up on the disk, so there it starts at the
 *  folder, and a folder it finds is closed with all that is in it. */
const namedForms = (named: NamesIn[], platform: NodeJS.Platform): string[] =>
    platform === 'darwin'
        ? named.flatMap(t => [`${early(t.folder)}/${t.names}`, `${early(t.folder)}/${t.names}/**/*`])
        : named.map(t => `${bracketsOpen(t.folder)}/${t.names}`)

/** `paths` for the sandbox. On macOS each is an {@link early} pattern, and one that may be a folder is listed
 *  with all that is in it as well: in some versions a pattern matches a folder and nothing below it. */
function sandboxRules(paths: string[], entries: DenyEntry[], platform: NodeJS.Platform): string[] {
    if (platform !== 'darwin') return sandboxForms(paths)
    // a hidden chat may have a folder beside its log, and a `.git` alone stands for a hidden folder
    const isFile = (e: DenyEntry) => (e.kind === 'chat' ? e.abs.endsWith('.jsonl') : e.kind === undefined && basename(e.abs) !== '.git')
    const files = new Set(entries.filter(isFile).flatMap(absForms))
    return Array.from(new Set(paths.flatMap(p => (files.has(p) ? [early(p)] : [early(p), `${early(p)}/**/*`]))))
}

/** What closes the folders `paths` to a Claude session as well: rules for its file tools and paths for its sandbox. On macOS
 *  they are {@link early} patterns, which take little of the room that a shell command has for them. */
export const closedFolders = (paths: string[], platform: NodeJS.Platform): { deny: string[]; denyRead: string[] } => ({
    deny: paths.flatMap(rulePaths).map(p => `Read(/${ruleText(platform === 'darwin' ? early(p) : p)}/**)`),
    denyRead: sandboxRules(paths, [], platform),
})

/** `paths`, each one that goes through a link in the vault as something in that link. macOS matches the real place of
 *  a file, which is in the list by itself, so what is below the link holds nothing more. The link stays: without it
 *  no rule would lead to the notes any more. */
function toFirstLink(paths: string[], vaultRoot: string): string[] {
    const roots = bothSpellings(vaultRoot)
    const links = new Map<string, string | undefined>(roots.map(r => [r, undefined]))
    /** The first link on the way to `dir` below the vault, `dir` included. */
    const firstLink = (dir: string): string | undefined => {
        if (!links.has(dir)) links.set(dir, dir === dirname(dir) ? undefined : (firstLink(dirname(dir)) ?? (isLink(dir) ? dir : undefined)))
        return links.get(dir)
    }
    const inVault = (p: string) => roots.some(r => p !== r && isWithin(p, r))
    return paths.map(p => {
        const link = inVault(p) ? firstLink(dirname(p)) : undefined
        return link === undefined ? p : join(link, 'any')
    })
}

/** One of `paths` for each folder that holds some, without the folders above another one: naming it holds
 *  every folder on the way to it. */
function heldFolders(paths: string[]): string[] {
    const first = new Map<string, string>()
    for (const p of paths) if (!first.has(dirname(p))) first.set(dirname(p), p)
    const above = new Set<string>()
    for (const folder of first.keys())
        for (let d = folder; d !== dirname(d) && !above.has(dirname(d)); d = dirname(d)) above.add(dirname(d))
    return Array.from(first).filter(([folder]) => !above.has(folder)).map(([, p]) => p)
}

/**
 * A pattern for each folder that holds one of `paths` and has a pattern character in its own path. Claude
 * Code keeps a script from renaming the folders above a denied path, in some versions only as far down as the
 * first such character; renaming one below that would leave the denied file readable under a new path.
 *
 * The pattern matches the folder and nothing in it, so a script still writes the visible notes there. That
 * takes one ordinary character `c` of the path written `[]c]`, the set of `]` and `c`: the versions that need
 * the pattern read it so, and those that would close all that is in the folder, and hold the folder by
 * themselves, take `[]` for text and match nothing.
 */
function pinnedFolders(paths: string[]): string[] {
    const found = new Set<string>()
    for (const p of paths) for (let d = dirname(p); SANDBOX_PATTERN.test(d) && !found.has(d); d = dirname(d)) found.add(d)
    // the first ordinary character is in the name of a folder of the disk's root (`/Users`, `/Volumes`)
    return Array.from(found, d => bracketsOpen(d).replace(/[a-z0-9]/i, '[]$&]'))
}

/**
 * Where a sandboxed Claude session may write beside its defaults (the vault and temp): ~/Downloads, where the
 * app's own export lands and where a session with no sandbox can write. Never wider: a write to ~/Library or a
 * shell rc file would run code outside the sandbox.
 */
export function sandboxAllowWrite(): string[] {
    return [join(homedir(), 'Downloads')]
}

/**
 * {@link sandboxAllowWrite} for a session in `vaultRoot`. On Linux it names folders that are open already too:
 * each path of the list is a mount of its own there, and a mount cannot be renamed. Without them a script moves
 * `.daemon` or `.goose` away with what is read-only in it and writes a new one in its place, or moves a folder that holds
 * a hidden note, and its next command, whose sandbox closes the old path alone, reads the note at the new one.
 */
export function sessionAllowWrite(
    entries: DenyEntry[],
    vaultRoot: string,
    platform: NodeJS.Platform = process.platform,
    /** `held`: this `claude` holds the folders above a closed path by itself. `closed`: folders that the
     *  person's own settings close, which a path in this list would open again. */
    { held = false, closed = () => false }: { held?: boolean; closed?: (folder: string) => boolean } = {},
): string[] {
    if (platform !== 'linux') return sandboxAllowWrite()
    const vault = bothSpellings(vaultRoot).at(-1)!
    const daemon = join(vault, '.daemon')
    const goose = join(vault, '.goose')
    const pinned = [daemon, ...(existsSync(goose) && !closed(goose) ? [goose] : [])]
    return [...sandboxAllowWrite(), ...pinned, ...(held ? [] : foldersAbove(entries, vaultRoot).filter(d => !pinned.includes(d) && !closed(d)))]
}

/**
 * The folders between a place a script may write and what is closed in it, each after the ones that hold it: a
 * mount laid later over a folder would cover the ones below. A folder in a closed one is left out, since the
 * sandbox would open it again, and so is a link, as the folder it leads to is named itself.
 */
function foldersAbove(entries: DenyEntry[], vaultRoot: string): string[] {
    const closed = sandboxDenyRead(entries, vaultRoot)
    const shut = new Set(closed)
    // the last is the temp folder Claude Code gives its shell
    const tops = [vaultRoot, ...sandboxAllowWrite(), join(tmpdir(), `claude-${process.getuid?.()}`)].map(realOr)
    const found = new Set<string>()
    for (const top of tops)
        for (const path of closed) {
            if (!isWithin(path, top)) continue
            for (let d = dirname(path); d !== top && isWithin(d, top) && !found.has(d); d = dirname(d)) found.add(d)
        }
    const inShut = (dir: string): boolean => shut.has(dir) || (dir !== dirname(dir) && inShut(dirname(dir)))
    // the missing ones first: a script can leave thousands, each inside the last
    return Array.from(found).filter(d => existsSync(d) && realOr(d) === d && !inShut(d)).sort((a, b) => a.length - b.length)
}

/**
 * THE deny-read list every agent spawn uses: {@link sandboxDenyRead} plus {@link machineDenyPaths}.
 * First among those is the folder of the owner-token run records (`ownerToken.ts`'s
 * {@link ownerTokenDenyPath}), this vault's and every other open one's.
 *
 * The token is the one file whose contents defeat every other layer at once. It grants an HTTP
 * caller the `"owner"` channel — no visibility filter at all — and it lives OUTSIDE the vault
 * (`~/.bismuth/run/<vault>.json`), so nothing derived from the vault walk can reach it. Its mode is
 * 0600, which stops another user and not the agent: a chat/daemon session runs as the same uid that
 * wrote it. An agent that reads that file and replays it in `X-Bismuth-Token` gets back exactly the
 * notes the rest of this module exists to withhold.
 *
 * Single composition point on purpose. Every spawn that carries a read-deny list — chat.ts's
 * `buildChatSandboxOption`, the daemon's `buildQueryOptions`, the Seatbelt wrapper for non-Claude
 * backends — resolves it here, so the token cannot be covered on one path and missed on another.
 *
 * Gated on `hidesAnything(entries)`, like everything else here. That gate is not a weakening: an
 * unrestricted vault is spawned with NO sandbox at all (both `buildChatSandboxOption` and
 * `buildQueryOptions` omit the option entirely), so there is no profile a token deny could ride in
 * on, and nothing for it to protect: the vault hides nothing.
 */
export function buildSandboxDenyPaths(
    entries: DenyEntry[],
    vaultRoot: string,
): string[] {
    const base = sandboxDenyRead(entries, vaultRoot)
    if (base.length === 0) return []
    return [...base, ...machineDenyPaths()]
}

/** The history in the git folder that a vault in {@link WORKTREES} shares with its repository. Claude Code opens
 *  that folder again for a session there, so what holds the text of notes is closed by itself too. */
function sharedHistory(entries: DenyEntry[], vaultRoot: string): string[] {
    if (!hidesAnything(entries) || !bothSpellings(vaultRoot).some(r => r.includes(`/${WORKTREES}/`))) return []
    // each worktree has a folder of its own in there, with what a commit or a rebase under way holds
    return gitHistoryPaths(vaultRoot, entries)
        .flatMap(g => [g, ...childDirs(join(g, 'worktrees'))])
        .flatMap(g => GIT_TEXT_PARTS.map(p => join(g, p)))
        .filter(p => existsSync(p))
}

/** {@link buildSandboxDenyPaths} for Claude Code's own sandbox, which reads a path as a pattern. */
export function claudeSandboxDenyRead(
    entries: DenyEntry[],
    vaultRoot: string,
    platform: NodeJS.Platform = process.platform,
): string[] {
    const { paths, named } = foldedFor(buildSandboxDenyPaths(entries, vaultRoot), entries, platform)
    return Array.from(new Set([...sandboxRules([...paths, ...sharedHistory(entries, vaultRoot)], entries, platform), ...namedForms(named, platform)]))
}

/**
 * What under the machine directory holds a token, or text copied out of a vault that may have been
 * hidden since. It lies outside every vault, so the walk finds none of it. In order: the run records,
 * the note summaries, the PDF page texts, the text of ink, the meaning-search vectors of notes, chats and memory (keyed
 * by path or name), the ai cluster names (written from note titles), the graph layouts (their node ids
 * name tags), the calendar sync state (event titles and descriptions), the cron and process
 * definitions that a running cron found and those the person saved, the doctor's backups of the
 * files it rewrites, the error log (an error can quote the line it failed on), what is known of the old copies of hidden notes, where each entry of a trash came
 * from (folders the person hid), which mods the person agreed to run, what the last moves changed in the
 * notes that link to them (names out of hidden notes), the names of what the person saved during a run, which vault each
 * copy of one is of (hiddenFreeCopy.ts), the rules of sessions, which name hidden notes (claudeArgs.ts), and the places outside a vault the person let agents write to. The app reads them; no
 * command in the sandboxed shell needs one.
 */
export function machineDenyPaths(): string[] {
    return [
        ...ownerTokenDenyPaths(),
        ...[
            shellRegistryDir(),
            bismuthHome('cache', 'summaries'),
            bismuthHome('cache', 'pdf-text'),
            bismuthHome('cache', 'ink-text'),
            ...['vault-vectors', 'chat-vectors', 'recall', 'cluster-names'].map(dir => bismuthHome('cache', dir)),
            layoutCacheDir(),
            process.env.BISMUTH_GCAL_DIR || bismuthHome('gcal'),
            ...['held-definitions', 'held-processes', 'definition-notes', 'started-processes'].map(dir => join(process.env.BISMUTH_DAEMON_DIR || bismuthHome('daemon'), dir)),
            bismuthHome('doctor-backups'),
            bismuthHome('logs', 'app-errors.jsonl'),
            hiddenErrorsPath(),
            oldCopiesFolder(),
            bismuthHome('moves'),
            bismuthHome('user-writes'),
            trashLedgerDir(),
            modConsentDir(),
            copyRecordsDir(),
            asideFolder(),
            readyAgentSettingsDir(),
            outsideWritesFile(),
            `${outsideWritesFile()}.broken`,
        ].flatMap(p => bothSpellings(p)),
    ]
}

/** Whether `path` is there and this process is not let at it, as in an agent's sandbox. A store read
 *  that way looks empty, which a command must not report as fact. */
export function closedToThisShell(path: string): boolean {
    try {
        statSync(path)
        return false
    } catch (e) {
        const code = (e as NodeJS.ErrnoException).code
        return code === 'EPERM' || code === 'EACCES'
    }
}

/** Whether this process runs inside the sandbox an agent is started in. Claude Code marks its own; in
 *  Bismuth's ({@link buildSandboxDenyPaths}) the folder of the run records is shut. A shell marked `OTHERS_SHUT`
 *  (shellKey.ts) is no such sandbox: some of these are shut there, and it may start another agent and ask the person. */
export function inAgentSandbox(env: AgentEnv = process.env): boolean {
    return !!env.SANDBOX_RUNTIME || (!env[OTHERS_SHUT] && machineDenyPaths().some(closedToThisShell))
}

/** Whether something hidden is shut to this process by the system, so that looking at the disk does not tell what it is. */
export const inShutShell = (env: AgentEnv = process.env): boolean => !!env[OTHERS_SHUT] || inAgentSandbox(env)

/** Vault paths an AI session may never name, even in a vault that restricts nothing: the rule files
 *  and the daemon's process definitions (`command:` is spawned unsandboxed by the daemon). The CLI
 *  gate (visibilityCliGate.ts) refuses these in any argv; the OS confinement below extends them. */
export const AGENT_PROTECTED_PATHS: readonly string[] = [
    '.settings',
    'settings.yaml',
    '.daemon/processes',
]

/** Vault paths a confined agent may read and never write, move or link. Each is a file or folder
 *  that something outside the agent's sandbox later reads as rules or runs as code (the app, the
 *  daemon, a later unconfined agent process), so writing one would lift the confinement of the next
 *  turn. The first group is shared with the CLI gate. */
export const VAULT_WRITE_PROTECTED_PATHS: readonly string[] = [
    ...AGENT_PROTECTED_PATHS,
    '.mods',
    '.opencode',
    'opencode.json',
    'opencode.jsonc',
    '.codex',
    '.claude',
    '.mcp.json',
    // Project config of the other agents: each names MCP servers, hooks, plugins or scheduled runs that
    // the user's own unconfined copy of that agent starts. Whole folders, because a missing one could
    // otherwise be moved into place ready-made. `.goose` keeps its memory folder writable.
    '.gemini',
    '.cline',
    '.clinerules',
    '.hermes',
    '.agents',
    '.goose/recipes',
    '.goose/plugins',
    '.daemon/tmp/sandbox',
    // Programs git runs for whoever uses it here next, the vault's own backups included, and the file that
    // points it at another folder's.
    '.git/hooks',
    '.git/config',
    '.git/commondir',
]

/** The environment an agent runs with, as far as it moves another program's files. */
export type AgentEnv = Record<string, string | undefined>

/** `path` and, when a folder on the way is a symlink, where it really is. Seatbelt matches the resolved
 *  path only, and the file itself need not exist yet. */
export function bothSpellings(path: string): string[] {
    const { real, rest } = resolvedPart(path)
    const full = real === undefined ? path : join(real, ...rest)
    return full === path ? [path] : [path, full]
}

/** The real place of the longest part of `path` that resolves, and the names after it. A part of a path resolves
 *  only when all before it does, so halving finds it: a script can leave a link with thousands of names in it. */
function resolvedPart(path: string): { real?: string; rest: string[] } {
    const parts: string[] = []
    for (let at = path; at !== dirname(at); at = dirname(at)) parts.push(at)
    let real: string | undefined
    // parts[from] and what is above it resolves, parts[to] and what is below it does not
    let to = -1
    for (let from = parts.length, at = 0; from - to > 1; at = (from + to) >> 1) {
        try {
            real = realpathSync(parts[at]!)
            from = at
        } catch {
            to = at
        }
    }
    return { real: real === undefined ? undefined : ownPlace(parts[to + 1]!, real), rest: parts.slice(0, to + 1).reverse().map(p => basename(p)) }
}

/** `path` with its symlinks followed, or as given when it does not exist. */
export function realOr(path: string): string {
    try {
        return ownPlace(path, realpathSync(path))
    } catch {
        return path
    }
}

function isLink(path: string): boolean {
    try {
        return lstatSync(path).isSymbolicLink()
    } catch {
        return false
    }
}

/** {@link bothSpellings} of a link itself, not of what it leads to. */
const linkSpellings = (path: string): string[] => bothSpellings(dirname(path)).map(d => join(d, basename(path)))

/** As many links, and as long a path, as a system follows or takes at the most. */
const MAX_LINKS = 64
const MAX_PATH = 4096

/** {@link bothSpellings} of `path` and of each place the links on it lead to, the last of which may be missing. Of
 *  a long chain only the last is named, for what arrives is there: a script can leave more links than the command
 *  line of a session holds. */
function linkPlaces(path: string): string[] {
    const followed = new Set<string>()
    const steps = [path]
    for (let at = path; followed.size < MAX_LINKS && at.length <= MAX_PATH; steps.push(at)) {
        const { real = sep, rest } = resolvedPart(at)
        if (rest.length === 0) break
        // the first name that does not resolve is missing, or a link that leads to a place that is not there
        const link = join(real, rest[0]!)
        // one met again leads into itself
        if (!isLink(link) || followed.has(link)) break
        followed.add(link)
        at = join(stepTo(real, readlinkSync(link)), ...rest.slice(1))
    }
    const named = steps.join('').length > MAX_PATH / 2 ? [path, steps.at(-1)!] : steps
    // past this size the system opens nothing
    return Array.from(new Set(named.flatMap(bothSpellings))).filter(p => p === path || p.length <= MAX_PATH)
}

/** The real place that `path` leads to, there or not. A link to a missing place is followed too. */
export const leadsTo = (path: string): string => linkPlaces(path).at(-1)!

/** Both spellings of each path, once. */
const spelled = (paths: string[]): string[] => Array.from(new Set(paths.flatMap(bothSpellings)))

/** `env[key]` when it is an absolute path. A relative one means something else in every folder. */
export function envPath(env: AgentEnv, key: string): string | undefined {
    const v = env[key]?.trim()
    if (!v || !isAbsolute(v)) return undefined
    return process.platform === 'win32' ? resolve(v) : v.replace(/(.)\/+$/, '$1')
}

function childDirs(dir: string, keep: (name: string) => boolean = () => true): string[] {
    try {
        return readdirSync(dir).filter(keep).sort().map(n => join(dir, n))
    } catch {
        return []
    }
}

/** Where cline keeps its data and its database, by its own rules. */
export function clineDirs(home: string, env: AgentEnv): { root: string; data: string; db: string } {
    const root = envPath(env, 'CLINE_DIR') ?? join(home, '.cline')
    const data = envPath(env, 'CLINE_DATA_DIR') ?? join(root, 'data')
    return { root, data, db: envPath(env, 'CLINE_DB_DATA_DIR') ?? join(data, 'db') }
}

/** Every hermes home: the default, the one in the env, and each profile below them. */
export function hermesHomes(home: string, env: AgentEnv): string[] {
    const roots = [join(home, '.hermes'), envPath(env, 'HERMES_HOME')].filter(p => p !== undefined)
    return Array.from(new Set(roots.flatMap(r => [r, ...childDirs(join(r, 'profiles'))])))
}

/** Every OpenClaw state folder: the default, each named profile, its older name and the env's. */
export function openclawDirs(home: string, env: AgentEnv): string[] {
    return Array.from(
        new Set([
            join(home, '.openclaw'),
            join(home, '.clawdbot'),
            ...childDirs(home, n => n.startsWith('.openclaw')),
            ...[envPath(env, 'OPENCLAW_STATE_DIR')].filter(p => p !== undefined),
        ]),
    )
}

/** Files inside the state folders a confined agent may write (agentReach.ts) that the person's own copy of
 *  the agent runs. */
export function homeWriteProtectedPaths(home: string, env: AgentEnv = {}): string[] {
    const gemini = `${envPath(env, 'GEMINI_CLI_HOME') ?? home}/.gemini`
    return spelled([
        `${gemini}/tmp/bin`,
        // Cline's own folder under Documents, which may itself be the vault.
        ...['Hooks', 'Plugins'].map(f => `${home}/Documents/Cline/${f}`),
    ])
}

/** Files holding the address and password of another agent's server, which runs commands outside the
 *  agent's sandbox for whoever presents them. A confined agent may neither read nor write them. A vault
 *  kept inside such a folder (OpenClaw's workspace) stays readable: there only the config file is held. */
export function helperSecretPaths(home: string, env: AgentEnv = {}, vaultRoot?: string): string[] {
    const config = envPath(env, 'XDG_CONFIG_HOME') ?? `${home}/.config`
    const state = envPath(env, 'XDG_STATE_HOME') ?? `${home}/.local/state`
    const hubRecord = envPath(env, 'CLINE_HUB_DISCOVERY_PATH')
    const openclawConfig = envPath(env, 'OPENCLAW_CONFIG_PATH')
    const vaults = vaultRoot ? bothSpellings(vaultRoot) : []
    return spelled([
        `${clineDirs(home, env).data}/locks/hub`,
        ...(hubRecord ? [hubRecord] : []),
        `${config}/opencode/service.json`,
        `${state}/opencode/service.json`,
        ...openclawDirs(home, env).flatMap(d => [d, `${d}/openclaw.json`]),
        ...(openclawConfig ? [openclawConfig] : []),
    ]).filter(p => !vaults.some(v => v === p || v.startsWith(`${p}/`)))
}

/** {@link VAULT_WRITE_PROTECTED_PATHS} as absolute paths, in the given spelling of the vault root and
 *  in its canonical one. */
export function vaultWriteProtectedPaths(vaultRoot: string): string[] {
    let real = vaultRoot
    try {
        real = realpathSync(vaultRoot)
    } catch {}
    const roots = Array.from(new Set([vaultRoot, real]))
    return spelled(
        roots.flatMap(r =>
            VAULT_WRITE_PROTECTED_PATHS.map(p => {
                // A folder that is missing could be moved into place ready-made, so it is held whole.
                // `.daemon` is made by the confinement check itself (confinement.ts).
                const top = p.split('/')[0]!
                return join(r, top === '.daemon' || existsSync(join(r, top)) ? p : top)
            }),
        ),
    )
}

/**
 * Pure: `sandbox.failIfUnavailable` for a spawn — whether a sandbox that can't start should hard-
 * fail the session rather than silently degrade to running unsandboxed. Measured (2026-07-30, see
 * docs/vault/visibility.md + docs/vault/visibility-acceptance.md's second run): both `chat.ts` and
 * `daemon/session.ts` used to pass a FIXED `false` here, so a session whose OS sandbox couldn't
 * start ran anyway — leaving only `managedSettings.permissions.deny`, which restricts the Read/
 * Edit/Grep/Glob tool CALLING CONVENTION and does nothing at all to a raw Bash subprocess
 * (`bismuth read`, `cat`, `python3 -c`). A live probe confirmed the OS sandbox is what actually
 * stops those — `managedSettings` never touches Bash's argv.
 *
 * Conditional, never a fixed `true`: an UNRESTRICTED vault (nothing in `entries`) must keep
 * working exactly as today on a machine where the sandbox can't start at all — failing every chat
 * there would be a regression worse than the leak this closes. A restricted vault, on the other
 * hand, would rather refuse to open the session than open it silently unprotected.
 */
export function sandboxFailIfUnavailable(entries: DenyEntry[]): boolean {
    return hidesAnything(entries)
}

/** Both path forms of every entry, for an O(1) same-process membership check (e.g. a
 *  canUseTool's `toolInput.file_path`, which may itself be relative OR absolute).
 *
 *  Prefer {@link isDeniedPath} for checking a path a MODEL supplied — a raw `Set.has()` is an exact
 *  byte comparison, and a tool call's path is not guaranteed to be byte-identical to ours. */
export function denyPathSet(entries: DenyEntry[]): Set<string> {
    const s = new Set<string>()
    for (const e of entries) {
        s.add(e.rel)
        for (const abs of absForms(e)) s.add(abs)
    }
    return s
}

/**
 * Reduce a path to a comparison key: resolve `.` and `..` segments, collapse repeated and trailing
 * slashes, normalize to Unicode NFC, and case-fold.
 *
 * Two paths that open the same file must produce the same key, and a filesystem offers several ways
 * to spell one file. Three are handled here, all three verified against a real vault to open the
 * hidden note under both spellings while the deny check answered differently:
 *
 *  - SEGMENTS. `Private/./secret.md` and `Private/../Private/secret.md` name the same file as
 *    `Private/secret.md`. `resolveInVault` (core/src/files.ts) resolves them before its containment
 *    check, so the read succeeds; a comparison that only stripped a LEADING `./` did not, so every
 *    deny check answered false for a file it was holding open.
 *  - UNICODE FORM. macOS stores `café.md` decomposed (NFD) when created through some tools and
 *    composed (NFC) through others, and APFS opens the file under either. The two are different
 *    strings.
 *  - CASE. macOS filesystems are case-insensitive by default, so `Private/SECRET.md` opens the same
 *    file as `Private/secret.md`. They fold further than lower case (`Private/ſecret.md` opens it too),
 *    so the key is `foldCase` (diskNames.ts).
 *
 * CASE and UNICODE FORM are pure widenings, and both carry the same cost: a false POSITIVE on a
 * filesystem that would in fact distinguish the two spellings — a case-sensitive volume holding two
 * notes differing only in case, or an NFC and an NFD file of the same name side by side, one hidden
 * and one not. Those vaults are vanishingly rare against leaks that are trivial to trigger, so the
 * trade goes this way; it is a trade, and it is written down rather than left to be rediscovered.
 *
 * SEGMENT RESOLUTION IS NOT A WIDENING, and calling it one would be wrong in a way that matters.
 * It re-points the comparison at a different question: not "does this string contain a restricted
 * path?" but "does this path RESOLVE to one?" — the same question `resolveInVault` (core/src/files.ts)
 * answers before it opens anything, by the same lexical `path.resolve` rules. That makes it deny
 * more in most cases and LESS in a few, and the few are the point:
 *
 *   `Private/secret.md/../other.md` resolves to `Private/other.md`
 *   `Private/secret.md/../../other.md` resolves to `other.md` — a VISIBLE note
 *
 * Both used to be denied, purely because the restricted path survived in them as a verbatim
 * substring; neither can reach the hidden file, because `..` is resolved lexically and never
 * traverses into `secret.md` at all. Denying them was the bug. Pinned by test, in both directions,
 * against what the filesystem actually returns rather than against this paragraph.
 *
 * A leading `..` that cannot be resolved (the path reaches above its own base) is KEPT, so the key
 * stays distinct from the same path without it. isDeniedPath resolves those against the vault root
 * separately.
 *
 * What this does NOT do, and no string comparison can: it does not follow symlinks, hard links, or
 * `/private` vs `/var`-style firmlink aliases at compare time. Those are handled where they can be —
 * the walk resolves symlinked directories and emits every reachable spelling as its own entry. This
 * remains an honesty boundary, not a security boundary: it closes the spellings a model reaches for,
 * not the ones a process determined to get at the file could construct.
 */
export function normalizeForCompare(
    raw: string,
    platform: NodeJS.Platform = process.platform,
): string {
    // On Windows `\` is a separator, a drive letter roots a path and a `\\?\` prefix is the same
    // path again; case is folded below on every OS. A hidden note is denied under either slash and
    // any case, and an absolute `C:\…` spelling lands on the same key as the entry's own `abs`.
    const win = platform === 'win32'
    let p = raw
    if (win) {
        p = raw.replace(/\\/g, '/').replace(/^\/\/[?.]\//, '')
        // `\\?\UNC\srv\share\x` is `\\srv\share\x`
        if (/^unc\//i.test(p) && /^[\\/]{2}[?.][\\/]/.test(raw)) p = `//${p.slice(4)}`
    }
    let drive = ''
    if (win && /^[a-zA-Z]:/.test(p)) {
        if (p[2] === '/') drive = p.slice(0, 2)
        p = p.slice(2) // `C:Private\x` is relative to the drive's current folder
    }
    const rooted = drive !== '' || p.startsWith('/')
    const segs: string[] = []
    // `..` is resolved on the raw segments, the way `path.win32.resolve` does: `...`, ` ` and `:x`
    // are ordinary names until the end, so `Private/.../../secret.md` is `Private/secret.md`.
    for (const seg of p.split('/')) {
        if (seg === '' || seg === '.') continue
        if (seg === '..') {
            const last = segs[segs.length - 1]
            if (last !== undefined && last !== '..') segs.pop()
            else if (!rooted) segs.push('..') // no base to climb above — keep it and stay distinct
            // rooted: ".." above "/" is "/" itself, so drop it
            continue
        }
        segs.push(seg)
    }
    // `name::$DATA`, `name.` and `name ` all open `name` on Windows; a segment that is only that
    // (`...`, ` `, `:x`) names nothing and drops
    const out = win ? segs.map(winSegment).filter(s => s !== '') : segs
    return foldCase(drive + (rooted ? '/' : '') + out.join('/'))
}

/** Does `p` start at a filesystem root (`/…`, or `C:\…` / `C:/…` on Windows) rather than at the
 *  vault? */
export function isRootedForCompare(
    p: string,
    platform: NodeJS.Platform = process.platform,
): boolean {
    return p.startsWith('/') || (platform === 'win32' && /^(?:[a-zA-Z]:)?[\\/]/.test(p))
}

/** Precomputed comparison keys for one entry list, cached per array identity. Callers pass the same
 *  `DenyEntry[]` for every candidate (a session's entries, a request's memoized walk), and
 *  filterGraph checks one list against every node in the graph — normalizing the entries once per
 *  list instead of once per candidate is what keeps that from being quadratic in string work. */
interface DenyIndex {
    /** Normalized `rel` and `abs` of every entry, paired with the entry itself. */
    keys: Array<{ key: string; entry: DenyEntry }>
    /** Normalized absolute vault root, when derivable — see findDeniedEntry. */
    root: string | null
}
const denyIndexCaches = new Map<string, WeakMap<DenyEntry[], DenyIndex>>()

function denyIndex(entries: DenyEntry[], platform: NodeJS.Platform): DenyIndex {
    let denyIndexCache = denyIndexCaches.get(platform)
    if (!denyIndexCache) denyIndexCaches.set(platform, (denyIndexCache = new WeakMap()))
    const hit = denyIndexCache.get(entries)
    if (hit) return hit
    const keys: DenyIndex['keys'] = []
    let root: string | null = null
    for (const e of entries) {
        for (const form of [e.rel, ...absForms(e)]) {
            const key = normalizeForCompare(form, platform)
            if (key) keys.push({ key, entry: e })
        }
        // Recover the vault root: `abs` is always `<canonicalRoot>/<rel>` (aliases are the spellings
        // that aren't), so stripping the rel path off it leaves the root.
        if (root === null) {
            const a = normalizeForCompare(e.abs, platform)
            const r = normalizeForCompare(e.rel, platform)
            if (a && r && a.endsWith(`/${r}`))
                root = a.slice(0, a.length - r.length - 1)
        }
    }
    const index = { keys, root }
    denyIndexCache.set(entries, index)
    return index
}

/**
 * The restricted entry `candidate` names, or undefined. `candidate` is a path as some MODEL
 * reported it — relative or absolute, any case, any Unicode form, with `.`/`..` segments in it.
 *
 * Also matches a path that lies UNDER a restricted entry, so a directory-shaped deny covers the
 * files inside it rather than only an exact hit on the directory itself.
 *
 * A relative candidate is checked twice: as written (against the entries' relative forms) and
 * resolved against the vault root (against their absolute forms). The second is what catches
 * `../<vaultname>/Private/secret.md` — a relative path that climbs out of the vault and back in,
 * which `resolveInVault` resolves and opens.
 */
export function findDeniedEntry(
    entries: DenyEntry[],
    candidate: string,
    platform: NodeJS.Platform = process.platform,
): DenyEntry | undefined {
    const other = entryOfOthers(entries, candidate, platform)
    if (other) return other
    if (entries.length === 0) return undefined
    const { keys, root } = denyIndex(entries, platform)
    const forms: string[] = []
    const c = normalizeForCompare(candidate, platform)
    if (c) forms.push(c)
    if (root !== null && !isRootedForCompare(candidate, platform)) {
        const resolved = normalizeForCompare(
            `${root}/${platform === 'win32' ? c : candidate}`,
            platform,
        )
        if (resolved && resolved !== c) forms.push(resolved)
    }
    if (platform === 'win32' && root !== null && /^[\\/](?![\\/])/.test(candidate)) {
        // `\Users\m\Vault\x` is on the vault's own drive
        const drive = /^(?:[a-z]:|\/[^/]+\/[^/]+)/.exec(root)?.[0] ?? ''
        const withDrive = drive + c
        if (withDrive && !forms.includes(withDrive)) forms.push(withDrive)
    }
    if (forms.length === 0) return undefined
    for (const { key, entry } of keys) {
        for (const form of forms) {
            if (form === key || form.startsWith(`${key}/`)) return entry
            if (platform === 'win32' && couldBeShortNameOf(form, key)) return entry
        }
    }
    return undefined
}

/** An 8.3 short name: `PRIVAT~1`, `SECRET~1.MD` (compared lower-case). */
const SHORT_NAME = /^[^.]{1,6}~\d{1,6}(\.[^.]{0,3})?$/

/** Windows only. Could `form` name the hidden path `key` by an 8.3 short name? True when `form` has
 *  at least as many segments as `key`, one of them is a short name, and every segment of `key`
 *  either equals the form's or faces a short name there. The short name is never expanded here (no
 *  string can), so a visible file named like one, at the same depth, is refused too: the safe side. */
function couldBeShortNameOf(form: string, key: string): boolean {
    const f = form.split('/')
    const k = key.split('/')
    if (f.length < k.length) return false
    let short = false
    for (let i = 0; i < k.length; i++) {
        if (f[i] === k[i]) continue
        if (!SHORT_NAME.test(f[i]!)) return false
        short = true
    }
    return short
}

/** Is `candidate` one of the restricted entries? See {@link findDeniedEntry} — use this for every
 *  gate that inspects a tool call's path. */
export function isDeniedPath(
    entries: DenyEntry[],
    candidate: string,
    platform: NodeJS.Platform = process.platform,
): boolean {
    return findDeniedEntry(entries, candidate, platform) !== undefined
}
