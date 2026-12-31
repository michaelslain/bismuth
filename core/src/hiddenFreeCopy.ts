// core/src/hiddenFreeCopy.ts
// A copy of a vault without its hidden notes, for an agent that asks for a git worktree to work in: a worktree would
// check out every committed note. The copy is in a temp folder that the session's shell and file tools may write, and
// holds no git history. What an agent changes in it stays there until it is copied back. Since an agent may change a
// copy and the folder around it, nothing there says what a copy is or of which vault: a record in the machine folder
// does, and a removal looks at what is there first and follows no link.
import { randomUUID } from 'node:crypto'
import { constants, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmdirSync, rmSync, unlinkSync, writeFileSync, type BigIntStats } from 'node:fs'
import { chmod, copyFile, lstat, mkdir, readdir, rmdir, symlink } from 'node:fs/promises'
import { tmpdir, userInfo } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { writeFileAtomicSync } from './atomicWrite'
import { bismuthHome, vaultCacheKey } from './bismuthHome'
import { pidAlive } from './daemonState'
import { AppError } from './error'
import { toPosix } from './posixPath'
import { standIn, whereStood } from './standIn'
import { sleepSync } from './tmpFile'
import {
    AGENT_PROTECTED_PATHS, absDenyPaths, bothSpellings, buildDenyPaths, closedPlaces, holdsHiddenOfOthers, isDeniedPath, normalizeForCompare,
    realOr, unseenForms, type DenyEntry, type VisibilityChannel,
} from './visibility'

/** Told to an agent that works in a copy. */
export const COPY_NOTE =
    'You work in a copy of the vault, not in a git checkout: it has no `.git`, so git commands do not work in it. ' +
    'What you change stays in this folder until someone copies it back into the vault.'

/** Left out wherever they are: git history, what Bismuth records about the vault, its trash and its settings, which name
 *  the hidden folders. */
const LEFT_OUT = new Set(['.git', '.daemon', '.trash', '.settings', 'settings.yaml'])
const isLeftOut = (rel: string): boolean => {
    const names = rel.split(sep)
    return names.some(n => LEFT_OUT.has(n)) || names.some((n, i) => n === 'worktrees' && names[i - 1] === '.claude')
}

const CHANNELS = ['chat', 'daemon'] as const

/** How many files are copied at a time. */
const POOL = 16

const isWithin = (path: string, folder: string, by = sep) => path === folder || path.startsWith(folder.endsWith(by) ? folder : folder + by)

/** Holds every copy of this person, in the temp folder that all their programs share. */
export const copiesRoot = (): string => join(realOr(tmpdir()), `bismuth-copies-${userInfo().uid}`)

/** The folder that holds the copies of the vault at `vault` for one channel. One for each vault and each channel: a copy
 *  made for a chat holds the chat-only notes of its vault, so its daemon and the sessions of other vaults close it. */
export function copiesFolder(channel: VisibilityChannel, vault: string): string {
    const real = realOr(resolve(vault))
    // one vault has one folder, in whatever case its path was typed
    const id = process.platform === 'linux' ? real : normalizeForCompare(real)
    return join(copiesRoot(), `${channel}-${vaultCacheKey(id).slice(0, 16)}`)
}

/** The copies folder as a path from `root` with `/` between its parts, for a folder that holds it, such as a vault around the
 *  temp folder. What is in it are second copies of notes, of this vault or of another, so nothing there is a note of `root`.
 *  Undefined for a folder that does not hold it, one in it included. */
export function copiesWithin(root: string): string | undefined {
    const [top, copies] = [realOr(resolve(root)), copiesRoot()]
    return copies !== top && isWithin(copies, top) ? toPosix(relative(top, copies)) : undefined
}

/** Where an earlier build put the copies of every vault for one channel. */
const sharedFolder = (channel: VisibilityChannel): string => join(copiesRoot(), channel)

/** The folders of the copies of the vault at `vault` for both channels, for a session of another one to close. They are
 *  made if they are not there, since a sandbox shuts only what is. */
export function copiesOf(vault: string): string[] {
    for (const channel of CHANNELS) readyCopiesFolders(channel, vault)
    return CHANNELS.map(channel => copiesFolder(channel, vault))
}

