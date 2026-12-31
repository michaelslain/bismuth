import {
    chmodSync,
    existsSync,
    lstatSync,
    mkdirSync,
    readFileSync,
    copyFileSync,
    readdirSync,
    readlinkSync,
    statSync,
    utimesSync,
} from 'node:fs'
import { basename, isAbsolute, join, dirname, parse, resolve } from 'node:path'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { realpathSync } from 'node:fs'
import { $ } from 'bun'
import { mapWithConcurrency } from './concurrency'
import { createError } from './error'
import { mayWriteAt } from './outsideWrite'
import { isUnderPath, samePathText } from './posixPath'
import { recordServerError } from './appErrors'
import { removeStaleLock } from './staleGitLock'
import { onlyOwnPrograms, type FolderPrograms } from './gitPrograms'
import { gitDirLeak } from './gitDirReach'
import { realpathLoose } from './realPath'
import { writeFileAtomicSync } from './atomicWrite'

// Env vars that redirect WHICH REPOSITORY a git call operates on, regardless of the path given.
//
// `git -C <dir>` does not protect against these: it changes where relative paths resolve, not which
// repo is targeted. This module runs `git init`, `git config`, `git add -A` and `git commit` against
// a user's VAULT, so a leaked GIT_DIR silently redirects every one of them at some other repository.
//
// That is not hypothetical — it is how this repo's own history got stamped. The gate runs inside a
// git hook, git injects these vars into hook environments, and the gate forwarded them to the test
// subprocesses that exercise this file against temp vaults. `git -C <tempdir>` resolved to the
// Bismuth checkout instead: it staged the temp vault into the real index, marked every real file
// deleted, and wrote `user.name = Bismuth` / `user.email = vault@local` into the checkout's config,
// which then authored 326 commits before anyone noticed. scripts/gate.ts's sanitizeGitEnv() fixed
// the leak AT THE GATE; this list closes it at the other end, so any future caller with a dirty
// environment cannot aim this module at a repo the user did not ask for.
//
// Deliberately narrow, and kept in sync with scripts/gate.ts's copy by intent rather than by import
// — the gate is a standalone hook script and must not depend on a workspace to run.
export const GIT_LOCATION_VARS = [
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_COMMON_DIR',
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
] as const

// Settings that win over a repo's own config. A folder someone else made can carry hooks, or name a
// program as its file system monitor, and git would run them on every automatic snapshot. No hook is
// ever found under /dev/null, on Windows either. log.showSignature starts the signing program to check
// each commit a log names. GIT_CONFIG_PARAMETERS is what `git -c` itself sets, so every git version
// reads it, it beats the config files, and it reaches the git that git starts inside a nested repo.
// core.longpaths is for Windows, where git otherwise passes over a file whose whole path is past 260
// characters: such a note was in no backup.
const NO_FOREIGN_PROGRAMS = "'core.hooksPath=/dev/null' 'core.fsmonitor=false' 'log.showSignature=false' 'core.longpaths=true'"

/** The environment every git call in this module runs under: the caller's, minus the vars above, with
 *  the hooks and file system monitor of the repo it works in switched off, and no download of an
 *  object the repo lacks. A call that writes to a repo (its index, a commit, a ref) or reads a file
 *  through its filters names it as `dir`, for the programs its config names (gitPrograms.ts);
 *  `nested` are the repos inside it whose state git asks for too. Throws when a program its config names
 *  cannot be kept from running. */
export function gitEnv(dir?: string, nested?: string[]): Record<string, string | undefined> {
    return gitSetup(dir, nested).env
}

/** {@link gitEnv}, with what the folder at `dir` asks for that is not run. */
export function gitSetup(
    dir?: string,
    nested?: string[],
): { env: Record<string, string | undefined>; programs: FolderPrograms } {
    const out: Record<string, string | undefined> = { ...process.env }
    for (const k of GIT_LOCATION_VARS) delete out[k]
    // after the caller's own, as the last one wins
    out.GIT_CONFIG_PARAMETERS = [out.GIT_CONFIG_PARAMETERS, NO_FOREIGN_PROGRAMS].filter(Boolean).join(' ')
    // The status git asks of a nested repo then leaves its index alone, and so starts none of the hooks
    // that repo's own config names.
    out.GIT_OPTIONAL_LOCKS = '0'
    // A repo can name a remote to fetch missing objects from, and a program as the way to reach it. Git
    // before 2.44 does not know the first of these, and stops at the second.
    out.GIT_NO_LAZY_FETCH = '1'
    out.GIT_ALLOW_PROTOCOL = 'none'
    const programs = dir === undefined ? { blocked: [], unsigned: false } : onlyOwnPrograms(dir, out, nested)
    return { env: out, programs }
}

/** The repos inside the one at `dir` that its index holds, and those inside them. `git add` asks each
 *  for its status, which reads its files through the filters its own config names. `gone` are the paths
 *  the index holds as a repo where a folder of plain files is now. Throws on an index that names a file
 *  outside `dir`, which git would take into the snapshot. */
async function nestedRepos(
    dir: string,
    env: Record<string, string | undefined>,
    timeoutMs?: number,
): Promise<{ found: string[]; gone: string[] }> {
    const found: string[] = []
    const gone: string[] = []
    const seen = new Set<string>()
    const visit = async (at: string, e: Record<string, string | undefined>): Promise<void> => {
        const staged = await runGit(at, ['ls-files', '--stage', '-z'], e, timeoutMs)
        for (const entry of staged.out.split('\0')) {
            const path = entry.slice(entry.indexOf('\t') + 1)
            if (/^\/|(^|[/\\])\.\.([/\\]|$)/.test(path))
                throw createError('BACKUP_FAILED', `no snapshots of ${dir}: its git index names ${path}, outside the folder`)
            if (!entry.startsWith('160000 ')) continue
            const repo = join(at, path)
            if (!existsSync(join(repo, '.git'))) {
                // a name that is no text cannot be looked up
                if (path.includes('\ufffd') && !existsSync(repo))
                    throw createError('BACKUP_FAILED', `no snapshots of ${dir}: the repo ${path} in it has an unreadable name`)
                if (at === dir && holdsFiles(repo) && !isSubmodule(dir, path)) gone.push(path)
                continue
            }
            if (seen.has(realpathLoose(repo))) continue
            seen.add(realpathLoose(repo))
            found.push(repo)
            await visit(repo, { ...e, GIT_INDEX_FILE: undefined })
        }
    }
    await visit(dir, env)
    return { found, gone }
}

/** Whether `.gitmodules` lists `path`: a submodule that is not checked out has no `.git` either. */
function isSubmodule(dir: string, path: string): boolean {
    try {
        const lines = readFileSync(join(dir, '.gitmodules'), 'utf8').split('\n')
        return lines.some(l => /^\s*path\s*=\s*"?(.*?)"?\s*$/.exec(l)?.[1] === path)
    } catch {
        return false
    }
}

function holdsFiles(dir: string): boolean {
    try {
        return readdirSync(dir).length > 0
    } catch {
        return false
    }
}

/**
 * Assert git actually resolves `dir` to its own work tree before we write anything into it.
 *
 * Stripping the env above should make this unreachable, which is exactly why it is here: it is a
 * POSITIVE check on the outcome rather than a negative one on a known cause, so it also catches a
 * cause nobody has thought of. The failure it guards is silent and destructive — committing one
 * directory's contents into an unrelated repository — so it is worth one `rev-parse` per backup.
 *
 * It compares the WORK TREE (`--show-toplevel`), not the git dir, and that distinction is the whole
 * design. A vault kept as a `git worktree` has a `.git` FILE pointing at another repo's git dir,
 * which looks exactly like the redirected case — but its work tree is still the vault, so `add -A`
 * stages the vault's own files and nothing foreign is committed. Asserting on the git dir would
 * reject that legitimate setup while catching nothing extra; the env leak this exists for moves the
 * work tree, which is precisely what `--show-toplevel` reports.
 */
async function assertTargets(dir: string): Promise<void> {
    const top = await workTreeOf(dir)
    if (top === null) {
        throw createError(
            'BACKUP_TARGET_UNRESOLVED',
            `git could not resolve a work tree for ${dir}`,
        )
    }
    if (!sameFolder(top, dir)) {
        throw createError(
            'BACKUP_WRONG_REPO',
            `refusing to back up: git resolved ${dir} to the repository at ${top}. ` +
                `A repo-location env var (GIT_DIR/GIT_WORK_TREE/…) or a redirected .git is pointing ` +
                `git somewhere else, and continuing would commit this vault into that repository.`,
        )
    }
}

