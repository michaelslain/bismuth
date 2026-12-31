// The old copies of hidden notes in the vault's own git repository: which there are, keeping them where no agent of another
// vault reads them (gitObjects.ts), and taking them out for good.
//
// Which note a version is of is told by lines (lines.ts), never by its path alone, since one name can be of several notes in
// turn. Taking out makes the snapshots anew without the note (rewrite.ts), so it is done only in a repository that Bismuth
// made and that is nowhere else.
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { withSnapshotTurn } from '../backup'
import { gitRaw, readRun, runsDir } from '../daemonRuns/store'
import { createError } from '../error'
import { assertInside, closeObjects, inStores, must, openStore, readBlobs, textOf, withGitLock } from './gitObjects'
import { followLines, isLinear, isSettled, type Commit, type Line, type Version } from './lines'
import { finishDrop, rewrite, RUN_PINS, whyStays } from './rewrite'
import type { IsTarget } from './types'

const NONE = /^0+$/
/** How alike two files are for git to take one for the other under a new name. */
const SAME_NOTE = '-M90%'

export type History = {
    /** Every version of every file, by the note it is of. */
    versions: Version[]
    /** What the index has for each path. */
    index: Map<string, string>
    /** The newest first. */
    commits: Commit[]
    /** Whether each commit comes after one other, so that a file can be followed from one to the next. */
    linear: boolean
    /** Whether the version before this line is the same note's for sure. */
    isSure(line: Line): boolean
}

/** Whether the vault's `.git` is a repository of its own with commits. One around the vault is the person's. */
async function hasOwnHistory(vault: string): Promise<boolean> {
    if (!existsSync(join(vault, '.git'))) return false
    const r = await gitRaw(vault, ['rev-parse', '--show-prefix', '--verify', '--quiet', 'HEAD'])
    return r.code === 0 && textOf(r).startsWith('\n')
}

/** Whether the newest snapshot has each of these files, as far as there are snapshots. */
export async function isInHistory(vault: string, paths: string[]): Promise<boolean> {
    if (!(await hasOwnHistory(vault))) return true
    const names = new Set(textOf(await must(vault, ['ls-tree', '-r', '-z', '--name-only', 'HEAD'])).split('\0'))
    return paths.every(p => names.has(p) || !statSync(join(vault, p), { throwIfNoEntry: false })?.isFile())
}

/** The commits that anything names but the pins of runs, the newest first. */
async function commits(vault: string): Promise<Commit[]> {
    const r = await must(vault, ['log', `--exclude=${RUN_PINS}*`, '--all', '--reflog', '--topo-order', '-m', '--root', '--raw', '--no-abbrev', '-z', '-B', SAME_NOTE, '-l0', '--format=%x01%H %ct %P'])
    const found: Commit[] = []
    const parts = textOf(r).split('\0')
    for (let i = 0; i < parts.length; i++) {
        const p = parts[i]!.replace(/^\n/, '')
        if (p.startsWith('\x01')) {
            const [sha, at, ...parents] = p.slice(1).trim().split(' ')
            // a merge comes once for each parent
            if (found.at(-1)?.sha !== sha) found.push({ sha: sha!, at: Number(at), parents, changes: [] })
        } else if (p.startsWith(':')) {
            const [, mode, from, to, status] = p.split(' ')
            const first = parts[++i]!
            const renamed = /^[RC]/.test(status!)
            // the commit of a nested repository is no object of this one
            const isFile = mode !== '160000'
            found.at(-1)!.changes.push({ from: from!, to: to!, status: status!, isFile, path: renamed ? parts[++i]! : first, ...(renamed && { was: first }) })
        }
    }
    return found
}

/** What the records of the daemon's runs name of the vault's files. */
async function ofRuns(vault: string): Promise<{ path: string; blob: string; at: number }[]> {
    const daemon = join(vault, '.daemon')
    const dir = runsDir(daemon)
    const out: { path: string; blob: string; at: number }[] = []
    for (const name of existsSync(dir) ? readdirSync(dir) : []) {
        const id = /^([a-z0-9-]+)\.json$/.exec(name)?.[1]
        const run = id ? await readRun(daemon, id) : null
        for (const f of run ? [...run.files, ...run.others, ...(run.undone?.files ?? [])] : [])
            if (f.area === 'vault') for (const e of f.edits) for (const blob of [e.before, e.after]) if (blob) out.push({ path: f.path, blob, at: Date.parse(run!.startedAt) / 1000 })
    }
    return out
}

/** The blobs that are at no path: what no commit names, and what is pinned for a run whose record is gone. */
async function pathless(vault: string, known: Set<string>): Promise<string[]> {
    const loose = textOf(await must(vault, ['fsck', '--unreachable', '--no-progress', '--connectivity-only'])).split('\n').flatMap(l => /^unreachable blob (\S+)/.exec(l)?.[1] ?? [])
    const pins = textOf(await must(vault, ['for-each-ref', '--format=%(objectname)', `${RUN_PINS}*`])).trim()
    const pinned = pins ? textOf(await must(vault, ['rev-list', '--objects', '--no-walk', '--stdin'], { stdin: `${pins}\n` })).split('\n').flatMap(l => /^(\S+) ./.exec(l)?.[1] ?? []) : []
    return [...loose, ...pinned].filter(b => !known.has(b))
}