/** Tells a place right in the copies folder that is of none of `vaults`. */
export function strayCheck(vaults: string[]): (path: string) => boolean {
    const root = copiesRoot()
    const known = new Set([asideFolder(), ...vaults.flatMap(v => CHANNELS.map(channel => copiesFolder(channel, v)))])
    const isRoot = copiesRootCheck()
    return path => isRoot(dirname(path)) && !known.has(join(root, basename(path)))
}

/** Tells the copies folder by each of its spellings. */
function copiesRootCheck(): (path: string) => boolean {
    const root = copiesRoot()
    const seen = new Map([[root, true]])
    return path => {
        if (basename(path) !== basename(root)) return false
        const is = seen.get(path) ?? realOr(path) === root
        seen.set(path, is)
        return is
    }
}

/** Whether something is in `folder`, or that cannot be told. */
function holdsAny(folder: string): boolean {
    try {
        return readdirSync(folder).length > 0
    } catch (e) {
        return (e as NodeJS.ErrnoException).code !== 'ENOENT'
    }
}

/**
 * The folders of copies that are of none of `vaults`: those of a vault from before it was renamed, moved or taken off the
 * list, and of an earlier build. No session works there, and nothing tells what they hold, so each session that starts
 * closes them.
 *
 * One with nothing in it is left out, so that the folders of vaults long gone take no room for rules. A stray that comes, or
 * gets a copy, while a session runs is no reason to start that again: where its vault hid something the folder is closed
 * already ({@link copiesOf}), and where the vault is not on the list its notes are as open as the copy.
 */
export function strayCopies(vaults: string[]): string[] {
    const isStray = strayCheck(vaults)
    const shared = CHANNELS.map(sharedFolder)
    try {
        return readdirSync(copiesRoot()).map(name => join(copiesRoot(), name)).filter(p => isStray(p) && (shared.includes(p) || holdsAny(p))).sort()
    } catch {
        return []
    }
}

/** The folders of copies that a session of the vault at `vault` itself closes, where the others of this computer are
 *  `others`: the strays, and for a daemon session those of the chats of the vault. */
export function copiesShutTo(channel: VisibilityChannel, vault: string, others: string[] = []): string[] {
    if (channel === 'daemon') readyCopiesFolders('chat', vault)
    return [...(channel === 'daemon' ? [copiesFolder('chat', vault)] : []), ...strayCopies([vault, ...others])]
}

/** Whether the real place `real` is in the copies, and not in one that a session of one of `vaults` may open. */
export function isShutCopy(real: string, channel: VisibilityChannel, vaults: string[]): boolean {
    const isIn = (folder: string) => isWithin(normalizeForCompare(real), normalizeForCompare(folder), '/')
    const open = channel === 'chat' ? CHANNELS : (['daemon'] as const)
    return isIn(copiesRoot()) && !vaults.some(v => open.some(c => isIn(copiesFolder(c, v))))
}

/** Whether the folder at the real place `real` is around a copy that {@link isShutCopy} shuts. */
export function hasShutCopy(real: string, channel: VisibilityChannel, vaults: string[]): boolean {
    if (!isWithin(normalizeForCompare(copiesRoot()), normalizeForCompare(real), '/')) return false
    try {
        const folders = readdirSync(copiesRoot()).map(name => join(copiesRoot(), name))
        return folders.some(folder => isShutCopy(folder, channel, vaults) && holdsAny(folder))
    } catch (e) {
        return (e as NodeJS.ErrnoException).code !== 'ENOENT'
    }
}

/** {@link copiesFolder}, made and seen to be the person's own: on Linux the temp folder is shared, and another user may
 *  have put a link or a folder in its place. None when it is not, so that a sandbox opens nothing for it. */
export function readyCopiesFolders(channel: VisibilityChannel, vault: string): string[] {
    const folder = copiesFolder(channel, vault)
    try {
        mkdirSync(folder, { recursive: true, mode: 0o700 })
        return [dirname(folder), folder].every(isOwnFolder) ? [folder] : []
    } catch {
        return []
    }
}

/** What is at `path` itself, or undefined where nothing is. Throws where that cannot be told. */
function lstatAt(path: string) {
    try {
        return lstatSync(path)
    } catch (e) {
        if (['ENOENT', 'ENOTDIR', 'ENAMETOOLONG', 'ELOOP'].includes((e as NodeJS.ErrnoException).code ?? '')) return undefined
        throw e
    }
}