/** The work tree git resolves `dir` to, or null when it cannot. */
async function workTreeOf(dir: string): Promise<string | null> {
    const r = await runGit(dir, ['rev-parse', '--show-toplevel'], gitEnv())
    return r.code === 0 ? line(r.out) : null
}

/** The one line git printed, whole: a path can hold a line break of its own. */
const line = (out: string) => out.replace(/\r?\n$/, '')

/** The git dir of `dir` and the one its refs and objects are in, as git names them, or null when there is
 *  no repo git can use, or no git. One call each: a path that holds a line break would read as two. */
function gitDirsOf(dir: string): { gitDir: string; commonDir: string } | null {
    if (!Bun.which('git', { PATH: process.env.PATH ?? '' })) return null
    const ask = (what: string) => line(askGit(dir, 'rev-parse', what).stdout.toString())
    const gitDir = ask('--git-dir')
    const commonDir = gitDir && ask('--git-common-dir')
    return commonDir ? { gitDir: resolve(dir, gitDir), commonDir: resolve(dir, commonDir) } : null
}

function sameFolder(a: string, b: string): boolean {
    // `.native` expands a Windows 8.3 short name (`RUNNER~1`) and fixes its case; git prints the
    // long, `/`-separated spelling, so the comparison treats both separators and case alike there.
    const real = (p: string) => {
        try {
            return realpathSync.native(p)
        } catch {
            return resolve(p)
        }
    }
    return samePathText(real(a), real(b))
}

/**
 * Where a vault's memory folder (`<vault>/.daemon/memory`) leads when that is outside the vault: the
 * folder itself through a link, or the repo its `.git` names. Null for one inside, and for any other
 * folder. Snapshots there would turn a folder that is not part of the vault into a repo, or commit to
 * a repo that is not Bismuth's.
 */
async function memoryOutsideVault(dir: string): Promise<string | null> {
    const memory = resolve(dir)
    const daemon = dirname(memory)
    if (basename(memory) !== 'memory' || basename(daemon) !== '.daemon') return null
    let vault: string
    try {
        vault = realpathSync.native(dirname(daemon))
        const real = realpathSync.native(memory)
        if (!isUnderPath(real, vault)) return real
    } catch {
        return null // not there: git says so itself
    }
    const own = join(memory, '.git')
    if (!lstatSync(own, { throwIfNoEntry: false })) return null
    if (!existsSync(own)) return own // a link to nothing: git init would make a repo at its far end
    try {
        const dirs = gitDirsOf(memory)
        if (!dirs) return null // no repo git can use: the call this is for says so
        const at = realpathSync.native(dirs.gitDir)
        if (!isUnderPath(at, vault)) return servesFolder(at, memory) ? null : at
        // refs and objects sit here, which a `commondir` file can put elsewhere
        const common = realpathSync.native(dirs.commonDir)
        return isUnderPath(common, vault) ? null : common
    } catch {
        return own
    }
}

/** The folder the git dir `gitDir`, which `folder/.git` leads to, itself names as its work tree, as that of
 *  a submodule or of a `git worktree` does. Null when it names none. */
function namedWorkTree(gitDir: string, folder: string): { path: string; worktree: boolean } | null {
    const link = join(gitDir, 'gitdir') // means something only in a worktree, which has a `commondir` too
    // by folder: `folder/.git` can be a link to the `.git` file of the worktree it names
    if (existsSync(link) && existsSync(join(gitDir, 'commondir')))
        return { path: dirname(resolve(gitDir, line(readFileSync(link, 'utf8')))), worktree: true }
    // asked of the repo and not of its `config` alone: sparse checkouts move it to `config.worktree`
    const named = line(askGit(folder, 'config', '--get', 'core.worktree').stdout.toString())
    return named === '' ? null : { path: resolve(gitDir, named), worktree: false }
}

/** Whether `gitDir` names `folder` as its work tree. A repo that `folder/.git` merely points at does not. */
function servesFolder(gitDir: string, folder: string): boolean {
    const named = namedWorkTree(gitDir, folder)
    return named !== null && sameFolder(named.path, folder)
}

/** Follows `target` from the real folder `from` one name at a time, as the file system does: `..` goes up
 *  from where a link leads. Where it ends, and every `.git` it goes through, by the folder each is in. */
function follow(from: string, target: string): { end: string; gits: string[] } {
    const names = (path: string) => path.split(process.platform === 'win32' ? /[\\/]/ : '/')
    const gits: string[] = []
    let at = from
    let links = 0
    const left: string[] = []
    const enter = (path: string) => {
        const root = isAbsolute(path) ? parse(path).root : ''
        if (root) at = root
        left.unshift(...names(path.slice(root.length)))
    }
    enter(target)
    while (left.length > 0) {
        const name = left.shift()!
        if (name === '' || name === '.') continue
        if (name === '..') {
            at = dirname(at)
            continue
        }
        const path = join(at, name)
        if (name === '.git') gits.push(path)
        if (!lstatSync(path).isSymbolicLink()) at = path
        else if (++links > 40) throw new Error(`too many links at ${path}`)
        else enter(readlinkSync(path))
    }
    return { end: at, gits }
}

/** Every `.git` that the one of `dir` is, or leads through, on the way to its git dir. The `.git` of
 *  another project can be a link that leads on, too. */
function gitsOnTheWay(dir: string): string[] {
    const from = realpathSync.native(dir)
    const { end, gits } = follow(from, '.git')
    if (lstatSync(end).isFile()) {
        // git reads the path in the file from the folder it found `.git` in, also when that is a link
        const to = /^gitdir: ([^]*?)[\r\n]*$/.exec(readFileSync(end, 'utf8'))?.[1]
        if (to) {
            const next = follow(from, to)
            // the file itself can be the `.git` of a project, which leads to the same place
            const files = gits.filter(git => sameFolder(git, end))
            return [...files, ...next.gits.filter(git => isUnderPath(next.end, realpathSync.native(git)))]
        }
    }
    // one that the path only goes past, as in `.git/../store`, is not where it leads
    return gits.filter(git => isUnderPath(end, realpathSync.native(git)))
}

/** What the system leaves in a folder nobody put anything in. */
const DROPPINGS = ['.DS_Store', 'Thumbs.db', 'desktop.ini']

/**
 * The other folder whose repo the `.git` of `dir`, a link or a file, leads to: the checkout of the
 * worktree it names, or the folder around that `.git`. Null when the repo is there for `dir`: it names
 * `dir` itself, or it is kept in a place of its own with no files beside it. A git dir that says nothing
 * of a folder and lies in none is taken to be for `dir`: nothing in it tells.
 */
function otherOwner(dir: string): { folder: string; worktree: boolean } | null {
    const own = join(dir, '.git')
    const kind = lstatSync(own, { throwIfNoEntry: false })
    if (!kind || kind.isDirectory() || !existsSync(own)) return null
    const dirs = gitDirsOf(dir)
    if (!dirs) return null // no repo git can use: the call this is for says so
    const at = realpathSync.native(dirs.gitDir)
    const named = namedWorkTree(at, dir)
    if (named) {
        if (sameFolder(named.path, dir)) return null
        if (!named.worktree) return existsSync(named.path) ? { folder: named.path, worktree: false } : null
        // The folder it names may be gone, or a repo of its own by now: then this one was moved.
        const there = line(askGit(named.path, 'rev-parse', '--absolute-git-dir').stdout.toString())
        const theirs = there === '' ? existsSync(join(named.path, '.git')) : sameFolder(there, at)
        return theirs ? { folder: named.path, worktree: true } : null
    }
    // the git dir of a submodule is deeper in the `.git` of the repo around it
    for (const start of [...gitsOnTheWay(dir), realpathSync.native(dirs.commonDir)])
        for (let up = start; dirname(up) !== up; up = dirname(up)) {
            if (basename(up) !== '.git') continue
            const folder = dirname(up)
            if (sameFolder(folder, dir)) break
            if (readdirSync(folder).some(name => name !== '.git' && !DROPPINGS.includes(name)))
                return { folder, worktree: false }
        }
    return null
}

/** A path in a message. The folder's maker chose it, so it cannot end the quotes or steer a terminal. */
const shown = (path: string) => `"${path.replace(/[\x00-\x1f\x7f-\x9f"]/g, '?')}"`

