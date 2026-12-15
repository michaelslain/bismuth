// core/src/daemonRuns/writePaths.ts
// The vault paths a put back or redo of one run can write, for noting them as the person's own
// writes (userWrites.ts) and for marking and invalidating them. Used by the server routes.

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { sidecarPairs } from '../files'
import { readRun } from './store'
import type { RunFile } from './types'

/** A record's file as a vault-relative path (a memory file reads `.daemon/memory/<path>`). */
export const vaultPathOf = (f: RunFile): string =>
    f.area === 'memory' ? `.daemon/memory/${f.path}` : f.path

/** The sidecars that can travel when one of `files` moves: those beside a file now, at its path and
 *  at every path that held the same bytes (a rename reads as one file gone and one added). */
function travelling(vault: string, files: RunFile[]): string[] {
    const byBlob = new Map<string, Set<string>>()
    const blobs = (f: RunFile) => f.edits.flatMap(e => [e.before, e.after]).filter(s => s !== null)
    for (const f of files)
        for (const sha of blobs(f)) byBlob.set(sha, (byBlob.get(sha) ?? new Set()).add(vaultPathOf(f)))
    const out: string[] = []
    for (const f of files) {
        const from = vaultPathOf(f)
        if (!sidecarPairs(from, from).some(p => existsSync(join(vault, p.from)))) continue
        for (const to of new Set(blobs(f).flatMap(sha => [...byBlob.get(sha)!])))
            for (const p of sidecarPairs(from, to))
                if (to !== from && existsSync(join(vault, p.from))) out.push(p.from, p.to)
    }
    return out
}

/** The run's files, the files of its put back, the sidecars that can move with them, and the
 *  vault's trash, where a delete lands. A run that cannot be read gives no paths, which a user-write
 *  note reads as "anything". */
export async function runWritePaths(vault: string, id: unknown): Promise<string[]> {
    if (typeof id !== 'string' || !id) return []
    const r = await readRun(join(vault, '.daemon'), id)
    if (!r) return []
    const files = [...r.files, ...(r.undone?.files ?? [])]
    return [...new Set([...files.map(vaultPathOf), ...travelling(vault, files), '.trash'])]
}
