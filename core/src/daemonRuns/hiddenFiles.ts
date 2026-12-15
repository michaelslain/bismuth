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
//  - `ownerOnlyRunPath`: a file only the person may have put back.

import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { areaRoot, readFileBlob } from './store'
import type { RunFile, RunRecord } from './types'
import { vaultPathOf } from './writePaths'
import { readFolderVisibilityResult } from '../folderVisibility'
import { registeredVaultRoots } from '../daemon'
import { realpathLoose } from '../realPath'
import { isNoteEntry, isVisibleToChannel, normalizeForCompare, sameStem, visibilityOfBytes } from '../visibility'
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
    } catch {
        return null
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
