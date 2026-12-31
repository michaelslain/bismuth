// Two object stores beside a repository's own, for blobs that hold the text of hidden notes. git reads both as its own
// (`objects/info/alternates`), so no commit changes and the person reads every version as before, while a sandbox can close
// them and leave the rest of the history open.
//
// `bismuth-old` is closed as a folder. `bismuth-now` has the version the index names, and each file in it is closed by
// itself: `git commit` asks whether that object is there, and refuses to make a tree when it is not. For the same reason
// both hold single object files and never packs, since git opens a pack to tell what is in it.
import { createHash } from 'node:crypto'
import { type Dirent, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { inflateSync } from 'node:zlib'
import { writeFileAtomicSync } from '../atomicWrite'
import { readPlainSync } from '@bismuth/memory'
import { snapshotsLeaveFolder } from '../backup'
import { vaultCacheKey } from '../bismuthHome'
import { pidAlive } from '../daemonState'
import { createError } from '../error'
import { NOW_STORE, OLD_STORE, oldCopiesFolder } from './places'
import { gitRaw, type GitResult } from '../daemonRuns/store'

const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/
/** How many objects one call takes: what they hold passes through memory. */
const BATCH = 200
const LONG_MS = 600_000
/** An object is on the disk before the one it replaces goes. */
export const SYNCED = ['-c', 'core.fsync=loose-object,pack,pack-metadata,reference', '-c', 'core.fsyncMethod=fsync']

export const textOf = (r: GitResult): string => new TextDecoder().decode(r.out)

/** A git call that has to work. */
export async function must(dir: string, args: string[], opts: Parameters<typeof gitRaw>[2] = {}): Promise<GitResult> {
    const r = await gitRaw(dir, args, { timeoutMs: LONG_MS, ...opts })
    if (r.code !== 0) throw new Error(`git ${args.find(a => !a.startsWith('-') && !a.includes('=')) ?? args[0]} failed`)
    return r
}

/** The folder with the objects of the repository at `dir`, and the git folder it is in. */
export async function objectFolder(dir: string): Promise<{ git: string; objects: string }> {
    const git = resolve(dir, textOf(await must(dir, ['rev-parse', '--git-common-dir'])).trim())
    return { git, objects: join(git, 'objects') }
}

const fileIn = (store: string, sha: string) => join(store, sha.slice(0, 2), sha.slice(2))

/** The objects that are single files in `store`. */
export function looseIn(store: string): string[] {
    const list = (at: string, isKind: (d: Dirent) => boolean) => {
        try {
            return readdirSync(at, { withFileTypes: true }).filter(isKind).map(d => d.name)
        } catch (e) {
            // nothing there, or a file in the place of the folder
            if (['ENOENT', 'ENOTDIR'].includes((e as { code?: string }).code ?? '')) return []
            throw e
        }
    }
    // a link may lead to what another repository has closed
    const folders = list(store, d => d.isDirectory()).filter(d => /^[0-9a-f]{2}$/.test(d))
    return folders.flatMap(d => list(join(store, d), f => f.isFile()).map(f => d + f)).filter(s => SHA.test(s))
}

/** Whether the object file at `path` holds what it is named after. A sandbox can leave an empty file in place of one. */
function isWhole(path: string, sha: string): boolean {
    try {
        return createHash(sha.length === 64 ? 'sha256' : 'sha1').update(inflateSync(readFileSync(path))).digest('hex') === sha
    } catch {
        return false
    }
}

/** Move one object file. One that is there already stays when it is whole. */
function moveObject(sha: string, from: string, to: string): void {
    const at = fileIn(to, sha)
    mkdirSync(dirname(at), { recursive: true })
    if (existsSync(at) && isWhole(at, sha)) return rmSync(fileIn(from, sha), { force: true })
    if (existsSync(at) && !isWhole(fileIn(from, sha), sha)) return
    try {
        renameSync(fileIn(from, sha), at)
    } catch (e) {
        // another process moved it
        if ((e as { code?: string }).code !== 'ENOENT' || !existsSync(at)) throw e
    }
}

/** Take away a link or a file that something put in the place of the two stores or of a folder in them: it would have the
 *  objects land elsewhere, or nowhere. */
function clearStores(git: string): void {
    for (const name of [OLD_STORE, NOW_STORE]) {
        const store = join(git, name)
        const inside = lstatSync(store, { throwIfNoEntry: false })?.isDirectory() ? readdirSync(store).map(d => join(store, d)) : []
        for (const p of [store, ...inside]) {
            const st = lstatSync(p, { throwIfNoEntry: false })
            if (st && !st.isDirectory()) rmSync(p)
        }
    }
}

/** The two stores as folders of the git folder. */
function ownStores(git: string): void {
    clearStores(git)
    for (const name of [OLD_STORE, NOW_STORE]) mkdirSync(join(git, name), { recursive: true })
}

/** Have git look in the two stores as well. Lines that are there stay. */
function nameStores(objects: string): void {
    const file = join(objects, 'info', 'alternates')
    const had = existsSync(file) ? readPlainSync(file) : ''
    const lines = had.split('\n').filter(Boolean)
    const missing = [OLD_STORE, NOW_STORE].map(s => `../${s}`).filter(l => !lines.includes(l))
    if (missing.length === 0) return
    mkdirSync(dirname(file), { recursive: true })
    writeFileAtomicSync(file, [...lines, ...missing, ''].join('\n'))
}

/** Which of `shas` a pack of the repository holds. A pack that is kept as it is (`.keep`) counts too. */
async function packed(dir: string, objects: string, shas: Set<string>): Promise<Set<string>> {
    const found = new Set<string>()
    const folder = join(objects, 'pack')
    for (const f of existsSync(folder) ? readdirSync(folder) : []) {
        if (!f.endsWith('.idx')) continue
        // one that cannot be read is none that git uses
        const r = await gitRaw(dir, ['show-index', ...(shas.values().next().value?.length === 64 ? ['--object-format=sha256'] : [])], { stdin: readFileSync(join(folder, f)) })
        for (const line of textOf(r).split('\n')) {
            const sha = line.split(' ')[1]
            if (sha && shas.has(sha)) found.add(sha)
        }
    }
    return found
}

/** The store of what the index has, made and named to git. */
export async function openStore(dir: string): Promise<{ store: string; objects: string }> {
    const { git, objects } = await objectFolder(dir)
    ownStores(git)
    nameStores(objects)
    return { store: join(git, NOW_STORE), objects }
}

/** What the two stores hold. */
export async function inStores(dir: string): Promise<string[]> {
    const { git } = await objectFolder(dir)
    return [OLD_STORE, NOW_STORE].flatMap(s => looseIn(join(git, s)))
}

/** The text of each of these blobs. */
export async function readBlobs(dir: string, shas: Set<string>): Promise<Map<string, string>> {
    const texts = new Map<string, string>()
    const all = [...shas]
    for (let i = 0; i < all.length; i += BATCH) {
        const { out } = await must(dir, ['cat-file', '--batch'], { stdin: `${all.slice(i, i + BATCH).join('\n')}\n` })
        for (let at = 0; at < out.length; ) {
            const end = out.indexOf(10, at)
            const [sha, , size] = new TextDecoder().decode(out.subarray(at, end)).split(' ')
            at = end + 1
            // one that is missing has no size
            if (size === undefined) continue
            texts.set(sha!, new TextDecoder().decode(out.subarray(at, at + Number(size))))
            at += Number(size) + 1
        }
    }
    return texts
}

const LOCK_WAIT_MS = 120_000
/** A process that is there and says nothing for this long has a number that was another's. A Mac that slept is no reason. */
const LOCK_STALE_MS = 3_600_000
const LOCK_BEAT_MS = 10_000

/** A file on the repository at `dir`, where no agent writes: in the git folder one could put a link, a pipe or a list of its
 *  own in its place. */
export async function ownFile(dir: string, kind: string): Promise<string> {
    const folder = join(oldCopiesFolder(), 'git')
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    return join(folder, `${vaultCacheKey(realpathSync((await objectFolder(dir)).git))}.${kind}`)
}

/** Whether this process still has each lock it took, by the git folder. */
const locks = new Map<string, () => boolean>()

/** Throws when another process took the lock of the repository at `dir` meanwhile. Asked before anything goes. */
export async function checkLock(dir: string): Promise<void> {
    if (locks.get(await ownFile(dir, 'lock'))?.() === false) throw createError('CONFLICT', 'another process took over the git folder of this vault', 409)
}

/** Run `work` while no other process of this app moves or deletes objects of the repository at `dir`. */
export async function withGitLock<T>(dir: string, work: () => Promise<T>): Promise<T> {
    const file = await ownFile(dir, 'lock')
    const mine = `${process.pid} ${crypto.randomUUID()}`
    const read = (at = file) => {
        try {
            return readFileSync(at, 'utf8')
        } catch {
            return ''
        }
    }
    const until = Date.now() + LOCK_WAIT_MS
    for (;;) {
        try {
            writeFileSync(file, mine, { flag: 'wx', mode: 0o600 })
            break
        } catch (e) {
            if ((e as { code?: string }).code !== 'EEXIST') throw e
        }
        const holder = read()
        const age = Math.abs(Date.now() - (statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? Date.now()))
        if (age > LOCK_STALE_MS || (/^\d+ /.test(holder) && !pidAlive(parseInt(holder)))) {
            // of two that find it so, one alone can take this very file away
            const aside = `${file}.${crypto.randomUUID()}`
            try {
                renameSync(file, aside)
                if (read(aside) !== holder && !existsSync(file)) renameSync(aside, file)
                else rmSync(aside)
            } catch {
                // another was first
            }
            continue
        }
        if (Date.now() > until) throw createError('CONFLICT', 'another process is at work in the git folder of this vault', 409)
        await Bun.sleep(100)
    }
    const isHeld = () => read() === mine
    locks.set(file, isHeld)
    const beat = setInterval(() => {
        try {
            if (isHeld()) utimesSync(file, new Date(), new Date())
        } catch {
            // gone with its folder
        }
    }, LOCK_BEAT_MS)
    try {
        return await work()
    } finally {
        clearInterval(beat)
        locks.delete(file)
        if (isHeld()) rmSync(file, { force: true })
    }
}

/** Write `shas` as single object files into `store`, out of the repository's own packs. One that is in none of them is left:
 *  git has it from another repository, where it may be closed. */
async function copyInto(dir: string, objects: string, store: string, shas: string[]): Promise<void> {
    mkdirSync(store, { recursive: true })
    // an object folder with these packs and nothing that names other folders
    const alone = await ownFile(dir, 'packs')
    rmSync(alone, { recursive: true, force: true })
    mkdirSync(alone, { mode: 0o700 })
    try {
        symlinkSync(join(objects, 'pack'), join(alone, 'pack'), 'junction')
        const env = { GIT_OBJECT_DIRECTORY: alone, GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined }
        const said = textOf(await must(dir, ['cat-file', '--batch-check'], { stdin: `${shas.join('\n')}\n`, env })).split('\n')
        const own = shas.filter((_, i) => !said[i]!.endsWith(' missing'))
        for (let i = 0; i < own.length; i += BATCH) {
            const pack = await must(dir, ['pack-objects', '--stdout', '-q', '--window=0'], { stdin: `${own.slice(i, i + BATCH).join('\n')}\n`, env })
            await must(dir, [...SYNCED, 'unpack-objects', '-q'], { stdin: pack.out, env: { GIT_OBJECT_DIRECTORY: store } })
        }
        const lost = own.find(s => !((statSync(fileIn(store, s), { throwIfNoEntry: false })?.size ?? 0) > 0))
        if (lost) throw new Error(`object ${lost} was not stored`)
    } finally {
        rmSync(alone, { recursive: true, force: true })
    }
}

/** Throws where the git folder of `dir` leads out of it: core writes where an agent that made such a link may not. */
export async function assertInside(dir: string): Promise<void> {
    clearStores(join(dir, '.git'))
    const leaves = await snapshotsLeaveFolder(dir)
    if (leaves !== null) throw createError('CONFLICT', `the git folder is left as it is: ${leaves}`, 409)
}

/** Pack the repository again so that no pack of its own holds what is a file elsewhere, and nothing that is in none of its
 *  commits is lost: those come out as single files. */
const packAgain = (dir: string) => must(dir, [...SYNCED, 'repack', '-A', '-d', '-l', '-q'])

/**
 * Make the two stores hold exactly `old` and `now`: what is in the repository's own packs or files moves out, and what
 * neither names any more moves back. Each object is in its new place before it leaves the last one, so a stop halfway loses
 * nothing and the next call goes on. Resolves to the objects that a pack which git may not change still holds.
 */
export async function closeObjects(dir: string, old: Set<string>, now: Set<string>): Promise<Set<string>> {
    const { git, objects } = await objectFolder(dir)
    if (old.size + now.size > 0 || existsSync(join(git, OLD_STORE)) || existsSync(join(git, NOW_STORE))) {
        ownStores(git)
        nameStores(objects)
    }
    const stores = [
        { at: join(git, OLD_STORE), want: old },
        { at: join(git, NOW_STORE), want: now },
    ]
    const wanted = new Map(stores.flatMap(s => [...s.want].map(sha => [sha, s.at] as const)))
    const has = new Map<string, string>()
    for (const { at } of stores)
        for (const sha of looseIn(at)) {
            const to = wanted.get(sha)
            if (to !== at) moveObject(sha, at, to ?? objects)
            if (to) has.set(sha, to)
        }
    const missing = [...wanted].filter(([sha]) => !has.has(sha))
    const inPacks = await packed(dir, objects, new Set(wanted.keys()))
    const own = new Set(looseIn(objects))
    const fromPacks = new Map<string, string[]>()
    for (const [sha, to] of missing) {
        if (own.has(sha)) moveObject(sha, objects, to)
        else fromPacks.set(to, [...(fromPacks.get(to) ?? []), sha])
    }
    for (const [to, shas] of fromPacks) await copyInto(dir, objects, to, shas)
    if (inPacks.size > 0) await packAgain(dir)
    await checkLock(dir)
    for (const sha of looseIn(objects)) if (wanted.has(sha)) moveObject(sha, objects, wanted.get(sha)!)
    return inPacks.size > 0 ? packed(dir, objects, new Set(wanted.keys())) : inPacks
}

/** Delete these objects but for those that `named` finds then. It is asked right before they go, since a snapshot may name one
 *  again while the packs are made anew. Resolves to what is left of them. */
export async function deleteObjects(dir: string, shas: Set<string>, named: () => Promise<Set<string>> = async () => new Set()): Promise<Set<string>> {
    const { git, objects } = await objectFolder(dir)
    if ((await packed(dir, objects, shas)).size > 0) await packAgain(dir)
    await checkLock(dir)
    const stays = await named()
    for (const store of [objects, join(git, OLD_STORE), join(git, NOW_STORE)]) for (const sha of looseIn(store)) if (shas.has(sha) && !stays.has(sha)) rmSync(fileIn(store, sha))
    return new Set([...stays, ...(await packed(dir, objects, shas))])
}
