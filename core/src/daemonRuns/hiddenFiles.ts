// core/src/daemonRuns/hiddenFiles.ts
// What an agent may learn from a run's record, and what it may have put back. A record is a file an
// agent can write by hand, so nothing here trusts which path a record gives a blob.
//
//  - `judgeRun`: file by file, whose name it must not be told and whose text it must not be given.
//    The channel's deny list names the files that exist now, so on its own it misses a file the run
//    DELETED: that file is gone from disk, and its folder rule and its own `visibility:` line are
//    gone with it. More checks cover it: the folder rules of its ancestors, its recorded contents
//    (their `visibility:`, and whether they name, quote or copy a hidden file, which is how a hidden
//    note is known under the name it had before), and a hidden file of the same name beside it. In a
//    vault that hides notes, contents the run's pin does not hold count as hidden: an agent can write
//    a record, not a ref.
//  - `gitNotItsOwn`: whether the folder's git may answer from some other repo.
//  - `knownArea`: the vault, or vault memory folder, a folder an agent names really is.
//  - `ownerOnlyRunPath`: a file only the person may have put back.

import { lstatSync, statSync } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { readPlainBytesSync } from '@bismuth/memory'
import { gitEnv } from '../backup'
import { mapWithConcurrency } from '../concurrency'
import { hiddenSet } from '../hiddenInChats'
import { HiddenUnreadableError, textsHoldingHidden, type TextItem } from '../hiddenInTexts'
import { areaRoot, gitRaw, pinnedBlobs, poolSize, readBlob, readFileBlob } from './store'
import type { RunArea, RunFile, RunRecord } from './types'
import { vaultPathOf } from './writePaths'
import { readFolderVisibilityResult } from '../folderVisibility'
import { registeredVaultRoots } from '../daemon'
import { nameFoldFor } from '../diskNames'
import { realpathLoose } from '../realPath'
import {
    inTrash,
    isNoteEntry,
    isVisibleToChannel,
    MAX_FRONTMATTER_BYTES,
    normalizeForCompare,
    sameStem,
    visibilityOfBytes,
} from '../visibility'
import { protectedPathHit } from '../visibilityCliGate'
import { isDeniedPath, folderRestricted, type DenyEntry, type VisibilityChannel } from '../visibilityFilter'

/** Whether anything is at `abs`, a dangling link included. */
function exists(abs: string): boolean {
    try {
        lstatSync(abs)
        return true
    } catch {
        return false
    }
}

/** Whether the area at `root` keeps its contents in a `.git` folder of its own. A missing one, a
 *  link or a gitfile makes git answer from some other repo, whose rules were never checked. */
async function ownsItsGit(root: string): Promise<boolean | null> {
    try {
        return (await lstat(join(root, '.git'))).isDirectory()
    } catch (e) {
        // Only a `.git` that is not there yet means no repo; any other failure refuses.
        return (e as NodeJS.ErrnoException).code === 'ENOENT' ? null : false
    }
}

/** Whether the vault hides notes from the channel. A folder rule counts even when nothing is left in
 *  the folder. `entries` is the channel's deny list; past chats do not count. */
export async function hidesNotes(vault: string, entries: DenyEntry[], channel: VisibilityChannel): Promise<boolean> {
    if (entries.some(isNoteEntry)) return true
    const rules = await readFolderVisibilityResult(vault)
    return !rules.ok || Object.values(rules.map).some(v => !isVisibleToChannel(v, channel))
}

/**
 * Whether an agent gets no old file contents from this folder because its git may answer from some
 * other repo. Only a vault this machine knows is open: an agent can make a folder with a `.git` of its
 * own that borrows another vault's objects, and git has more ways to borrow than a list here would name.
 */
export async function gitNotItsOwn(vault: string): Promise<boolean> {
    const real = realpathLoose(vault)
    if (!registeredVaultRoots().some(v => realpathLoose(v) === real)) return true
    // a memory folder with no repo of its own answers from the vault's
    return (await ownsItsGit(vault)) !== true || (await ownsItsGit(areaRoot(vault, 'memory'))) === false
}