/** {@link otherOwner} in words with what to do about it, or null. `unsure` when it could not be found out. */
function inOtherRepo(dir: string): { why: string; advice: string; unsure?: true } | null {
    const own = shown(join(resolve(dir), '.git'))
    try {
        const owner = otherOwner(dir)
        if (!owner) return null
        return {
            why: `${own} leads to the git repository of another folder, ${shown(owner.folder)}`,
            advice:
                `To give this folder snapshots of its own, delete ${own}, which only points there. If that repository ` +
                'is for this folder alone, run this in the folder instead: ' +
                (owner.worktree ? 'git worktree repair .' : 'git config core.worktree "$PWD"'),
        }
    } catch (e) {
        const why = `whose git repository ${own} leads to cannot be found out (${(e as Error).message.replace(/[\x00-\x1f\x7f-\x9f]/g, '?')})`
        return { why, advice: '', unsure: true }
    }
}

/** The repo whose history a memory folder at `dir` belongs in, when it leads to a folder of notes in the
 *  vault that is no repo itself: the vault, or a repo of the person's in it. That repo would lose the
 *  notes to one made there. Null for any other folder. */
export function memoryHolder(dir: string): string | null {
    const memory = resolve(dir)
    const daemon = dirname(memory)
    if (basename(memory) !== 'memory' || basename(daemon) !== '.daemon') return null
    try {
        const vault = realpathSync.native(dirname(daemon))
        const real = realpathSync.native(memory)
        if (!isUnderPath(real, vault) || isUnderPath(real, join(vault, '.daemon'))) return null
        if (lstatSync(join(real, '.git'), { throwIfNoEntry: false })) return null
        for (let at = dirname(real); at !== vault && isUnderPath(at, vault); at = dirname(at))
            if (lstatSync(join(at, '.git'), { throwIfNoEntry: false })) return at
        // without a repo of the vault's, git would answer by the rules of one around it
        if (!existsSync(join(vault, '.git'))) return dirname(daemon)
        // Only a folder the vault ignores as a whole gets a repo of its own. By rules like `brain/*` git
        // still looks into the folder, would take that repo for one of its own, and then never saves a
        // file there that the rules leave to the vault.
        const ignored = askGit(vault, 'check-ignore', '-q', '--no-index', '--', real).exitCode === 0
        return ignored ? null : dirname(daemon)
    } catch {
        return null
    }
}

/** A read of the repo at `dir`, for the callers that cannot wait. */
function askGit(dir: string, ...args: string[]) {
    return Bun.spawnSync(['git', '-C', dir, ...args], { env: gitEnv() as Record<string, string>, stderr: 'ignore' })
}

/** A note of the memory folder at `dir` that has no history, or null: the vault holds the folder
 *  ({@link memoryHolder}) and leaves the note out by a rule like `brain/*`. */
export function memoryLeftOut(dir: string): string | null {
    const vault = dirname(dirname(resolve(dir)))
    if (memoryHolder(dir) !== vault || !existsSync(join(vault, '.git'))) return null
    try {
        const args = ['ls-files', '--others', '--ignored', '--exclude-standard', '-z', '--', realpathSync.native(dir)]
        const out = askGit(realpathSync.native(vault), '--literal-pathspecs', ...args).stdout.toString()
        return out.split('\0').find(path => path.endsWith('.md')) ?? null
    } catch {
        return null
    }
}

/** What in the `.git` of `dir` would make git write outside the repo, or null: a link where git writes
 *  its logs, objects, refs or index, or a `commondir` file in a `.git` folder of its own. A `.git`
 *  that is a link or a file, and so leads to a repo elsewhere as a whole, is {@link otherOwner}'s to judge. */
async function gitDirLeaves(dir: string): Promise<string | null> {
    const own = join(dir, '.git')
    if (!lstatSync(own, { throwIfNoEntry: false })) return null
    if (!existsSync(own)) return `${shown(own)} leads to nothing` // git init would make a repo at its far end
    if (!mayWriteAt(join(own, 'index'))) return `${shown(own)} leads outside the vault, and the person has allowed no agent to write there`
    try {
        const dirs = gitDirsOf(dir)
        if (!dirs) return null // no repo git can use: the call this is for says so
        const at = realpathSync.native(dirs.gitDir)
        const common = realpathSync.native(dirs.commonDir)
        const ownFolder = isUnderPath(at, realpathSync.native(dir))
        // git keeps a worktree in the repo it is of. One anywhere else is made up: that repo knows nothing of it.
        const madeUp = !sameFolder(at, common) && !sameFolder(dirname(at), join(common, 'worktrees'))
        if (madeUp || (ownFolder && !isUnderPath(common, at)))
            return `${shown(join(ownFolder ? own : at, 'commondir'))} leads to ${shown(common)}`
        const leak = gitDirLeak(at, common)
        return leak && `${shown(leak.link)} leads to ${shown(leak.to)}`
    } catch (e) {
        return `${shown(own)} cannot be read (${(e as Error).message.replace(/[\x00-\x1f\x7f-\x9f]/g, '?')})`
    }
}

/** Why a snapshot of `dir` would read or write outside it, or null when it stays inside: its git
 *  folder leads elsewhere or is another folder's, its `core.worktree` names another folder, or it is a memory folder outside
 *  the vault. */
export async function snapshotsLeaveFolder(dir: string): Promise<string | null> {
    const memory = await memoryOutsideVault(dir)
    if (memory !== null) return `${shown(resolve(dir))} leads to ${shown(memory)}`
    const leaves = inOtherRepo(dir)?.why ?? (await gitDirLeaves(dir))
    if (leaves !== null || !existsSync(join(dir, '.git'))) return leaves
    const top = await workTreeOf(dir)
    return top === null || sameFolder(top, dir) ? null : `its git settings name ${shown(top)} as its folder`
}

/** The files git opens by name on its way through a folder. It waits for ever on one that is a named pipe. */
const GIT_READS = new Set(['.gitignore', '.gitattributes'])
const GIT_KEEPS = ['HEAD', 'config', 'index', 'packed-refs', 'info/exclude', 'info/attributes']

/** The first of {@link GIT_READS} in `dir` or below it that is a named pipe, among those `skip` does not say to pass over. */
async function pipedRules(dir: string, skip: (path: string) => Promise<boolean>): Promise<string | undefined> {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const e of entries) if (GIT_READS.has(e.name) && e.isFIFO() && !(await skip(dir))) return join(dir, e.name)
    const below = await mapWithConcurrency(entries.filter(e => e.isDirectory() && e.name !== '.git'), 8, e => pipedRules(join(dir, e.name), skip))
    return below.find(path => path !== undefined)
}

/** How long git gets to say whether it ignores a folder. It answers at once unless a pipe above it holds it up. */
const IGNORED_MS = 3_000

/** Refuses the repo of `dir` when a file that git reads is a named pipe, which it would wait on for ever: one of its
 *  own (`keeps`), or a rule file of the folders in it (`rules`, which need the repo to say what it ignores). */
async function assertGitCanRead(dir: string, which: 'keeps' | 'rules'): Promise<void> {
    const isPipe = (path: string) => {
        try {
            return statSync(path).isFIFO()
        } catch {
            return false
        }
    }
    // git never opens a file in a folder that it ignores
    const isIgnored = async (folder: string) => folder !== dir && (await runGit(dir, ['check-ignore', '-q', '--', folder], gitEnv(), IGNORED_MS)).code === 0
    const stuck = which === 'keeps' ? GIT_KEEPS.map(name => join(dir, '.git', name)).find(isPipe) : await pipedRules(dir, isIgnored)
    if (stuck !== undefined)
        throw createError('BACKUP_FAILED', `no snapshot: "${stuck}" is a named pipe, not a file, and git would wait on it for ever. Remove it`)
}

async function assertStaysInside(dir: string): Promise<void> {
    const outside = await memoryOutsideVault(dir)
    if (outside !== null)
        throw createError(
            'BACKUP_OUTSIDE_VAULT',
            `no snapshots of the memory folder: ${resolve(dir)} leads to ${shown(outside)}, outside the vault`,
        )
    const holder = memoryHolder(dir)
    const leftOut = holder === null ? null : memoryLeftOut(dir)
    if (holder !== null)
        throw createError(
            'BACKUP_IN_VAULT',
            `no snapshots of the memory folder by itself: ${resolve(dir)} leads to a folder of notes in the vault, which ` +
                (holder === dirname(dirname(resolve(dir)))
                    ? 'the snapshots of the vault hold' +
                      (leftOut !== null
                          ? `, but its ignore rules leave out ${leftOut}, which has no history. ` +
                            'A rule for the folder itself, like `brain/`, gives its notes a history of their own'
                          : '')
                    : `belongs to the repo ${holder}: only what you commit there is kept`),
        )
    const other = inOtherRepo(dir)
    if (other?.unsure) throw createError('BACKUP_TARGET_UNRESOLVED', `no snapshots of ${resolve(dir)}: ${other.why}`)
    if (other)
        throw createError(
            'BACKUP_WRONG_REPO',
            `no snapshots of ${resolve(dir)}, as they would be commits in a repository that is not its own: ` +
                `${other.why}. ${other.advice}`,
        )
    const leaves = await gitDirLeaves(dir)
    if (leaves !== null)
        throw createError(
            'BACKUP_OUTSIDE_VAULT',
            `no snapshots of ${resolve(dir)}, as they would be written outside its git folder: ${leaves}`,
        )
}

