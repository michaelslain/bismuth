// Copies of hidden notes in what the doctor saved before a repair (doctor/gitBackup.ts): each a tar of the files that repair
// changed, in one repository for all vaults. One that has a hidden note is closed as a whole to agents of other vaults, and a
// delete takes the note out of it and leaves the rest.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { gunzipSync, gzipSync } from 'node:zlib'
import { join } from 'node:path'
import { writeFileAtomicSync } from '../atomicWrite'
import { withSnapshotTurn } from '../backup'
import { bismuthHome } from '../bismuthHome'
import { gitRaw } from '../daemonRuns/store'
import { createError } from '../error'
import { BACKUP_REPO_DIR, DOCTOR_EMAIL } from '../doctor/gitBackup'
import { toPosix } from '../posixPath'
import { realOr } from '../visibility'
import { assertInside, closeObjects, looseIn, must, objectFolder, SYNCED, textOf, withGitLock } from './gitObjects'
import { finishDrop, rewrite, whyStays } from './rewrite'
import { allStates, OLD_STORE, oldCopiesFolder } from './places'
import { attributesOf, entriesOf, without } from './tar'
import type { IsTarget } from './types'

/** While neither this process nor another one works in the repository. */
const inTurn = <T>(repo: string, work: () => Promise<T>) => withSnapshotTurn(repo, async () => {
    await assertInside(repo)
    return withGitLock(repo, work)
})
const repoAt = () => bismuthHome(BACKUP_REPO_DIR)
/** The files each saved tar has, by the hash of the tar. */
const listFile = () => join(oldCopiesFolder(), 'repairs.list')
/** Null for one that cannot be read, which is closed. */
type Lists = Record<string, Saved[] | null>
/** A file in a tar, the hash git gives its text, and what it is a hard link to. */
type Saved = { path: string; at: number; blob: string; linksTo?: string }

const bytesOf = async (repo: string, blob: string) => (await must(repo, ['cat-file', 'blob', blob])).out
const isThere = async (repo: string) => existsSync(join(repo, '.git')) && (await gitRaw(repo, ['rev-parse', '--verify', '--quiet', 'HEAD'])).code === 0

const filesIn = (tar: Uint8Array) =>
    entriesOf(tar).filter(e => !e.isFolder).map(e => ({ ...e, blob: createHash('sha1').update(`blob ${e.size}\0`).update(tar.subarray(e.data, e.data + e.size)).digest('hex') }))

/** Every tar in the repository, with the files in it. */
async function tars(repo: string): Promise<Lists> {
    const objects = textOf(await must(repo, ['cat-file', '--batch-all-objects', '--batch-check=%(objectname) %(objecttype)'])).split('\n')
    const blobs = objects.filter(l => l.endsWith(' blob')).map(l => l.split(' ')[0]!)
    let had: Lists = {}
    try {
        had = JSON.parse(readFileSync(listFile(), 'utf8')) as Lists
    } catch {}
    const lists: Lists = {}
    for (const blob of blobs) {
        try {
            lists[blob] = had[blob] !== undefined ? had[blob]! : filesIn(gunzipSync(await bytesOf(repo, blob))).map(e => ({ path: e.path, at: e.at, blob: e.blob, ...(e.linksTo !== undefined && { linksTo: e.linksTo }) }))
        } catch {
            lists[blob] = null
        }
    }
    if (Object.keys(lists).length !== Object.keys(had).length || blobs.some(b => had[b] === undefined)) {
        mkdirSync(oldCopiesFolder(), { recursive: true, mode: 0o700 })
        writeFileAtomicSync(listFile(), JSON.stringify(lists), { mode: 0o600 })
    }
    return lists
}

/** The path in the vault of a file in a tar, which names it from the root of the disk. */
function pathIn(vault: string): (inTar: string) => string | undefined {
    // tar leaves the letter of a drive out
    const root = `${toPosix(realOr(vault)).replace(/^[A-Za-z]:/, '').replace(/^\/+/, '')}/`
    return p => {
        const path = attributesOf(p) ?? p
        return path.startsWith(root) ? path.slice(root.length) : undefined
    }
}

export type SavedCopy = { blob: string; path: string; inTar: string; at: number }

/** Whether a file that was at `path` with the text of `blob` was the note's. */
export type IsSaved = (path: string, blob: string) => boolean