/**
 * The vault this machine knows that `dir` is, or whose memory folder it is, with the prefix the
 * folder's paths take inside the vault; null for any other folder, and for one whose git answers
 * from some other repo. An agent gets a folder's git history only through this.
 */
export async function knownArea(dir: string): Promise<{ vault: string; prefix: string } | null> {
    const real = realpathLoose(dir)
    for (const vault of registeredVaultRoots())
        for (const area of ['vault', 'memory'] as const) {
            const root = areaRoot(vault, area)
            if (realpathLoose(root) !== real) continue
            // No `.git` yet is fine: the checkpoint makes the folder its own repo. A `.git` that is a
            // file or a link answers from some other repo.
            if ((await ownsItsGit(root)) === false) return null
            return { vault, prefix: area === 'memory' ? '.daemon/memory/' : '' }
        }
    return null
}

// -- the judgement of one file ----------------------------------------------------------------

export type Judgement = {
    /** Vault-relative paths whose names the agent is not told. */
    hidden: Set<string>
    /** Paths it may be told, whose recorded text it is not given. */
    withheld: Set<string>
    /** The hidden files cannot be opened here, so nothing could be checked against them. */
    unchecked: boolean
}

type Judged = {
    /** Vault-relative. */
    path: string
    memory: boolean
    /** Still on disk: its name is no secret where the channel's list lets it be, only its text can be. */
    onDisk: boolean
    /** Its recorded contents, null for one that cannot be read or that nothing vouches for. `mayCopy`
     *  says whether a hidden file has that many bytes. */
    contents: (mayCopy: (size: number) => boolean) => Promise<(Uint8Array | null)[]>
}

/** The text of `b` as a hidden file's is read (hiddenInChats.ts), or null for bytes that are not text. */
function textOf(b: Uint8Array): string | null {
    if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b)
    if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b)
    return b.subarray(0, 8192).includes(0) ? null : Buffer.from(b).toString('utf8')
}

/** The hidden files by size. A file that is not text, or holds too few words to be known by them, is
 *  still known where it stands to the byte. */
function hiddenCopies(entries: DenyEntry[]) {
    const bySize = new Map<number, string[]>()
    for (const e of entries) {
        if (e.kind !== undefined) continue
        const st = statSync(e.abs, { throwIfNoEntry: false })
        // every empty file is a copy of every other, and says nothing
        if (st?.isFile() && st.size > 0) bySize.set(st.size, [...(bySize.get(st.size) ?? []), e.abs])
    }
    return {
        mayCopy: (size: number) => bySize.has(size),
        holds: (b: Uint8Array) => (bySize.get(b.length) ?? []).some(abs => readPlainBytesSync(abs).equals(b)),
    }
}

