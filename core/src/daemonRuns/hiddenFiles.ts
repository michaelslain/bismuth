// core/src/daemonRuns/hiddenFiles.ts
// What an agent may learn from a run's record, and what it may have put back. A record is a file an
// agent can write by hand, so nothing here trusts which path a record gives a blob.
//
//  - `hiddenRunPaths`: the files whose names it must not be told. The channel's deny list names the
//    files that exist now, so on its own it misses a file the run DELETED: that file is gone from
//    disk, and its folder rule and its own `visibility:` line are gone with it. Three more checks
//    cover it: the folder rules of its ancestors, its recorded contents, and a hidden file of the
//    same name beside it. A vault that hides notes leaves out every file gone from disk, which may
//    be a hidden note under the name it had before. Over-inclusive on purpose.
//  - `historyClosed`: whether old file contents are off-limits altogether, as `.git` is.
//  - `knownArea`: the vault, or vault memory folder, a folder an agent names really is.
//  - `ownerOnlyRunPath`: a file only the person may have put back.

import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { gitEnv } from '../backup'
import { areaRoot, readFileBlob } from './store'
import type { RunFile, RunRecord } from './types'
import { vaultPathOf } from './writePaths'
import { readFolderVisibilityResult } from '../folderVisibility'
import { registeredVaultRoots } from '../daemon'
import { realpathLoose } from '../realPath'
import {
    isNoteEntry,
    isVisibleToChannel,
    MAX_FRONTMATTER_BYTES,
    normalizeForCompare,
    sameStem,
    visibilityOfBytes,
} from '../visibility'
import { protectedPathHit } from '../visibilityCliGate'
import { isDeniedPath, folderRestricted, type DenyEntry, type VisibilityChannel } from '../visibilityFilter'

async function exists(abs: string): Promise<boolean> {
    try {
        await lstat(abs)
        return true
    } catch {
        return false
    }
}