/** Human-readable snapshot label, e.g. "vault snapshot 2026-05-27 14:30". `kind` lets the
 *  same machinery label memory/checkpoint snapshots ("memory snapshot …"). */
export function snapshotMessage(
    now: Date = new Date(),
    kind = 'vault',
): string {
    const stamp = now.toISOString().slice(0, 16).replace('T', ' ')
    return `${kind} snapshot ${stamp}`
}

// What the vault snapshot tracks under `.daemon`, expressed as an ALLOW-LIST.
//
// This used to be the blanket `['.settings', '.daemon']`. That kept runtime state out, but it also
// threw away everything worth having history for: the vault's hand-edited `.settings`, the daemon's
// `identity.md`, and the cron/process/page definitions. `.settings` is safe to track — it is
// NON-SECRET by design (schema/settingsSchema.ts: the gcal OAuth client credentials + tokens live
// at ~/.bismuth/gcal, outside the vault, never in git).
//
// ALLOW-LIST, not a deny-list, because a deny-list fails OPEN. Listing the runtime paths assumes
// every future one keeps the daemon's dot-prefix convention; the first attempt at this proved
// otherwise by committing a bare `.daemon/daemon.pid`. Excluding everything and naming what comes
// back means a new runtime file is ignored by default.
//
// ORDER IS LOAD-BEARING — git cannot re-include a file whose parent directory is excluded. So
// `.daemon/*` knocks out every direct child, each directory we want is re-included with a trailing
// slash BEFORE anything inside it can be named, and only then are its dot-entries re-excluded.
//
// `.daemon/memory/` is deliberately never re-included: it is its OWN git repo (the dream cron
// bookmarks it via `bismuth checkpoint --dir <vault>/.daemon/memory`), and nesting a repo inside
// the vault's history is exactly the mess this avoids. `logs/` and the `session-id*` pointers are
// likewise left excluded by the opening wildcard.
const EXCLUDE_LINES = [
    '.daemon/*',
    '!.daemon/identity.md',
    '!.daemon/PAGES.md',
    '!.daemon/link-fixes.jsonl',
    '!.daemon/crons/',
    '.daemon/crons/.*',
    '!.daemon/processes/',
    '.daemon/processes/.*',
    '!.daemon/pages/',
    '.daemon/pages/.*',
]

// Rules a PREVIOUS version of this file wrote that must now be removed. `ensureExclude` was
// append-only, so a vault backed up before this change still carries the blanket rules and would
// keep ignoring `.settings` and the whole brain forever. Pruning is what migrates existing vaults;
// without it the list above only affects vaults created from here on.
//
// `.ink/.daemon/` was excluded for the note-ink sidecar's own `.daemon` shadow; the sidecar is
// retired (ink now lives in fenced blocks inside notes), so the rule is pruned too.
//
// `settings.yaml` was written from d845af9c to ac3b0ca4, while that file lived at the vault root.
const STALE_EXCLUDE_LINES = [
    '.settings',
    '.daemon',
    '.ink/.daemon/',
    'settings.yaml',
]

/** The git folder whose `info/exclude` git reads for `dir`. `linked` when the vault's `.git` only names it: a
 *  `.git` file (a submodule, a `git worktree`, a separate git dir), or a link to a worktree's git folder.
 *  Null when there is no repo, or it is another folder's. */
function excludeHome(dir: string): { at: string; linked: boolean } | null {
    const own = join(dir, '.git')
    if (lstatSync(own).isDirectory()) return { at: own, linked: false }
    const dirs = gitDirsOf(dir)
    // a name that is no text cannot be looked up
    if (!dirs || dirs.commonDir.includes('\ufffd') || otherOwner(dir) !== null) return null
    // git passes by a broken `.git`, and answers for a repo around it
    if (!sameFolder(line(askGit(dir, 'rev-parse', '--show-toplevel').stdout.toString()), dir)) return null
    const linked = !statSync(own).isDirectory() || existsSync(join(own, 'commondir'))
    return { at: linked ? realpathSync.native(dirs.commonDir) : own, linked }
}

/** Where the rules for `dir` are, or would be made, with every link followed. Null when there is no
 *  repo of its own, or when that is outside its git folder. */
function excludeFile(dir: string): { path: string; linked: boolean } | null {
    try {
        const home = excludeHome(dir)
        if (!home) return null
        const named = join(home.at, 'info', 'exclude')
        // realpath throws on a link to nothing, where the file would be made
        const path = lstatSync(named, { throwIfNoEntry: false })
            ? realpathSync.native(named)
            : join(realpathLoose(dirname(named)), 'exclude')
        return isUnderPath(path, realpathLoose(home.at)) ? { path, linked: home.linked } : null
    } catch {
        return null
    }
}

const BOM = '\xef\xbb\xbf' // as latin1, like the text

/** The rules at `path`: none for no file yet, null for one that cannot be read. As latin1, which keeps
 *  every byte of a line that is not UTF-8. `mark` is its byte order mark, which git reads past only at
 *  the very start of the file. */
function readExclude(path: string): { mark: string; text: string } | null {
    try {
        const all = readFileSync(path, 'latin1')
        const mark = all.startsWith(BOM) ? BOM : ''
        return { mark, text: all.slice(mark.length) }
    } catch (e) {
        return (e as { code?: string }).code === 'ENOENT' ? { mark: '', text: '' } : null
    }
}

/** Replace the exclude file whole or not at all, as it can hold rules of the person's. */
function writeExclude(path: string, text: string): void {
    try {
        mkdirSync(dirname(path), { recursive: true })
        const mode = statSync(path, { throwIfNoEntry: false })?.mode
        writeFileAtomicSync(path, Buffer.from(text, 'latin1'), { mode: mode && mode & 0o777 })
        if (mode) chmodSync(path, mode & 0o777) // the umask took from it, and others may share the repo
    } catch {
        /* a git folder that cannot be written: the snapshot goes on without the rules */
    }
}

/** The rules a previous version wrote that the exclude file of `dir` still carries (pure read; empty
 *  when the file or repo is absent). What {@link pruneExclude} would remove. Bismuth never wrote them in
 *  a linked git folder, so there such a line is the person's own. */
export function staleExcludeLines(dir: string): string[] {
    const file = excludeFile(dir)
    if (!file || file.linked) return []
    const stale = new Set(STALE_EXCLUDE_LINES)
    return (readExclude(file.path)?.text ?? '')
        .split('\n')
        .map(line => line.trim())
        .filter(line => stale.has(line))
}

const BLOCK_START = '# Bismuth: daemon files left out of vault snapshots'
const BLOCK_END = '# end of the Bismuth rules'
const LINKED_BLOCK = [BLOCK_START, ...EXCLUDE_LINES, BLOCK_END, ''].join('\n')

/** Put the rules in a linked git folder's exclude file. The person's other checkouts can read it too, so
 *  the rules stand above theirs, where git lets every line of theirs win, and only once there is a use. */
function addLinkedRules(dir: string, path: string): void {
    if (!existsSync(join(dir, '.daemon'))) return
    const rules = readExclude(path)
    if (!rules || rules.text.startsWith(LINKED_BLOCK)) return
    const lines = rules.text.split('\n')
    const start = lines.findIndex(line => line.trim() === BLOCK_START)
    const end = lines.findIndex((line, i) => i > start && line.trim() === BLOCK_END)
    if (start !== -1 && end !== -1) {
        // a line the person typed inside the block goes below it with their others
        const ours = new Set(['', BLOCK_START, ...EXCLUDE_LINES, BLOCK_END])
        const theirs = lines.slice(start, end + 1).filter(line => !ours.has(line.trim()))
        lines.splice(start, end - start + 1, ...theirs)
    }
    writeExclude(path, rules.mark + LINKED_BLOCK + lines.join('\n'))
}