/** What the channel is not to learn of `files`. `hides`: {@link hidesNotes}. */
async function judge(
    vault: string,
    entries: DenyEntry[],
    channel: VisibilityChannel,
    hides: boolean,
    files: Judged[],
): Promise<Judgement> {
    const out: Judgement = { hidden: new Set(), withheld: new Set(), unchecked: false }
    const flag = (f: Judged) => void (f.onDisk ? out.withheld : out.hidden).add(f.path)
    const restricted = await folderRestricted(vault, channel)
    const open = files.filter(f => {
        const parts = f.path.split('/')
        // memory notes ignore the folder cascade by design
        const ruled = !f.memory && parts.slice(1).some((_, i) => restricted(parts.slice(0, i + 1).join('/')))
        // a trashed file has lost the folder that hid it
        if (!isDeniedPath(entries, f.path) && !ruled && !(hides && inTrash(f.path))) return true
        out.hidden.add(f.path)
        return false
    })
    const set = hides ? await hiddenSet(vault, channel, entries) : null
    const check = (items: TextItem[]): Set<string> => {
        try {
            return set ? textsHoldingHidden(set, items) : new Set()
        } catch (e) {
            if (!(e instanceof HiddenUnreadableError)) throw e
            out.unchecked = true
            return new Set()
        }
    }
    check([]) // says at once where the hidden files cannot be opened, so none of them is read below
    if (out.unchecked) {
        open.forEach(flag)
        return out
    }
    const copies = hiddenCopies(set ? entries : [])
    const items: (TextItem & { of: Judged })[] = []
    await mapWithConcurrency(open, poolSize(), async f => {
        for (const bytes of await f.contents(copies.mayCopy)) {
            const own = bytes && (await visibilityOfBytes(f.path, bytes).catch(() => null))
            if (!bytes || own === null || (own !== undefined && !isVisibleToChannel(own, channel)) || copies.holds(bytes))
                return flag(f)
            const text = set && textOf(bytes)
            if (text) items.push({ id: String(items.length), text, of: f })
        }
    })
    const held = check(items)
    for (const item of items) if (out.unchecked || held.has(item.id)) flag(item.of)
    // A file takes the level of a hidden one of its name beside it (its ink, its companion note).
    const hiddenNames = [...out.hidden, ...entries.filter(isNoteEntry).map(e => e.rel)]
    const fold = nameFoldFor(vault)
    for (const f of files)
        if (!f.onDisk && hiddenNames.some(h => h !== f.path && sameStem(h, f.path, fold))) out.hidden.add(f.path)
    return out
}

/** {@link judge} of every file the record names, by all the contents it gives it. `entries` is the
 *  channel's deny list. Call it for an agent channel only: the owner sees everything. */
export async function judgeRun(
    vault: string,
    entries: DenyEntry[],
    channel: VisibilityChannel,
    r: RunRecord,
): Promise<Judgement> {
    const hides = await hidesNotes(vault, entries, channel)
    const pins = new Map<RunArea, Promise<Set<string>>>()
    const vouched = async (area: RunArea, sha: string) => {
        if (!hides) return true
        if (!pins.has(area)) pins.set(area, pinnedBlobs(vault, area, r.id))
        return (await pins.get(area)!).has(sha)
    }
    type Load = () => Promise<Uint8Array | null>
    const byPath = new Map<string, { memory: boolean; loads: Map<string, Load> }>()
    const take = (list: RunFile[], read: (f: RunFile, sha: string) => Promise<Uint8Array>) => {
        for (const f of list) {
            const path = vaultPathOf(f)
            const at = byPath.get(path) ?? { memory: f.area === 'memory', loads: new Map<string, Load>() }
            byPath.set(path, at)
            for (const sha of f.edits.flatMap(e => [e.before, e.after]))
                if (sha !== null)
                    at.loads.set(sha, async () => ((await vouched(f.area, sha)) ? read(f, sha).catch(() => null) : null))
        }
    }
    // a put back stored the bytes as they were on disk; a snapshot, their filtered form
    take(r.undone?.files ?? [], (f, sha) => readBlob(vault, f.area, sha))
    take([...r.files, ...r.others], (f, sha) => readFileBlob(vault, f.area, f.path, sha))
    return judge(
        vault,
        entries,
        channel,
        hides,
        [...byPath].map(([path, at]) => ({
            path,
            memory: at.memory,
            onDisk: exists(join(vault, path)),
            contents: async () => {
                const out: (Uint8Array | null)[] = []
                for (const load of at.loads.values()) out.push(await load())
                return out
            },
        })),
    )
}

/**
 * The rows of a checkpoint delta (`checkpointDelta` on `dir`, the folder `area` names) an agent on
 * `channel` may be told. `entries` is its deny list for `area.vault`. A file still on disk is judged
 * by that list. The list knows nothing of a file gone from disk, so such a row is {@link judge}d by
 * its last committed contents. `unchecked`: they could not be, and every such row is left out.
 */