/** Whether `path` is a folder itself, not a link to one, and this user's. */
function isOwnFolder(path: string): boolean {
    const stat = lstatAt(path)
    return !!stat?.isDirectory() && (process.platform === 'win32' || stat.uid === userInfo().uid)
}

/** Whether the folders that hold `copy` are this user's own, and no links. */
const isInOwnFolders = (copy: string): boolean => [dirname(dirname(copy)), dirname(copy)].every(isOwnFolder)

/** Whether `copy` is a folder of this user, itself and not through a link. */
const isSoundCopy = (copy: string): boolean => isInOwnFolders(copy) && isOwnFolder(copy)

/** Where a copy of either channel is while something in it is removed. No session reads there. */
export const asideFolder = (): string => join(copiesRoot(), 'aside')

/** {@link asideFolder}, made if it is not there: a sandbox shuts only what is. */
export function readyAsideFolder(): string {
    try {
        mkdirSync(asideFolder(), { recursive: true, mode: 0o700 })
    } catch {
        // another user of a shared temp folder may hold that name, and then no copy is put there either
    }
    return asideFolder()
}

/** A new folder in {@link asideFolder}. */
function asideRoom(): string {
    const folder = asideFolder()
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    if (![dirname(folder), folder].every(isOwnFolder)) throw new Error(`${folder} is no folder of this user`)
    return mkdtempSync(join(folder, 'held-'))
}

/** `work` with a path in a new folder beside the copies folders, which no sandboxed shell may write; the folder goes
 *  afterwards with all it holds. A copy moved there is out of a script's reach while something in it is removed. */
function aside(work: (at: string) => void): void {
    const room = asideRoom()
    try {
        work(join(room, 'copy'))
    } finally {
        rmSync(room, { recursive: true, force: true })
    }
}

/** Removes the copy at `copy`, or the link that took its place. Anything else stays. True when nothing is left there. */
function removeCopy(copy: string): boolean {
    const is = lstatAt(copy)
    if (!is) return true
    if (!isInOwnFolders(copy)) return false
    if (is.isSymbolicLink()) unlinkSync(copy)
    else if (!isSoundCopy(copy)) return false
    else
        aside(at => {
            try {
                copySeams.moveAside(copy, at)
            } catch {
                // Windows does not move a folder that a program works in
                rmSync(copy, { recursive: true, force: true })
            }
        })
    return true
}

/** Where Bismuth keeps which copy is of which vault: a file for each copy, in a folder for each channel. It is in the
 *  machine folder, where an agent cannot write. */
export const copyRecordsDir = (): string => bismuthHome('copies')

/** `aside`: the folder the copy was moved to for a removal that did not end yet. */
type CopyRecord = { copy: string; vault: string; aside?: string }

const recordFile = (channel: VisibilityChannel, copy: string) => join(copyRecordsDir(), channel, basename(copy))

function writeRecord(channel: VisibilityChannel, record: CopyRecord): void {
    const file = recordFile(channel, record.copy)
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    writeFileAtomicSync(file, JSON.stringify(record), { mode: 0o600 })
}

/** The start of a record's name while a process works on its copy, with the process id. */
const CLAIM = /^\.busy-(\d+)-/

/** The records of the copies for `channel` by name, those another process works on included. */
const recordNames = (channel: VisibilityChannel): string[] =>
    Array.from(new Set(listIn(join(copyRecordsDir(), channel)).map(name => name.replace(CLAIM, '')).filter(name => !name.startsWith('.'))))

const listIn = (folder: string): string[] => (existsSync(folder) ? readdirSync(folder) : [])

/** How long a process waits for another one that works on the same copy. */
const CLAIM_WAIT_MS = 5000

/** After this long a claim is one left over, whatever program has that process id now. */
const CLAIM_AGE_MS = 120_000

/** Whether the claim at `file` was made long ago: a rename changes the ctime. */
const isOldClaim = (file: string): boolean => Date.now() - (lstatAt(file)?.ctimeMs ?? Date.now()) > CLAIM_AGE_MS

/** Takes the record of the copy called `name` for this process alone, by a rename, so that no two work on one copy: the
 *  file to give to {@link release} or to remove with the copy. Waits for a process that has it, and takes over from one
 *  that ended. Undefined where there is no record. */