/** Rewrite the exclude file: drop this module's stale lines, and when `add` is set append any
 *  EXCLUDE_LINES that are missing. Writes only when something changed. */
function rewriteExclude(dir: string, add: boolean): void {
    const file = excludeFile(dir)
    if (!file) return
    if (file.linked) {
        if (add) addLinkedRules(dir, file.path)
        return
    }
    const rules = readExclude(file.path)
    if (!rules) return
    const lines = rules.text.split('\n')
    const stale = new Set(STALE_EXCLUDE_LINES)
    const kept = lines.filter(line => !stale.has(line.trim()))
    const pruned = kept.length !== lines.length
    const have = new Set(kept.map(line => line.trim()))
    const missing = add ? EXCLUDE_LINES.filter(line => !have.has(line)) : []
    if (!pruned && missing.length === 0) return
    const body = kept.join('\n').replace(/\n+$/, '')
    const tail = missing.length > 0 ? `${missing.join('\n')}\n` : ''
    writeExclude(file.path, `${rules.mark}${body}\n${tail}`)
}

/** Remove only the stale rules (see {@link staleExcludeLines}) from the exclude file, adding
 *  nothing. Idempotent; what `bismuth doctor --fix` runs. */
export function pruneExclude(dir: string): void {
    rewriteExclude(dir, false)
}

/** Ensure the repo's `info/exclude` carries the rules above (idempotent).
 *
 *  Two halves, and the second is what migrates an existing vault:
 *   - ADD any rule that is missing, so a vault picks up a newly-added one on its next backup.
 *   - PRUNE any rule a previous version wrote that is no longer wanted. Append-only was fine while
 *     the list only grew; the moment a path stops being excluded, a vault that already holds the
 *     old blanket line keeps honouring it and never starts tracking the file.
 *
 *  Only lines this module owns are touched — anything the user added by hand is preserved. */
function ensureExclude(dir: string): void {
    rewriteExclude(dir, true)
}

/** git init if needed + set a local identity so commits never block. Never adds a remote. */
export async function ensureRepo(dir: string): Promise<void> {
    await assertStaysInside(dir)
    await assertGitCanRead(dir, 'keeps')
    // Whether WE created this repo. The identity below is only for repos Bismuth made, so a user's
    // own git repo used as a vault keeps their name on its commits.
    const created = !existsSync(join(dir, '.git'))
    if (created) await $`git -C ${dir} init -q`.env(gitEnv(dir)).quiet()

    // Prove git agrees this directory is its own work tree BEFORE writing anything into it. The
    // `config` pair below is exactly what stamped this repository, which is why the check sits
    // here and not only in commitVault: `git config` writes to whatever repo git RESOLVED, so a
    // misdirected pair poisons a repository the user never named — silently, and permanently,
    // because nothing ever re-reads it to notice.
    await assertTargets(dir)

    if (created) {
        await $`git -C ${dir} config user.email "vault@local"`.env(gitEnv()).quiet()
        await $`git -C ${dir} config user.name "Bismuth"`.env(gitEnv()).quiet()
    }
    // info/exclude exists after init; ensureExclude runs every time
    // (idempotent) so existing vaults pick up the rule on their next backup.
    ensureExclude(dir)
    await assertGitCanRead(dir, 'rules')
}

// One commit at a time per vault: two would fight over `.git/index.lock` and one would fail.
const commitTurns = new Map<string, Promise<unknown>>()

/** The snapshot failure last recorded for each vault, so one that repeats is recorded once. */
const reported = new Map<string, string>()

function reportFailure(dir: string, message: string): void {
    const key = resolve(dir)
    if (reported.get(key) === message) return
    reported.set(key, message)
    recordServerError('vault snapshot', message, { vault: key })
}

/** git's own complaints, without its advice. */
function saidBy(err: string): string[] {
    return err.split('\n').filter(l => l.trim() !== '' && !/^(hint|warning):/.test(l))
}

/** What the person is told about the programs a snapshot did not run: which, what that changes, and how
 *  to have them run. A program that signs is named only when the folder asks for signed commits. */
function programsNotRun({ blocked, unsigned }: FolderPrograms): string[] {
    const keys = blocked.filter(k => unsigned || !k.startsWith('gpg.'))
    if (keys.length === 0) return []
    const changes = [
        ...(keys.some(k => !k.startsWith('gpg.')) ? ['files are stored without them'] : []),
        ...(unsigned ? ['snapshots are not signed'] : []),
    ]
    return [
        `not run, as only this folder's own git settings name these programs: ${keys.join(', ')}; ${changes.join(' and ')}. ` +
            `To have one run, name it in your own git settings` +
            // the folder chose the name: only a plain one is put in a command to copy
            (/^[\w.-]+$/.test(keys[0]!) ? `: git config --global ${keys[0]} "<command>"` : ''),
    ]
}

/** Run `fn` when every earlier turn for this vault is done. Not reentrant. */
function inTurn<T>(dir: string, fn: () => Promise<T>): Promise<T> {
    const key = resolve(dir)
    const next = (commitTurns.get(key) ?? Promise.resolve())
        .catch(() => {}) // the failure belongs to the caller before
        .then(fn)
    commitTurns.set(key, next)
    const done = () => {
        if (commitTurns.get(key) === next) commitTurns.delete(key)
    }
    void next.then(done, done)
    return next
}

const snapshotListeners = new Set<(dir: string) => void>()

/** Calls `told` with the folder of each snapshot this process makes. Returns what ends that. */
export function onSnapshot(told: (dir: string) => void): () => void {
    snapshotListeners.add(told)
    return () => void snapshotListeners.delete(told)
}

/** Stage everything and commit. Returns false if there was nothing to commit. Local only.
 *  Calls for one vault take turns, so a caller must not call this from inside another's turn.
 *  A path git cannot take is left out, recorded in the error log, and the rest is committed. */
export async function commitVault(dir: string, message: string): Promise<boolean> {
    const { closeAfterSnapshot, snapshotInTurn } = await import('./oldCopies/after')
    const isMade = await inTurn(dir, () => snapshotInTurn(dir, async () => (await commitNow(dir, message)) !== null))
    // it holds the hidden notes again. The app hears of it by itself (oldCopies/follow.ts), any other process sees to it here
    if (isMade && snapshotListeners.size === 0) await closeAfterSnapshot(dir)
    return isMade
}

/** Run `work` while no snapshot of this vault is made. It makes its own with the function it is given. */
export function withSnapshotTurn<T>(dir: string, work: (snapshot: (message: string) => Promise<string | null>) => Promise<T>): Promise<T> {
    return inTurn(dir, () => work(message => commitNow(dir, message)))
}

/** {@link commitVault} without the turn. The sha of the commit it made, or null for none. */
async function commitNow(dir: string, message: string): Promise<string | null> {
    await ensureRepo(dir)
    const nested = await nestedRepos(dir, gitEnv())
    const { env, programs } = gitSetup(dir, nested.found)
    const git = (...args: string[]) => runGit(dir, args, env)
    let notRun = programsNotRun(programs)
    const failed = (what: string, r: GitRun) =>
        createError(
            'BACKUP_FAILED',
            [`git ${what} failed: ${saidBy(r.err || r.out).join('\n') || `exit code ${r.code}`}`, ...notRun].join('\n'),
        )

    // The locks a commit takes: the index, HEAD, and the branch HEAD is on (none when detached).
    const branch = (await git('symbolic-ref', '-q', 'HEAD')).out.trim()
    for (const name of ['index', 'HEAD', ...(branch ? [branch] : [])]) {
        const lock = (await git('rev-parse', '--git-path', `${name}.lock`)).out.trim()
        if (lock) removeStaleLock(dir, resolve(dir, lock))
    }

    // git keeps a folder as a repo after its `.git` is gone, and never looks at the files in it
    for (const path of nested.gone) await git('update-index', '--force-remove', '--', path)
    const { storeBeforeSnapshot } = await import('./oldCopies/after')
    await storeBeforeSnapshot(dir)
    // Exit 1 with --ignore-errors: some path was left out and the rest is staged.
    const add = await git('add', '-A', '--ignore-errors', '--', '.')
    if (add.code !== 0 && add.code !== 1) throw failed('add', add)
    // Asks the index, not `git status`, which also lists what could not be staged.
    const staged = await git('diff', '--cached', '--quiet', '--no-ext-diff', '--ignore-submodules=dirty')
    if (staged.code !== 0 && staged.code !== 1) throw failed('diff', staged)
    let made: string | null = null
    if (staged.code === 1) {
        // git's summary line names the commit it made, whatever HEAD is by the time it exits
        const make = (...set: string[]) => git('-c', 'core.abbrev=40', ...set, 'commit', '-m', message)
        let commit = await make()
        if (commit.code !== 0 && programs.blocked.some(k => k.startsWith('gpg.'))) {
            // the person signs, and could only do so with the program that is not run
            notRun = programsNotRun({ ...programs, unsigned: true })
            commit = await make('-c', 'commit.gpgsign=false')
        }
        if (commit.code !== 0) throw failed('commit', commit)
        made = /^\[[^\]]* ([0-9a-f]{40,64})\]/m.exec(commit.out)?.[1] ?? (await headSha(dir))
        for (const told of snapshotListeners) told(dir)
    }
    const said = [...(add.code === 1 ? [`left out of the snapshot: ${saidBy(add.err).join('\n')}`] : []), ...notRun]
    if (said.length > 0) reportFailure(dir, said.join('\n'))
    else reported.delete(resolve(dir))
    return made
}