/** Which of these objects the repository has. */
async function present(vault: string, shas: string[]): Promise<Set<string>> {
    const all = [...new Set(shas)]
    if (all.length === 0) return new Set()
    const said = textOf(await must(vault, ['cat-file', '--batch-check'], { stdin: `${all.join('\n')}\n` })).split('\n')
    return new Set(all.filter((_, i) => !said[i]!.endsWith(' missing')))
}

/** Everything the vault's repository has of every file. What a rename or a new start leaves open is settled for the lines
 *  that `matters` names. Null where there is no repository of the vault's own. */
export async function readHistory(vault: string, matters: (line: Line) => boolean): Promise<History | null> {
    if (!(await hasOwnHistory(vault))) return null
    const all = await commits(vault)
    const linear = isLinear(all)
    const { versions, lines } = followLines(all, linear)
    const index = new Map<string, string>()
    for (const e of textOf(await must(vault, ['ls-files', '-s', '-z'])).split('\0').filter(Boolean)) {
        const [mode, blob] = e.slice(0, e.indexOf('\t')).split(' ')
        if (mode !== '160000') index.set(e.slice(e.indexOf('\t') + 1), blob!)
    }
    const open = lines.flatMap(line => (line.doubt && line.doubt !== 'unsure' && matters(line) ? [{ line, doubt: line.doubt }] : []))
    const texts = await readBlobs(vault, new Set(open.flatMap(({ doubt }) => [doubt.was, doubt.is, ...doubt.others])))
    const settled = new Set(open.filter(({ doubt }) => isSettled(doubt, texts)).map(o => o.line))
    // each line comes after those that are later
    const unsure = new Set<Line>()
    for (const l of lines) if ((l.doubt && !settled.has(l)) || (l.later && unsure.has(l.later))) unsure.add(l)
    const isSure = (line: Line) => line.doubt !== 'unsure' && !unsure.has(line)
    const h: History = { versions, index, commits: all, linear, isSure }
    const known = new Set(versions.map(v => v.blob))
    for (const f of await ofRuns(vault)) if (!known.has(f.blob)) versions.push({ ...f, line: { end: f.path, isAlive: false, doubt: 'unsure' } })
    const there = await present(vault, versions.map(v => v.blob))
    h.versions = versions.filter(v => there.has(v.blob))
    return h
}

/** The versions of the notes `isMine` names that are theirs for sure and no other file's, and what git holds of them. */
export function versionsOf(h: History, isMine: (line: Line) => boolean): { all: Version[]; alone: Set<string> } {
    const mine = (v: Version) => isMine(v.line) && h.isSure(v.line)
    const all = h.versions.filter(mine)
    const others = new Set(h.versions.filter(v => !mine(v)).map(v => v.blob))
    for (const [path, blob] of h.index) if (!isMine({ end: path, isAlive: true })) others.add(blob)
    return { all, alone: new Set(all.map(v => v.blob).filter(b => !others.has(b))) }
}

/** `path` as git reads it in a list, whatever is in it. */
const quoted = (path: string) => `"${path.replace(/["\\]/g, '\\$&').replace(/\n/g, '\\n').replace(/\r/g, '\\r')}"`

/** What git has or would have for each file at `paths` that is on the disk. */
async function blobsAt(vault: string, paths: string[]): Promise<Set<string>> {
    const there = [...new Set(paths)].filter(p => statSync(join(vault, p), { throwIfNoEntry: false })?.isFile())
    if (there.length === 0) return new Set()
    return new Set(textOf(await must(vault, ['hash-object', '--stdin-paths'], { stdin: `${there.map(quoted).join('\n')}\n` })).split('\n').filter(Boolean))
}

/** Write the files at `paths`, as they are on the disk, into the store of what the index has. One that git has anywhere is
 *  not written. */
export async function storeNow(vault: string, paths: string[]): Promise<void> {
    if (paths.length === 0 || !(await hasOwnHistory(vault))) return
    await assertInside(vault)
    const { store, objects } = await openStore(vault)
    await must(vault, ['hash-object', '-w', '--stdin-paths'], { stdin: `${paths.map(quoted).join('\n')}\n`, env: { GIT_OBJECT_DIRECTORY: store, GIT_ALTERNATE_OBJECT_DIRECTORIES: objects } })
}

/** The versions of those notes that are not what is on the disk now, each once with the time it was first made. */
export async function oldVersions(vault: string, h: History, isMine: (line: Line) => boolean): Promise<Version[]> {
    const { all, alone } = versionsOf(h, isMine)
    const current = await blobsAt(vault, all.map(v => v.line.end))
    const byBlob = new Map<string, Version>()
    for (const v of all) {
        const had = byBlob.get(v.blob)
        if (alone.has(v.blob) && !current.has(v.blob) && (!had || (v.at > 0 && (v.at <= had.at || had.at === 0)))) byBlob.set(v.blob, v)
    }
    return [...byBlob.values()]
}