function claim(channel: VisibilityChannel, name: string): string | undefined {
    const folder = join(copyRecordsDir(), channel)
    const mine = join(folder, `.busy-${process.pid}-${name}`)
    const take = (from: string): boolean => {
        try {
            renameSync(join(folder, from), mine)
            return true
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false
            throw e
        }
    }
    let missing = 0
    for (const end = Date.now() + CLAIM_WAIT_MS; Date.now() < end; sleepSync(10)) {
        if (take(name)) return mine
        const held = listIn(folder).find(n => CLAIM.test(n) && n.replace(CLAIM, '') === name)
        const pid = Number(held?.match(CLAIM)?.[1])
        if (held && (pid === process.pid || !pidAlive(pid) || isOldClaim(join(folder, held))) && take(held)) return mine
        // a second look, for one that was given back between the two
        missing = held ? 0 : missing + 1
        if (missing > 1) return undefined
    }
    throw new Error(`another process works on the copy ${name} for too long`)
}

const release = (channel: VisibilityChannel, held: string): void => renameSync(held, join(copyRecordsDir(), channel, basename(held).replace(CLAIM, '')))

/** What a record says, or undefined for one that is no record. Throws where it cannot be read. */
function recordIn(file: string, name: string): CopyRecord | undefined {
    const text = readFileSync(file, 'utf8')
    try {
        const { copy, vault, aside: room } = JSON.parse(text) as CopyRecord
        return typeof copy === 'string' && typeof vault === 'string' && basename(copy) === name
            ? { copy, vault, ...(typeof room === 'string' && dirname(room) === asideFolder() && { aside: room }) }
            : undefined
    } catch {
        return undefined
    }
}

/** The vault that the record called `name` is of, also while a process has it. Undefined where that cannot be told now. */
function vaultOf(channel: VisibilityChannel, name: string): string | undefined {
    const folder = join(copyRecordsDir(), channel)
    for (const file of [name, ...listIn(folder).filter(n => CLAIM.test(n) && n.replace(CLAIM, '') === name)]) {
        try {
            return recordIn(join(folder, file), name)?.vault
        } catch {
            // moved meanwhile, or not to be read: the claim tells which
        }
    }
    return undefined
}

/** Every copy this process made, by its path, with its channel. */
const made = new Map<string, VisibilityChannel>()

/** Whether `path` is, or is in, a copy this process made. */
export const isInCopy = (path: string): boolean => [...made.keys()].some(copy => isWithin(path, copy))

/** Whether `path` is hidden by `entries`, or is or holds something they hide. */
function hiddenBy(entries: DenyEntry[], vault: string): { denied: (path: string) => boolean; holds: (path: string) => boolean } {
    const unhidden = new Set(AGENT_PROTECTED_PATHS.flatMap(p => bothSpellings(join(vault, p))).map(p => normalizeForCompare(p)))
    const closed = closedPlaces(entries, vault).map(p => normalizeForCompare(p)).filter(p => !unhidden.has(p))
    const named = [...absDenyPaths(entries), ...unseenForms(entries)].map(p => normalizeForCompare(p))
    const denied = (path: string) => isDeniedPath(entries, path) || closed.some(p => isWithin(normalizeForCompare(path), p))
    const holds = (path: string) => {
        const at = normalizeForCompare(path)
        return denied(path) || named.some(p => isWithin(p, at)) || holdsHiddenOfOthers(entries, path)
    }
    return { denied, holds }
}

/** `work` on each of `items`, {@link POOL} at a time. Ends only when no work runs any more, also where one fails. */
async function pooled<T>(items: T[], work: (item: T) => Promise<void>): Promise<void> {
    let next = 0
    const done = await Promise.allSettled(Array.from({ length: Math.min(POOL, items.length) }, async () => {
        while (next < items.length) await work(items[next++]!)
    }))
    const failure = done.find(d => d.status === 'rejected')
    if (failure) throw failure.reason
}

/** What `work` gives, or undefined where what it reads went away meanwhile. */
const unlessGone = <T>(work: Promise<T>): Promise<T | undefined> =>
    work.catch((e: NodeJS.ErrnoException) => {
        if (e.code !== 'ENOENT') throw e
        return undefined
    })

type Hidden = ReturnType<typeof hiddenBy>
type CopyPauses = { listed?: () => void | Promise<void>; copied?: () => void | Promise<void> }