/**
 * The vault-relative paths git actually TRACKS in `dir` — i.e. exactly what a `commitVault`
 * snapshot captured.
 *
 * This exists because a directory walk and a git snapshot do not see the same vault, and
 * nothing else notices the gap. `commitVault` is `git add -A`, which honours `.gitignore`,
 * `.git/info/exclude` and `core.excludesFile`, and which records a nested repository as a
 * gitlink rather than as its files. `files.ts`'s `listMarkdown` is `Bun.Glob('**​/*.md')`, which
 * honours none of that. So a caller about to overwrite notes ON THE STRENGTH OF a snapshot
 * cannot assume the snapshot holds them — ignoring `Archive/` or `Templates/` in a synced notes
 * vault is ordinary practice, and a file rewritten outside the snapshot is simply gone.
 *
 * It asks what git HAS rather than why a file might be missing (`check-ignore` would answer
 * only the ignore half, and not the nested-repo one at all), and it lists the whole index in
 * one call rather than passing pathspecs, because a pathspec that points inside a submodule is
 * itself an error.
 *
 * Read-only, and it still runs under {@link gitEnv} — a leaked `GIT_DIR` would otherwise answer
 * this question about some other repository entirely. A failure returns an EMPTY set, so a
 * caller using this as a safety gate holds everything back rather than proceeding blind.
 */
export async function trackedPaths(dir: string): Promise<Set<string>> {
    try {
        // -z: NUL-delimited, verbatim paths. git's default output quotes and octal-escapes
        // non-ASCII, so a note named "café.md" would come back as a string that matches nothing.
        const res = await $`git -C ${dir} ls-files -z`.env(gitEnv()).nothrow().quiet()
        if (res.exitCode !== 0) return new Set()
        return new Set(res.stdout.toString().split('\0').filter(Boolean))
    } catch {
        // `git` missing from the sidecar's PATH is the case that matters, and `.nothrow()`
        // already turns that into a non-zero exit today — the catch is here so the "empty set,
        // never a throw" contract holds whatever the shell layer decides to do with a spawn
        // failure, since the caller uses this as a safety gate and drops rejections.
        return new Set()
    }
}

// ── Coalesced autosave ────────────────────────────────────────────────────────
// Editor saves and memory file-watch events each fire a backup; uncoalesced that's dozens of
// commits PER MINUTE, which bloats `.git` (and, in an iCloud-synced vault, drives sync conflict
// forks). scheduleBackup() debounces per-repo: a burst of saves collapses into ONE commit after a
// quiet window, with a max-wait so a long continuous-editing session still snapshots periodically.
// Checkpoint commits (dream/vault-review, via commitVault directly) stay IMMEDIATE — they need an
// accurate diff base. Intervals are env-overridable for tests.
// Read at call time so tests (and runtime tuning) can override via env.
const debounceMs = (): number =>
    Number(process.env.BISMUTH_BACKUP_DEBOUNCE_MS) || 30_000 // ~30s after the last save
const maxWaitMs = (): number =>
    Number(process.env.BISMUTH_BACKUP_MAX_WAIT_MS) || 300_000 // ...but at least every 5 min

interface PendingBackup {
    timer: ReturnType<typeof setTimeout>
    first: number
    message: () => string
    /** Resolves once this burst has been handed to the commit chain. */
    fired: Promise<void>
    release: () => void
}
const pendingBackups = new Map<string, PendingBackup>()
// The last autosave commit of each directory that has not finished, for backupSettled.
const commitChains = new Map<string, Promise<boolean | null>>()

function chainCommit(dir: string, message: string): void {
    const next = commitVault(dir, message).catch((e: unknown) => {
        reportFailure(dir, e instanceof Error ? e.message : String(e))
        return null
    })
    commitChains.set(dir, next)
    void next.then(() => {
        if (commitChains.get(dir) === next) commitChains.delete(dir)
    })
}

function fireBackup(dir: string): void {
    const p = pendingBackups.get(dir)
    if (!p) return
    pendingBackups.delete(dir)
    chainCommit(dir, p.message())
    p.release()
}

/** Coalesce rapid autosave commits for `dir` into one (see above). `message` is a thunk so the
 *  snapshot timestamp reflects when it actually commits, not when it was first scheduled. */
export function scheduleBackup(dir: string, message: () => string): void {
    const now = Date.now()
    const existing = pendingBackups.get(dir)
    if (existing) clearTimeout(existing.timer)
    const first = existing?.first ?? now
    // Deferred too long already (continuous editing) → commit now instead of pushing it out further.
    if (now - first >= maxWaitMs()) {
        pendingBackups.delete(dir)
        chainCommit(dir, message())
        existing?.release()
        return
    }
    let release!: () => void
    const fired = existing?.fired ?? new Promise<void>(r => (release = r))
    pendingBackups.set(dir, {
        first,
        message,
        fired,
        release: existing?.release ?? release,
        timer: setTimeout(() => fireBackup(dir), debounceMs()),
    })
}

/** Resolves once every backup scheduled for `dir` has committed: `true` if the last commit made
 *  a snapshot, `false` if there was nothing to commit, `null` if none was pending or the commit
 *  failed (the failure goes to the error log). */
export async function backupSettled(dir: string): Promise<boolean | null> {
    let result: boolean | null = null
    for (;;) {
        const pending = pendingBackups.get(dir)
        if (pending) {
            await pending.fired
            continue
        }
        const chain = commitChains.get(dir)
        if (!chain) return result
        result = await chain
    }
}

// ── Checkpoints ──────────────────────────────────────────────────────────────
// A checkpoint is a lightweight git ref (a "bookmark") under refs/bismuth/<name>
// that marks how far a periodic consumer has processed the autosave history. It is
// NOT a branch — every consumer reads the same linear history and just remembers a
// different position, so they advance independently, side by side, invisible to
// normal git (won't show in `git branch`, never pushed). Used by background jobs
// (e.g. the dream cron on the memory repo, vault-review on the vault repo) so each
// only processes "what changed since I last ran" rather than re-scanning everything.

const CHECKPOINT_NS = 'refs/bismuth'
const REF_RE = /^[a-zA-Z0-9._-]+$/

export interface ChangedFile {
    /** git name-status code: A(dded) M(odified) D(eleted) R(enamed) C(opied) … */
    status: string
    path: string
}
export interface CheckpointDelta {
    /** The checkpoint ref's SHA the diff is measured from, or null on first run (no ref yet). */
    base: string | null
    /** Current HEAD SHA, or null if the repo has no commits. */
    head: string | null
    files: ChangedFile[]
}

function refPath(ref: string): string {
    if (!REF_RE.test(ref))
        throw createError('EINVAL', `invalid checkpoint ref name: ${ref}`)
    return `${CHECKPOINT_NS}/${ref}`
}

async function headSha(dir: string): Promise<string | null> {
    const r = await $`git -C ${dir} rev-parse --verify --quiet HEAD`.env(gitEnv())
        .nothrow()
        .quiet()
    const sha = r.stdout.toString().trim()
    return sha || null
}