/** The copies of the notes `isMine` names. One that another file in its tar is a link to cannot be taken out, and is not
 *  among them. */
export async function repairsOf(vault: string, isMine: IsSaved): Promise<SavedCopy[]> {
    const repo = repoAt()
    if (!(await isThere(repo))) return []
    const inVault = pathIn(vault)
    const lists = await tars(repo)
    const found = Object.entries(lists).flatMap(([blob, files]) =>
        (files ?? []).flatMap(f => {
            const path = inVault(f.path)
            return path !== undefined && isMine(path, f.blob) && !attributesOf(f.path) ? [{ blob, path, inTar: f.path, at: f.at }] : []
        }),
    )
    const held = new Set(found.filter(c => lists[c.blob]!.some(f => f.linksTo === c.inTar && !found.some(o => o.blob === c.blob && o.inTar === f.path))).map(c => c.blob))
    return found.filter(c => !held.has(c.blob))
}

/** Close each tar that has a file `isHidden` names. One that is closed stays so: what is at a name now may be another note. */
export async function closeRepairs(vault: string, isHidden: IsTarget): Promise<void> {
    const repo = repoAt()
    if (!(await isThere(repo))) return
    await inTurn(repo, async () => {
        await finishDrop(repo)
        const inVault = pathIn(vault)
        const closed = new Set(looseIn(join((await objectFolder(repo)).git, OLD_STORE)))
        const want = Object.entries(await tars(repo)).filter(([blob, files]) => {
            return !files || closed.has(blob) || files.some(f => {
                const p = inVault(f.path)
                return p !== undefined && isHidden(p)
            })
        })
        await closeObjects(repo, new Set(want.map(([blob]) => blob)), new Set())
    })
}

/** Close a tar that was saved just now when it has a note that some vault hid at the last look. */
export async function closeNewRepair(repo: string, blob: string): Promise<void> {
    await inTurn(repo, async () => {
        const files = (await tars(repo))[blob]
        const hides = !files || allStates().some(s => {
            const inVault = pathIn(s.vault)
            return files.some(f => {
                const p = inVault(f.path)
                return p !== undefined && (p in s.closed || s.shut.some(d => p.startsWith(`${d}/`)))
            })
        })
        if (!hides) return
        const closed = looseIn(join((await objectFolder(repo)).git, OLD_STORE))
        await closeObjects(repo, new Set([...closed, blob]), new Set())
    })
}

export const whyRepairsStay = async (): Promise<string | null> => ((await isThere(repoAt())) ? whyStays(repoAt(), DOCTOR_EMAIL) : null)

/** Take the copies of the notes out of the tars. A tar with nothing else in it goes. Resolves to how many copies went. */
export async function dropRepairs(vault: string, isMine: IsSaved): Promise<number> {
    const repo = repoAt()
    if (!(await isThere(repo))) return 0
    return inTurn(repo, async () => {
        await finishDrop(repo)
        const copies = await repairsOf(vault, isMine)
        if (copies.length === 0) return 0
        const stays = await whyRepairsStay()
        if (stays) throw createError('CONFLICT', stays, 409)
        const next = new Map<string, string | null>()
        for (const blob of new Set(copies.map(c => c.blob))) {
            const tar = gunzipSync(await bytesOf(repo, blob))
            const entries = entriesOf(tar)
            const mine = new Set(copies.filter(c => c.blob === blob).map(c => c.inTar))
            const isGone = (path: string) => mine.has(attributesOf(path) ?? path)
            if (entries.every(e => e.isFolder || isGone(e.path))) next.set(blob, null)
            else {
                const left = gzipSync(without(tar, entries, e => !e.isFolder && isGone(e.path)))
                next.set(blob, textOf(await must(repo, [...SYNCED, 'hash-object', '-w', '--stdin', '--no-filters'], { stdin: left })).trim())
            }
        }
        const files = new Set<string>()
        const left = await rewrite(
            repo,
            (_, path, blob) => {
                if (!blob || !next.has(blob)) return blob
                files.add(path)
                return next.get(blob)!
            },
            new Set(next.keys()),
            (_, path, was, is) => files.has(path) && next.has(was) && (/^0+$/.test(is) ? null : is) === next.get(was),
        )
        return copies.filter(c => !left.has(c.blob)).length
    })
}