/**
 * A copy of the vault at `vaultRoot` without what `entries` hide, nor what `channel` may not read now: a note hidden
 * since the session started is left out too, also one hidden while the files were copied. A link is made again only
 * where it leads to nothing hidden. Returns the folder of the copy, made in {@link asideFolder}: a script that could
 * change it meanwhile would choose where the files go. `listed` runs once the vault is listed, `copied` between the
 * copy and the second check.
 */
export async function makeHiddenFreeCopy(vaultRoot: string, entries: DenyEntry[], channel: VisibilityChannel, pauses: CopyPauses = {}): Promise<string> {
    const vault = realpathSync(vaultRoot)
    const hiddenNow = async () => {
        const fresh = hiddenBy(await buildDenyPaths(vault, channel), vault)
        const session = hiddenBy(entries, vault)
        return { denied: (p: string) => session.denied(p) || fresh.denied(p), holds: (p: string) => session.holds(p) || fresh.holds(p) }
    }
    const before = await hiddenNow()
    const [base] = readyCopiesFolders(channel, vault)
    if (!base) throw new AppError('EACCES', `${copiesFolder(channel, vault)} is not a folder of this user, so no copy was made`, 403)
    const copy = join(base, `${basename(vault).replace(/[^\w-]+/g, '-')}-${randomUUID()}`)
    const room = asideRoom()
    try {
        const at = join(room, 'copy')
        mkdirSync(at, { mode: 0o700 })
        await fillCopy(vault, at, before, hiddenNow, pauses)
        made.set(copy, channel)
        renameSync(at, copy)
        writeRecord(channel, { copy, vault })
        // what was hidden before the record told anyone of the copy
        dropFromCopies(vault, await buildDenyPaths(vault, channel), channel)
        if (!made.has(copy) || !isSoundCopy(copy)) throw new Error(`the copy at ${copy} could not be kept free of hidden notes`)
    } catch (e) {
        try {
            removeHiddenFreeCopy(copy)
        } catch (left) {
            console.error(`[visibility] the half-made copy at ${copy} could not be removed: ${left instanceof Error ? left.message : String(left)}`)
        }
        throw e
    } finally {
        rmSync(room, { recursive: true, force: true })
    }
    return copy
}

/** Puts into the empty folder `copy` what {@link makeHiddenFreeCopy} says a copy of `vault` holds. */
async function fillCopy(vault: string, copy: string, before: Hidden, hiddenNow: () => Promise<Hidden>, { listed, copied }: CopyPauses): Promise<void> {
    const files: { rel: string; was: BigIntStats }[] = []
    const links: string[] = []
    const emptied: string[] = []
    const walk = async (rel: string): Promise<void> => {
        const from = join(vault, rel)
        let left = false
        const reading = readdir(from, { withFileTypes: true })
        const found = rel ? await unlessGone(reading) : await reading
        if (!found) return void emptied.push(rel)
        for (const e of found) {
            const sub = rel ? join(rel, e.name) : e.name
            const path = join(vault, sub)
            if (isWithin(path, copiesRoot())) continue
            if (isLeftOut(sub) || (!e.isSymbolicLink() && before.denied(path))) left = true
            else if (e.isSymbolicLink()) links.push(sub)
            else if (e.isDirectory()) {
                await mkdir(join(copy, sub))
                await walk(sub)
            } else if (e.isFile()) {
                const was = await unlessGone(lstat(path, { bigint: true }))
                if (was) files.push({ rel: sub, was })
            }
        }
        // a folder that only held what is left out would still name it
        if (left && rel) emptied.push(rel)
    }
    await walk('')
    await listed?.()

    const copyOne = async (rel: string) => {
        await copyFile(join(vault, rel), join(copy, rel), constants.COPYFILE_FICLONE)
        // an agent works on its copy, whatever the mode of the file in the vault
        if (process.platform !== 'win32') await chmod(join(copy, rel), (Number((await lstat(join(copy, rel))).mode) | 0o200) & 0o777)
    }
    await pooled(files, async ({ rel }) => void (await unlessGone(copyOne(rel))))
    await copied?.()

    const after = await hiddenNow()
    const drop = (rel: string) => rmSync(join(copy, rel), { force: true })
    await pooled(files, async ({ rel, was }) => {
        const path = join(vault, rel)
        const is = await lstat(path, { bigint: true }).catch(() => undefined)
        // another file under the same name may have been copied: a link to a hidden note, moved there meanwhile
        if (after.denied(path) || !is?.isFile() || is.ino !== was.ino) drop(rel)
    })

    for (const rel of links) {
        const path = join(vault, rel)
        let real: string
        try {
            real = realpathSync(path)
        } catch {
            continue
        }
        if (after.holds(real) || isWithin(vault, real)) continue
        const inside = isWithin(real, vault) ? relative(vault, real) : undefined
        if (inside !== undefined && isLeftOut(inside)) continue
        // one that leads into the vault leads to the same place in the copy
        const to = inside === undefined ? real : relative(dirname(join(copy, rel)), join(copy, inside)) || '.'
        await symlink(to, join(copy, rel))
    }

    for (const rel of emptied.sort((a, b) => b.length - a.length)) await rmdir(join(copy, rel)).catch(() => {})
}