// Parse `git diff --name-status -z` output. `-z` is mandatory: it emits paths verbatim
// (NUL-delimited, never quoted), so non-ASCII / emoji / space paths survive intact — git's
// default output octal-escapes and quotes those (e.g. "caf\303\251.md"), yielding paths that
// don't resolve on disk. Layout per entry: <status>\0<path>\0, except renames/copies which
// carry two paths: <Rxxx>\0<oldpath>\0<newpath>\0 (we report the new path).
function parseNameStatus(out: string): ChangedFile[] {
    const tokens = out.split('\0').filter(t => t.length > 0)
    const files: ChangedFile[] = []
    for (let i = 0; i < tokens.length;) {
        const status = tokens[i++]![0]! // first char: A/M/D/R/C…
        if (status === 'R' || status === 'C') i++ // skip oldpath; the new path comes next
        const path = tokens[i++]
        if (path !== undefined) files.push({ status, path })
    }
    return files
}

/** Current SHA of a checkpoint ref, or null if it doesn't exist yet. */
export async function checkpointRef(
    dir: string,
    ref: string,
): Promise<string | null> {
    await ensureRepo(dir)
    const r = await $`git -C ${dir} rev-parse --verify --quiet ${refPath(ref)}`.env(gitEnv())
        .nothrow()
        .quiet()
    const sha = r.stdout.toString().trim()
    return sha || null
}

/**
 * Files changed in `dir` since the checkpoint ref `refs/bismuth/<ref>`. If the ref doesn't
 * exist yet (first run), every tracked file at HEAD counts as added. When `commitMessage`
 * is given, pending changes are committed first so the delta reflects the latest on-disk
 * state. Never throws on a missing/empty repo (returns an empty delta).
 */
export async function checkpointDelta(
    dir: string,
    ref: string,
    commitMessage?: string,
): Promise<CheckpointDelta> {
    await ensureRepo(dir)
    if (commitMessage !== undefined) await commitVault(dir, commitMessage)
    const full = refPath(ref)
    const head = await headSha(dir)
    if (!head) return { base: null, head: null, files: [] }

    const refExists =
        (
            await $`git -C ${dir} rev-parse --verify --quiet ${full}`.env(gitEnv())
                .nothrow()
                .quiet()
        ).exitCode === 0
    if (!refExists) {
        // -z → NUL-delimited, verbatim (unquoted) paths; see parseNameStatus for why.
        const all = (
            await $`git -C ${dir} ls-tree -r --name-only -z HEAD`.env(gitEnv()).text()
        )
            .split('\0')
            .filter(Boolean)
        return {
            base: null,
            head,
            files: all.map(path => ({ status: 'A', path })),
        }
    }

    const base = (await $`git -C ${dir} rev-parse ${full}`.env(gitEnv()).text()).trim()
    const out = await $`git -C ${dir} diff --no-ext-diff --name-status -z ${full} HEAD`.env(gitEnv()).text()
    return { base, head, files: parseNameStatus(out) }
}

/**
 * Advance the checkpoint ref to HEAD (call after successfully processing the delta). When
 * `commitMessage` is given, pending changes are committed first and the ref takes that commit. Returns the new ref SHA,
 * or null if the repo has no commits.
 */
export async function advanceCheckpoint(
    dir: string,
    ref: string,
    commitMessage?: string,
): Promise<string | null> {
    await ensureRepo(dir)
    const full = refPath(ref)
    // One turn, so the ref lands on this call's commit and not on one that follows it.
    return inTurn(dir, async () => {
        const made = commitMessage === undefined ? null : await commitNow(dir, commitMessage)
        const sha = made ?? (await headSha(dir))
        if (sha) await $`git -C ${dir} update-ref ${full} ${sha}`.env(gitEnv(dir)).quiet()
        return sha
    })
}

// ── Working-tree checkpoints ─────────────────────────────────────────────────
// The daemon's incremental crons (daemon/src/daemon/incrementalCron.ts) ask "what changed since I
// last ran" BEFORE a session is started, and must not commit anything to do it: the vault's own
// autosave owns its commits. So these measure against a SNAPSHOT of the working tree (tracked +
// untracked, ignore rules respected) instead of HEAD, and never create a repo: a dir that is not one
// yet reads as empty. Same ref namespace as the checkpoints above.

export interface SnapshotDelta extends CheckpointDelta {
    /** Commit whose tree is the working tree as seen by this delta (advance the ref to it). */
    snapshot: string | null
    /** No snapshot is taken, so what changed is unknown: one would leave the folder
     *  ({@link snapshotsLeaveFolder}), or the vault's own snapshots hold it ({@link memoryHolder}). */
    unknown?: true
}

async function isGitRepo(dir: string): Promise<boolean> {
    // without one of its own, git would answer for a repo around it
    if (!existsSync(join(dir, '.git'))) return false
    const r = await $`git -C ${dir} rev-parse --git-dir`.env(gitEnv()).nothrow().quiet()
    return r.exitCode === 0
}

/** Current SHA of a checkpoint ref, or null when it doesn't exist or `dir` isn't a repo yet. */
export async function checkpointRefSha(
    dir: string,
    ref: string,
): Promise<string | null> {
    if (!(await isGitRepo(dir))) return null
    const r = await $`git -C ${dir} rev-parse --verify --quiet ${refPath(ref)}`.env(gitEnv())
        .nothrow()
        .quiet()
    const sha = r.stdout.toString().trim()
    return r.exitCode === 0 && sha ? sha : null
}

/** ISO-8601 committer date of a commit, or null if it can't be resolved. */
export async function commitTimeIso(
    dir: string,
    sha: string,
): Promise<string | null> {
    const r = await $`git -C ${dir} log -1 --format=%cI ${sha}`.env(gitEnv())
        .nothrow()
        .quiet()
    const iso = r.stdout.toString().trim()
    return r.exitCode === 0 && iso ? iso : null
}

type GitRun = { code: number; out: string; err: string; timedOut: boolean }

/** One git call in `dir`; never throws. Past `timeoutMs` git is killed along with everything it
 *  started: a stuck filter outlives git itself and would hold the output open. */
export async function runGit(
    dir: string,
    args: string[],
    env: Record<string, string | undefined>,
    timeoutMs?: number,
): Promise<GitRun> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
        const proc = Bun.spawn(['git', '-C', dir, ...args], {
            env: env as Record<string, string>,
            stdin: 'ignore',
            stdout: 'pipe',
            stderr: 'pipe',
            detached: timeoutMs !== undefined, // a process group of its own, so it can be killed whole
        })
        const done = Promise.all([
            new Response(proc.stdout).text(),
            new Response(proc.stderr).text(),
            proc.exited,
        ]).then(([out, err, code]) => ({ code, out, err, timedOut: false }))
        if (timeoutMs === undefined) return await done
        const late = new Promise<GitRun>(res => {
            timer = setTimeout(() => {
                try {
                    process.kill(-proc.pid, 'SIGKILL')
                } catch {
                    proc.kill('SIGKILL')
                }
                res({ code: -1, out: '', err: '', timedOut: true })
            }, timeoutMs)
        })
        return await Promise.race([done, late])
    } catch {
        return { code: 127, out: '', err: '', timedOut: false } // no git to run
    } finally {
        clearTimeout(timer)
    }
}

export type TreeSnapshot = {
    /** The tree sha. */
    tree: string
    /** git's own words on each path it could not take (an unreadable file, a nested repo with no
     *  commit). Everything else is in the tree. Empty when nothing was left out. */
    skipped: string[]
}

export type TreeSnapshots = {
    /** The working tree now, or null when it could not be taken. Never throws. */
    take(): Promise<TreeSnapshot | null>
    /** Drop the throwaway index. */
    close(): Promise<void>
}

/**
 * Tree snapshots of `dir`'s working tree (tracked + untracked, ignore rules respected), built
 * through one THROWAWAY index file (GIT_INDEX_FILE): the real index, HEAD, branches and
 * `git status` are untouched, and the trees are unreferenced objects. The index starts as a copy of
 * the real one (git's stat cache, so a big vault costs a stat per file, not a hash), or from
 * `read-tree HEAD` when that copy is unusable, and is kept between `take`s, so a file that no
 * backup holds yet is hashed once. `close` it when done.
 *
 * - `timeoutMs`: the most any one git call may last; past it the snapshot fails.
 * - `verbatim`: the machine's line-ending settings change nothing in what is stored, and a file whose
 *   required filter (git-lfs) cannot run is stored as it is on disk instead of failing the snapshot.
 */