async function recordedRestricted(vault: string, f: RunFile, channel: VisibilityChannel): Promise<boolean> {
    const shas = f.edits.flatMap(e => [e.before, e.after]).filter((s): s is string => s !== null)
    for (const sha of new Set(shas)) {
        try {
            const own = await visibilityOfBytes(f.path, await readFileBlob(vault, f.area, f.path, sha))
            if (own !== undefined && !isVisibleToChannel(own, channel)) return true
        } catch {
            return true // unreadable: cannot tell, so hidden
        }
    }
    return false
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

/**
 * Why an agent gets no old file contents from this vault, or null when it may have them. The same
 * rule the sandbox keeps for `.git` (`sandboxDenyRead`): a vault that hides notes gives agents no
 * history, because it holds earlier copies of them under any name. A folder rule counts even when
 * nothing is left in the folder. `entries` is the channel's deny list; past chats do not count.
 *
 * Only a vault this machine knows is open. An agent can make a folder with a `.git` of its own that
 * borrows another vault's objects, and git has more ways to borrow than a list here would name.
 */
export async function historyClosed(
    vault: string,
    entries: DenyEntry[],
    channel: VisibilityChannel,
): Promise<'hides-notes' | 'not-its-own-git' | null> {
    if (entries.some(isNoteEntry)) return 'hides-notes'
    const rules = await readFolderVisibilityResult(vault)
    if (!rules.ok || Object.values(rules.map).some(v => !isVisibleToChannel(v, channel)))
        return 'hides-notes'
    const real = realpathLoose(vault)
    if (!registeredVaultRoots().some(v => realpathLoose(v) === real)) return 'not-its-own-git'
    // a memory folder with no repo of its own answers from the vault's
    if ((await ownsItsGit(vault)) !== true || (await ownsItsGit(areaRoot(vault, 'memory'))) === false)
        return 'not-its-own-git'
    return null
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

/**
 * The rows of a checkpoint delta (`checkpointDelta` on `dir`, the folder `area` names) an agent on
 * `channel` may be told. `entries` is its deny list for `area.vault`. A file still on disk is judged
 * by that list. The list knows nothing of a file gone from disk, so such a row is left out when the
 * vault hides notes at all (it may be a hidden note under an earlier name), when a folder rule above
 * it restricts it, or when its last committed text does or cannot be read.
 */
export async function agentDeltaFiles<F extends { status: string; path: string }>(
    dir: string,
    area: { vault: string; prefix: string },
    delta: { base: string | null; head: string | null; files: F[] },
    entries: DenyEntry[],
    channel: VisibilityChannel,
): Promise<F[]> {
    const hides = (await historyClosed(area.vault, entries, channel)) === 'hides-notes'
    const restricted = await folderRestricted(area.vault, channel)
    const kept: F[] = []
    for (const f of delta.files) {
        const full = area.prefix + f.path
        if (isDeniedPath(entries, full)) continue
        if (f.status !== 'D' && (await exists(join(dir, f.path)))) {
            kept.push(f)
            continue
        }
        if (hides) continue
        const segs = full.split('/')
        if (segs.slice(1).some((_, i) => restricted(segs.slice(0, i + 1).join('/')))) continue
        const rev = f.status === 'D' ? delta.base : delta.head
        if (rev === null) continue
        const head = await blobHead(dir, `${rev}:${f.path}`)
        if (head === null) continue
        const own = await visibilityOfBytes(f.path, head).catch(() => null)
        if (own === null || (own !== undefined && !isVisibleToChannel(own, channel))) continue
        kept.push(f)
    }
    return kept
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

/** One spelling for every way a case-insensitive disk reads a name (it folds `\u017f` to `s`). */
const foldName = (p: string): string => normalizeForCompare(p.toUpperCase())

/**
 * The first file of the record, its put back included, that only the person may have put back, or
 * undefined. These are the paths an agent may not write by hand: the rule files and the process
 * definitions (`protectedPathHit`), and everything else in a dot-folder or a dot-file (crons, mods,
 * hooks, tool settings), except the daemon's own notes and pages. Judged as the record spells the
 * path and as the disk resolves it.
 */
export function ownerOnlyRunPath(vault: string, r: RunRecord): string | undefined {
    return [...r.files, ...(r.undone?.files ?? [])].map(vaultPathOf).find(path => {
        const folded = foldName(path)
        if (protectedPathHit([folded, foldName(realpathLoose(join(vault, path)))]) !== undefined) return true
        return folded
            .replace(/^\.daemon\/(memory|pages)\//, '')
            .split('/')
            .some(s => s.startsWith('.'))
    })
}

/** The vault-relative paths among the record's `files`, `others` and put-back files that the agent
 *  channel must not see: denied by the channel's list, under a restricted folder, or (for a file no
 *  longer on disk) recorded with a restricting `visibility:`, beside a hidden file of its name, or in
 *  a vault that hides notes at all: a hidden note renamed since is only known by its new name.
 *  `entries` is the channel's deny list. Call it for an agent channel only: the owner sees everything. */
export async function hiddenRunPaths(
    vault: string,
    entries: DenyEntry[],
    channel: VisibilityChannel,
    r: RunRecord,
): Promise<Set<string>> {
    const hidden = new Set<string>()
    const restricted = await folderRestricted(vault, channel)
    const all = [...r.files, ...r.others, ...(r.undone?.files ?? [])]
    const gone: string[] = []
    const hides = (await historyClosed(vault, entries, channel)) === 'hides-notes'
    for (const f of all) {
        const path = vaultPathOf(f)
        if (hidden.has(path)) continue
        if (isDeniedPath(entries, path)) {
            hidden.add(path)
            continue
        }
        const memory = f.area === 'memory'
        // memory notes ignore the folder cascade by design
        if (!memory) {
            const parts = path.split('/').slice(0, -1)
            let dir = ''
            let folderHidden = false
            for (const part of parts) {
                dir = dir === '' ? part : `${dir}/${part}`
                if (restricted(dir)) {
                    folderHidden = true
                    break
                }
            }
            if (folderHidden) {
                hidden.add(path)
                continue
            }
        }
        if (await exists(join(vault, path))) continue
        if (hides || (await recordedRestricted(vault, f, channel))) hidden.add(path)
        else gone.push(path)
    }
    // A file takes the level of a hidden one of its name beside it (its ink, its companion note).
    const hiddenNames = [...hidden]
    for (const path of gone) if (hiddenNames.some(h => sameStem(h, path))) hidden.add(path)
    return hidden
}