/** Deletes a copy this process made, and nothing else: a link in it goes, and what it leads to stays. Where a link took
 *  the copy's place, the link goes. False for any other folder. */
export function removeHiddenFreeCopy(path: string): boolean {
    const copy = resolve(path)
    const channel = made.get(copy)
    if (!channel) return false
    const held = claim(channel, basename(copy))
    let isHandled = false
    try {
        const gone = removeCopy(copy)
        const room = held && recordIn(held, basename(copy))?.aside
        if (room) rmSync(room, { recursive: true, force: true })
        isHandled = true
        made.delete(copy)
        return gone
    } finally {
        if (held && isHandled) rmSync(held, { force: true })
        else if (held) release(channel, held)
    }
}

/** Removes `rel` from the copy at `at`, both in `room`. A script that works in the copy still can swap a folder in it for
 *  a link at any moment, so each folder on the way is moved into `room` first, where no script gets at its name, and is
 *  looked at there. Stops at a link: what is behind it is the person's own. */
function takeOne(room: string, at: string, rel: string): void {
    const names = rel.split(sep)
    const moved: { from: string; to: string }[] = []
    let folder = at
    for (const [n, name] of names.entries()) {
        const step = { from: join(folder, name), to: join(room, `part-${n}`) }
        if (!lstatAt(step.from)) break
        renameSync(step.from, step.to)
        if (n === names.length - 1) rmSync(step.to, { recursive: true, force: true })
        else {
            moved.push(step)
            if (!isOwnFolder(step.to)) {
                // one out of the vault leads to what is hidden by now, and a copy made now would not have it
                if (lstatSync(step.to).isSymbolicLink() && isAbsolute(readlinkSync(step.to))) {
                    unlinkSync(step.to)
                    moved.pop()
                }
                break
            }
            folder = step.to
        }
    }
    for (const { from, to } of moved.reverse()) putBack(room, to, from)
}

/** The name of what a script made in the place of a folder while that was away, in the folder once it is back. */
const MEANWHILE = 'made-meanwhile'

/** Moves `from`, in `room`, back to `to`. What a script made there meanwhile goes into it as {@link MEANWHILE}. */
function putBack(room: string, from: string, to: string): void {
    for (let tries = 0; ; tries++) {
        try {
            return renameSync(from, to)
        } catch (e) {
            if (tries === 200 || !lstatAt(to)) throw e
            // a link that comes back holds nothing: what is there now is newer
            if (!isOwnFolder(from)) return rmSync(from, { force: true })
            const late = join(room, `late-${randomUUID()}`)
            try {
                renameSync(to, late)
            } catch (gone) {
                if ((gone as NodeJS.ErrnoException).code === 'ENOENT') continue
                throw gone
            }
            if (lstatSync(late).isSymbolicLink()) unlinkSync(late)
            // `from` is in the room, so no script puts a link in its place
            else renameSync(late, join(from, `${MEANWHILE}-${randomUUID().slice(0, 8)}`))
        }
    }
}

/** Whether `rel` leads to something in the copy at `at` or through a link of it. True where that cannot be told. */
const mayHold = (at: string, rel: string): boolean => {
    try {
        return lstatAt(join(at, rel)) !== undefined
    } catch {
        return true
    }
}