export function openTreeSnapshots(
    dir: string,
    opts: { timeoutMs?: number; verbatim?: boolean } = {},
): TreeSnapshots {
    // safecrlf would refuse a file outright
    const config = opts.verbatim ? ['-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false'] : []
    /** Set once a required filter failed: its files are stored as they are on disk. */
    let optionalFilters: string[] = []
    let tmp: string | null = null
    let timedOut = false

    const git = async (args: string[], index?: string): Promise<GitRun> => {
        const writes = ['add', 'read-tree', 'write-tree'].includes(args[0]!)
        const at = index === undefined ? {} : { GIT_INDEX_FILE: index }
        const nested = args[0] === 'add' ? await nestedRepos(dir, { ...gitEnv(), ...at }, opts.timeoutMs) : null
        const env = { ...gitEnv(writes ? dir : undefined, nested?.found), ...at }
        const r = await runGit(dir, [...config, ...optionalFilters, ...args], env, opts.timeoutMs)
        timedOut ||= r.timedOut
        return r
    }

    /** Put a copy of the real index at `target`. The copy keeps the original's mtime: git treats an
     *  entry as "racily clean" when it is not older than the index file, and a fresh mtime would
     *  hide a same-tick edit. False when there is no usable index to copy. */
    const seed = async (target: string): Promise<boolean> => {
        const out = (await git(['rev-parse', '--git-path', 'index'])).out.trim()
        if (!out) return false
        try {
            const real = resolve(dir, out)
            const st = statSync(real)
            copyFileSync(real, target)
            utimesSync(target, st.atime, st.mtime)
            return true
        } catch {
            return false
        }
    }

    /** Stage everything into `index`. With `--ignore-errors` a path git cannot read is left out
     *  (exit 1) and the rest goes in; anything above 1 is fatal. Null when it failed. */
    const addAll = async (index: string): Promise<string[] | null> => {
        const add = () => git(['add', '-A', '--ignore-errors', '--', '.'], index)
        const { storeBeforeSnapshot } = await import('./oldCopies/after')
        await storeBeforeSnapshot(dir)
        let r = await add()
        if (r.code > 1 && opts.verbatim && optionalFilters.length === 0) {
            // A filter marked required (git-lfs, where the daemon has no git-lfs on its PATH) that
            // cannot run stops the whole add.
            const names = await git(['config', '--name-only', '--get-regexp', '^filter\\..*\\.required$'])
            optionalFilters = [...new Set(names.out.split('\n').filter(Boolean))].flatMap(n => [
                '-c',
                `${n}=false`,
            ])
            if (optionalFilters.length > 0) r = await add()
        }
        if (r.code === 0) return []
        if (r.code !== 1) return null
        const said = saidBy(r.err)
        return said.length > 0 ? said : ['git add left something out']
    }

    const drop = async (): Promise<void> => {
        const gone = tmp
        tmp = null
        if (gone) await rm(gone, { recursive: true, force: true }).catch(() => {})
    }

    const treeOf = async (index: string): Promise<TreeSnapshot | null> => {
        const skipped = await addAll(index)
        if (!skipped) return null
        const r = await git(['write-tree'], index)
        const tree = r.out.trim()
        if (r.code !== 0 || !tree) return null
        // An index that has not changed since the last take answers with the tree id it holds, and git
        // does not always notice that a prune took that tree away. A tree that is there keeps its files.
        return (await git(['cat-file', '-e', tree])).code === 0 ? { tree, skipped } : null
    }

    const build = async (): Promise<TreeSnapshot | null> => {
        if (tmp) {
            const again = await treeOf(join(tmp, 'index'))
            if (again || timedOut) return again
            await drop() // an index that stopped working (its objects were pruned): start over
        }
        await assertGitCanRead(dir, 'keeps')
        await assertGitCanRead(dir, 'rules')
        const head = await git(['rev-parse', '--verify', '--quiet', 'HEAD'])
        if (head.code !== 0 || head.out.trim() === '') return null
        tmp = await mkdtemp(join(tmpdir(), 'bismuth-snap-'))
        const index = join(tmp, 'index')
        if (await seed(index)) {
            const first = await treeOf(index)
            if (first || timedOut) return first
            await rm(index, { force: true })
        }
        if (timedOut || (await git(['read-tree', 'HEAD'], index)).code !== 0) return null
        return treeOf(index)
    }

    return {
        async take() {
            timedOut = false
            let taken: TreeSnapshot | null = null
            try {
                taken = await build()
            } catch {
                /* no room for the throwaway index: a failed snapshot like any other */
            }
            if (!taken) await drop() // a killed git leaves its lock beside the index
            return taken
        },
        close: drop,
    }
}

/**
 * The tree sha of the current working tree (see {@link openTreeSnapshots}), whole or not at all: null
 * when `dir` is not a repo, has no HEAD, or holds a path git cannot take. A checkpoint built from a
 * tree with a file missing would report that file as deleted.
 */
export async function snapshotTree(dir: string): Promise<string | null> {
    const snaps = openTreeSnapshots(dir)
    try {
        const snap = await snaps.take()
        return snap && snap.skipped.length === 0 ? snap.tree : null
    } finally {
        await snaps.close()
    }
}

/**
 * A commit whose tree is the current working tree (see {@link snapshotTree}); the commit is an
 * unreferenced object whose parent is HEAD. Null when `dir` is not a repo, has no HEAD, or a
 * snapshot would leave it ({@link snapshotsLeaveFolder}).
 */
export async function snapshotWorkingTree(dir: string): Promise<string | null> {
    if (!(await isGitRepo(dir)) || (await snapshotsLeaveFolder(dir)) !== null) return null
    const tree = await snapshotTree(dir)
    if (!tree) return null
    const head = await headSha(dir)
    if (!head) return null
    const env = {
        ...gitEnv(),
        GIT_AUTHOR_NAME: 'bismuth',
        GIT_AUTHOR_EMAIL: 'bismuth@local',
        GIT_COMMITTER_NAME: 'bismuth',
        GIT_COMMITTER_EMAIL: 'bismuth@local',
    }
    const c = await $`git -C ${dir} commit-tree ${tree} -p ${head} -m ${'bismuth snapshot'}`
        .env(env)
        .nothrow()
        .quiet()
    const sha = c.stdout.toString().trim()
    return c.exitCode === 0 && sha ? sha : null
}

/**
 * Files that differ between the checkpoint's base and a snapshot of the working tree taken NOW.
 * Base = the ref, else the first existing `fallbackRefs` entry, else null (every file in the
 * snapshot counts as added). Never commits or moves anything; advance the ref to `snapshot` once
 * the delta has been consumed, so the checkpoint records exactly what was seen.
 */
export async function snapshotCheckpointDelta(
    dir: string,
    ref: string,
    opts: { fallbackRefs?: string[] } = {},
): Promise<SnapshotDelta> {
    const empty = { base: null, head: null, snapshot: null, files: [] }
    if (memoryHolder(dir) !== null || (await snapshotsLeaveFolder(dir)) !== null)
        return { ...empty, unknown: true }
    if (!(await isGitRepo(dir))) return empty
    const head = await headSha(dir)
    if (!head) return empty
    const snapshot = await snapshotWorkingTree(dir)
    if (!snapshot) return { ...empty, head }

    let base = await checkpointRefSha(dir, ref)
    for (const fb of base === null ? (opts.fallbackRefs ?? []) : []) {
        base = await checkpointRefSha(dir, fb)
        if (base !== null) break
    }

    let files: ChangedFile[]
    if (base === null) {
        const ls = await $`git -C ${dir} ls-tree -r --name-only -z ${snapshot}`.env(gitEnv())
            .nothrow()
            .quiet()
        files = ls.stdout
            .toString()
            .split('\0')
            .filter(Boolean)
            .map(path => ({ status: 'A', path }))
    } else {
        const d = await $`git -C ${dir} diff --no-ext-diff --name-status -z ${base} ${snapshot}`.env(gitEnv())
            .nothrow()
            .quiet()
        files = parseNameStatus(d.stdout.toString())
    }
    return { base, head, snapshot, files }
}

/**
 * Move the checkpoint ref to `to` (a snapshot sha from snapshotCheckpointDelta /
 * snapshotWorkingTree), or to a fresh snapshot of the working tree when omitted. Never commits to
 * a branch. No-op when `dir` isn't a repo yet, has no commits, or a snapshot would leave it.
 */
export async function advanceCheckpointRef(
    dir: string,
    ref: string,
    to?: string,
): Promise<void> {
    const path = refPath(ref)
    if (!(await isGitRepo(dir)) || (await snapshotsLeaveFolder(dir)) !== null) return
    const target = to ?? (await snapshotWorkingTree(dir))
    if (!target) return
    await $`git -C ${dir} update-ref ${path} ${target}`.env(gitEnv(dir)).nothrow().quiet()
}