/** Keep the old copies, and close them and what the index has of the notes. A path in `former` was hidden once: what became
 *  of a file that is gone from there stays closed. */
export function closeHistory(vault: string, isHidden: IsTarget, former: ReadonlySet<string> = new Set()): Promise<Set<string>> {
    return withSnapshotTurn(vault, async () => {
        if (!(await hasOwnHistory(vault))) return new Set<string>()
        await assertInside(vault)
        return withGitLock(vault, async () => {
            await finishDrop(vault)
            const h = await readHistory(vault, l => former.has(l.end) && !isHidden(l.end))
            if (!h) return new Set<string>()
            const isGone = (path: string) => !statSync(join(vault, path), { throwIfNoEntry: false })
            const isShut = (path: string) => isHidden(path) || (former.has(path) && isGone(path))
            const names = h.linear ? null : allNames(h.commits, isShut)
            const isClosed = (v: Version) => (names ? names.has(v.path) || isShut(v.path) : isShut(v.line.end) || (former.has(v.line.end) && (!v.line.isAlive || !h.isSure(v.line))))
            const closed = new Set<string>()
            const open = new Set<string>()
            for (const v of h.versions) (isClosed(v) ? closed : open).add(v.blob)
            const now = new Set<string>()
            for (const [path, blob] of h.index) (isShut(path) ? now : open).add(blob)
            for (const b of await pathless(vault, new Set([...closed, ...open, ...now]))) closed.add(b)
            // An agent can write what a commit, the index and a name say of an object that it may not read. So what is
            // closed is opened again only where a file that is not hidden has that very text now.
            const stored = new Set(await inStores(vault))
            const visible = [...h.versions, ...[...h.index].map(([path, blob]) => ({ path, blob }))].filter(v => stored.has(v.blob) && open.has(v.blob) && !isShut(v.path) && !isGone(v.path)).map(v => v.path)
            const onDisk = await blobsAt(vault, visible)
            for (const b of open) if (stored.has(b) && !onDisk.has(b)) open.delete(b)
            for (const b of open) for (const set of [closed, now]) set.delete(b)
            for (const b of now) closed.delete(b)
            for (const b of stored) if (!open.has(b) && !now.has(b)) closed.add(b)
            return closeObjects(vault, closed, now)
        })
    })
}

/** Every name that a file `isShut` names now had in any commit, for a history that no file can be followed through. */
function allNames(all: Commit[], isShut: IsTarget): Set<string> {
    const names = new Set<string>()
    const renames = all.flatMap(c => c.changes.filter(e => e.was !== undefined))
    for (let size = -1; size !== names.size; ) {
        size = names.size
        for (const e of renames) if (isShut(e.path) || names.has(e.path)) names.add(e.was!)
    }
    return names
}

/**
 * Take every version of the notes out of the vault's snapshots, but for what is on the disk now, which the next snapshot
 * holds. Resolves to how many went. Throws, with everything as it was, where {@link whyStays} has a reason.
 */
export function dropHistory(vault: string, isMine: (line: Line) => boolean, message: () => string): Promise<number> {
    return withSnapshotTurn(vault, async snapshot => {
        // what is on the disk is in the index then, and nothing of another note waits to be saved
        await snapshot(message())
        if (!(await hasOwnHistory(vault))) return 0
        await assertInside(vault)
        const went = await withGitLock(vault, async () => {
            await finishDrop(vault)
            const h = await readHistory(vault, isMine)
            if (!h) return 0
            const old = await oldVersions(vault, h, isMine)
            if (old.length === 0) return 0
            const stays = await whyStays(vault)
            if (stays || !h.linear) throw createError('CONFLICT', stays ?? 'the snapshots are in more than one line', 409)
            const { all, alone } = versionsOf(h, isMine)
            const now = new Set(h.index.values())
            const gone = new Set([...alone].filter(b => !now.has(b)))
            const out = new Map<string, Set<string>>()
            for (const v of all) if (v.commit) out.set(v.commit, (out.get(v.commit) ?? new Set()).add(v.path))
            const left = await rewrite(vault, (sha, path, blob) => (blob && out.get(sha)?.has(path) ? null : blob), gone, onlyThese(h.commits, out))
            return old.filter(v => gone.has(v.blob) && !left.has(v.blob)).length
        })
        // the note as it is now is in the index and in no commit until this one
        if (went > 0) await snapshot(message())
        return went
    })
}

/** Whether a file that an old snapshot has and the new one has not was the note's at that time. Asked from the first
 *  snapshot to the last. */
function onlyThese(all: Commit[], out: Map<string, Set<string>>) {
    const mine = new Set<string>()
    let i = all.length
    return (sha: string, path: string, was: string, is: string): boolean => {
        while (i > 0 && all[i]?.sha !== sha) {
            const c = all[--i]!
            for (const e of c.changes) if (e.status.startsWith('R')) mine.delete(e.was!)
            for (const e of c.changes) {
                if (!NONE.test(e.to) && out.get(c.sha)?.has(e.path)) mine.add(e.path)
                else mine.delete(e.path)
            }
        }
        return !NONE.test(was) && NONE.test(is) && mine.has(path)
    }
}