/** Whether the copy at `at` itself has something at `rel`, not through a link in it. */
const holdsOwn = (at: string, rel: string): boolean => {
    const path = join(at, rel)
    if (!lstatAt(path)) return false
    try {
        return realpathSync(dirname(path)) === join(realpathSync(at), dirname(rel))
    } catch {
        return true
    }
}

/** The path that is being taken out, kept in the room for a process that has to finish it. */
const TAKING = 'taking'

/** Puts back the folders that a process which ended had on their way out ({@link takeOne}). */
function finishOne(room: string, at: string): void {
    const note = join(room, TAKING)
    if (!lstatAt(note)) return
    const names = readFileSync(note, 'utf8').split(sep)
    const part = (n: number) => (n < 0 ? at : join(room, `part-${n}`))
    for (let n = names.length - 1; n >= 0; n--) if (lstatAt(part(n))) putBack(room, part(n), join(part(n - 1), names[n]!))
}

/** The folder that holds the copy of `record`, where a removal did not end. */
const heldIn = (record: CopyRecord): string | undefined => (record.aside && lstatAt(join(record.aside, 'copy')) ? record.aside : undefined)

/** What Windows answers to a rename of a folder that a program works in. Another system moves one all the same: there an
 *  agent that takes a right away brings such an answer about. */
const IN_USE = new Set(['EPERM', 'EACCES', 'EBUSY'])

/** For tests: how a copy is moved out of reach, on which system, and a moment after a folder in it was emptied. */
export const copySeams = { moveAside: (from: string, to: string): void => renameSync(from, to), platform: process.platform, emptied: (_folder: string): void => {} }

/** Runs `work` in the folder `dir` of the folder `parent`, with this process standing there, so that no script puts another
 *  in its place meanwhile. Throws where it is another by then, such as one that a link leads to. */
function inFolder(dir: string, parent: string, work: (here: string) => void): void {
    const isThere = standIn(dir, here => {
        if (normalizeForCompare(here) !== normalizeForCompare(join(parent, basename(dir)))) return false
        work(here)
        return true
    })
    if (!isThere) throw new Error(`${join(parent, basename(dir))} is no folder of the copy`)
}

/** Removes what is called `name` in the folder `here`, where this process stands. A link goes, and what it leads to stays. */
function removeHere(name: string, here: string): void {
    const is = lstatAt(name)
    if (!is) return
    if (!is.isDirectory()) return unlinkSync(name)
    inFolder(name, here, at => {
        for (const inner of readdirSync('.')) removeHere(inner, at)
        copySeams.emptied(at)
    })
    // the way back went by path, which a script may lead elsewhere meanwhile. From here on it is this folder that is stood in
    if (normalizeForCompare(whereStood()) !== normalizeForCompare(here)) throw new Error(`${here} was exchanged for another folder`)
    rmdirSync(name)
}

/** Removes each of `hidden` from a copy that stays where it is, since a program works in it. Goes no further than a link,
 *  as {@link takeOne}. Throws where one of them is left. */
function clearInPlace(copy: string, hidden: string[]): void {
    const down = (here: string, [name, ...rest]: string[]): void => {
        const is = name === undefined ? undefined : lstatAt(name)
        if (!is) return
        if (rest.length === 0) removeHere(name!, here)
        else if (is.isDirectory()) inFolder(name!, here, at => down(at, rest))
        else if (is.isSymbolicLink() && isAbsolute(readlinkSync(name!))) unlinkSync(name!)
    }
    const parent = realpathSync.native(dirname(copy))
    for (const rel of hidden) if (mayHold(copy, rel)) inFolder(copy, parent, here => down(here, rel.split(sep)))
    if (hidden.some(rel => holdsOwn(copy, rel))) throw new Error('a script puts back what is hidden')
}

/** Removes from the copy of `record` each of `hidden`, paths in it, with the copy moved to a folder in
 *  {@link asideFolder} that `save` first puts on the record. Where that does not end, the copy stays there with all
 *  that was done in it, out of every session's reach, and the next call goes on with it. One that cannot be moved is
 *  cleared where it is. */