export async function agentDeltaFiles<F extends { status: string; path: string }>(
    dir: string,
    area: { vault: string; prefix: string },
    delta: { base: string | null; head: string | null; files: F[] },
    entries: DenyEntry[],
    channel: VisibilityChannel,
): Promise<{ files: F[]; unchecked: boolean }> {
    const hides = await hidesNotes(area.vault, entries, channel)
    const open = new Set<F>()
    const gone = new Map<F, Judged>()
    for (const f of delta.files) {
        const path = area.prefix + f.path
        if (isDeniedPath(entries, path)) continue
        if (f.status !== 'D' && exists(join(dir, f.path))) {
            open.add(f)
            continue
        }
        const rev = f.status === 'D' ? delta.base : delta.head
        if (rev === null) continue
        gone.set(f, {
            path,
            memory: area.prefix !== '',
            onDisk: false,
            contents: async mayCopy => [await committed(dir, `${rev}:${f.path}`, hides, mayCopy)],
        })
    }
    const judged = await judge(area.vault, entries, channel, hides, [...gone.values()])
    return {
        files: delta.files.filter(f => open.has(f) || (gone.has(f) && !judged.hidden.has(gone.get(f)!.path))),
        unchecked: judged.unchecked,
    }
}

/** What has to be read of a committed file to judge it: all of it where its text is checked, else its
 *  head, so a deleted video costs no more than a note. Null when git cannot give it. */
async function committed(
    dir: string,
    spec: string,
    hides: boolean,
    mayCopy: (size: number) => boolean,
): Promise<Uint8Array | null> {
    const head = await blobHead(dir, spec)
    if (head === null || head.length < MAX_FRONTMATTER_BYTES || !hides) return head
    if (textOf(head) === null) {
        const size = await gitRaw(dir, ['cat-file', '-s', spec])
        if (size.code !== 0) return null
        if (!mayCopy(Number(new TextDecoder().decode(size.out).trim()))) return head
    }
    const whole = await gitRaw(dir, ['cat-file', 'blob', spec])
    return whole.code === 0 ? whole.out : null
}

/** The first bytes of a committed file, as many as its frontmatter can take, or null when git cannot
 *  give them. Reads no further, so a deleted video costs no more than a note. */
async function blobHead(dir: string, spec: string): Promise<Uint8Array | null> {
    const proc = Bun.spawn(['git', '-C', dir, 'cat-file', 'blob', spec], {
        env: gitEnv() as Record<string, string>,
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'ignore',
        timeout: 60_000,
    })
    const parts: Uint8Array[] = []
    let size = 0
    const reader = proc.stdout.getReader()
    let whole = false
    try {
        while (size < MAX_FRONTMATTER_BYTES) {
            const { done, value } = await reader.read()
            if (done) {
                whole = true
                break
            }
            parts.push(value)
            size += value.length
        }
    } finally {
        if (!whole) proc.kill()
        await reader.cancel().catch(() => {})
    }
    if (whole && (await proc.exited) !== 0) return null
    const out = new Uint8Array(size)
    let at = 0
    for (const p of parts) {
        out.set(p, at)
        at += p.length
    }
    return out.subarray(0, MAX_FRONTMATTER_BYTES)
}

/**
 * The first file of the record, its put back included, that only the person may have put back, or
 * undefined. These are the paths an agent may not write by hand: the rule files and the process
 * definitions (`protectedPathHit`), and everything else in a dot-folder or a dot-file (crons, mods,
 * hooks, tool settings), except the daemon's own notes and pages. Judged as the record spells the
 * path and as the disk resolves it.
 */
export function ownerOnlyRunPath(vault: string, r: RunRecord): string | undefined {
    return [...r.files, ...(r.undone?.files ?? [])].map(vaultPathOf).find(path => {
        const folded = normalizeForCompare(path)
        if (protectedPathHit([folded, normalizeForCompare(realpathLoose(join(vault, path)))]) !== undefined) return true
        return folded
            .replace(/^\.daemon\/(memory|pages)\//, '')
            .split('/')
            .some(s => s.startsWith('.'))
    })
}