function takeOut(record: CopyRecord, hidden: string[], save: (record: CopyRecord) => void): void {
    const { copy, vault } = record
    const before = heldIn(record)
    const room = before ?? asideRoom()
    const at = join(room, 'copy')
    const end = () => {
        try {
            rmSync(room, { recursive: true, force: true })
            save({ copy, vault })
        } catch {
            // a record that names a room with no copy in it reads as one with none
        }
    }
    try {
        save({ copy, vault, aside: room })
        if (!lstatAt(at)) copySeams.moveAside(copy, at)
    } catch (e) {
        // one that is there already holds the copy
        if (before) throw e
        end()
        if (copySeams.platform !== 'win32' || !IN_USE.has((e as NodeJS.ErrnoException).code ?? '')) throw e
        return clearInPlace(copy, hidden)
    }
    // a link that took the copy's place after it was looked at
    if (!isOwnFolder(at)) {
        end()
        throw new Error('it is no folder of this user')
    }
    finishOne(room, at)
    for (const rel of hidden) {
        if (!mayHold(at, rel)) continue
        writeFileSync(join(room, TAKING), rel)
        takeOne(room, at, rel)
    }
    if (hidden.some(rel => holdsOwn(at, rel))) throw new Error('a script puts back what is hidden')
    putBack(room, at, copy)
    end()
}

/** Takes out of every copy of this vault, made by this process or an earlier one, what `entries` hide: a note that was
 *  hidden after a copy was made would still be read there. Throws where a copy keeps one. */
export function dropFromCopies(vaultRoot: string, entries: DenyEntry[], channel: VisibilityChannel): void {
    // a vault that is not there has no copy to keep up
    if (!existsSync(vaultRoot)) return
    const vault = realpathSync(vaultRoot)
    const places = [copiesFolder(channel, vault), sharedFolder(channel)]
    const hidden = [...absDenyPaths(entries), ...unseenForms(entries)].filter(p => isWithin(p, vault) && p !== vault).map(p => relative(vault, p))
    const kept: unknown[] = []
    for (const name of recordNames(channel)) {
        let copy = join(places[0]!, name)
        const failed = (what: string, e: unknown) => {
            console.error(`[visibility] a copy at ${copy} could not be ${what}: ${e instanceof Error ? e.message : String(e)}`)
        }
        let held: string | undefined
        try {
            // one of another vault is not waited for
            const owner = vaultOf(channel, name)
            if (owner !== undefined && owner !== vault) continue
            held = claim(channel, name)
            if (!held) continue
            const record = recordIn(held, name)
            // one in another temp folder is for a process that has that one
            if (record?.vault !== vault || !places.includes(dirname(record.copy))) continue
            copy = record.copy
            try {
                const isHeld = heldIn(record) !== undefined
                if (isHeld || isSoundCopy(copy)) {
                    const file = held
                    if (isHeld || hidden.some(rel => mayHold(copy, rel))) takeOut(record, hidden, r => writeFileAtomicSync(file, JSON.stringify(r), { mode: 0o600 }))
                    continue
                }
            } catch (e) {
                failed('cleared of hidden notes', e)
                const room = heldIn(recordIn(held, name) ?? record)
                if (room) {
                    console.error(`[visibility] that copy is kept in ${room}, where no session reads it`)
                    // what a script made in its place since is a copy of nothing
                    if (!isSoundCopy(copy) || !hidden.some(rel => holdsOwn(copy, rel))) continue
                    removeCopy(copy)
                    continue
                }
            }
            removeCopy(copy)
            made.delete(copy)
            rmSync(held, { force: true })
            held = undefined
        } catch (e) {
            // the record stays, for the next time
            failed('removed', e)
            // with no claim another process has the copy elsewhere, and may put it back as it was
            if (!held || (isSoundCopy(copy) && hidden.some(rel => holdsOwn(copy, rel)))) kept.push(e)
        } finally {
            if (held) release(channel, held)
        }
    }
    // a session that starts now would read what is hidden there
    if (kept.length) throw kept[0]
}

/** {@link dropFromCopies} for a session of `channel` that starts now, in every copy that one may read: a chat opens those of
 *  the daemon as well. The folders of copies that still hold a hidden note, for the session to close: a note that stays in
 *  one is no reason to start none. */
export function dropFromSessionCopies(vaultRoot: string, entries: DenyEntry[], channel: VisibilityChannel): string[] {
    return (channel === 'chat' ? CHANNELS : (['daemon'] as const)).flatMap(of => {
        try {
            dropFromCopies(vaultRoot, entries, of)
            return []
        } catch {
            // said where it failed
            return [copiesFolder(of, vaultRoot)]
        }
    })
}
