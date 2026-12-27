// The check behind a bulk edit whose only undo is the vault snapshot (replace, task archive). It
// reads settings, so it stays out of backup.ts, which the daemon compiles.
import { existsSync, realpathSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { commitVault, gitEnv, runGit, snapshotMessage } from './backup'
import { createError } from './error'
import { readSettings } from './settings'

/** The `rels` whose contents on disk the last commit does not hold: ignored, inside a repo of
 *  their own, left out of the snapshot, or changed since. */
async function notInSnapshot(dir: string, rels: string[]): Promise<string[]> {
    const tree = await runGit(dir, ['ls-tree', '-r', '-z', '--full-tree', 'HEAD'], gitEnv())
    const exact = new Map<string, string>()
    const folded = new Map<string, string>() // git keeps the old case of a note renamed only by case
    for (const entry of tree.out.split('\0').filter(Boolean)) {
        const tab = entry.indexOf('\t')
        const path = entry.slice(tab + 1).normalize('NFC')
        const sha = entry.slice(0, tab).split(' ')[2]!
        exact.set(path, sha)
        folded.set(path.toLowerCase(), sha)
    }
    const root = realpathSync.native(dir)
    const missing: string[] = []
    const held: { rel: string; real: string; sha: string }[] = []
    for (const rel of rels) {
        let real = ''
        try {
            // a symlinked note is held where its target is, if that is in the vault at all
            real = relative(root, realpathSync.native(join(dir, rel))).split(sep).join('/')
        } catch {}
        const key = real.normalize('NFC')
        const sha = exact.get(key) ?? folded.get(key.toLowerCase())
        if (sha) held.push({ rel, real, sha })
        else missing.push(rel)
    }
    const env = gitEnv(dir) // hash-object reads the files through their filters
    for (let i = 0; i < held.length; i += 200) {
        const some = held.slice(i, i + 200)
        const r = await runGit(dir, ['hash-object', '--', ...some.map(h => h.real)], env)
        const now = r.code === 0 ? r.out.split('\n') : []
        missing.push(...some.filter((h, j) => now[j] !== h.sha).map(h => h.rel))
    }
    return missing
}

/** For an edit whose only undo is the snapshot just taken: throws, naming the files, when the
 *  snapshot does not hold one of `rels` as it is now. Asks nothing of a vault with backup
 *  switched off or with no repo. */
export async function requireInSnapshot(dir: string, rels: string[]): Promise<void> {
    if (rels.length === 0 || !existsSync(join(dir, '.git'))) return
    const data = (await readSettings(dir))?.data as { vault?: { backupOnSave?: unknown } } | undefined
    if (data?.vault?.backupOnSave === false) return
    const missing = await notInSnapshot(dir, rels)
    if (missing.length === 0) return
    const more = missing.length > 20 ? ` and ${missing.length - 20} more` : ''
    throw createError(
        'NOT_IN_SNAPSHOT',
        `nothing changed: the vault snapshot does not hold ${missing.slice(0, 20).join(', ')}${more}, so the edit could not be undone. To make it anyway, set vault.backupOnSave to false first`,
        409,
    )
}

/** The snapshot a task archive starts from. The lines it removes are kept only there, so without one
 *  nothing is archived, whatever `vault.backupOnSave` says. */
export async function snapshotBeforeArchive(dir: string): Promise<void> {
    try {
        await commitVault(dir, snapshotMessage())
    } catch (e) {
        // a shell error says what went wrong only in its stderr
        const said = (e as { stderr?: Buffer }).stderr?.toString().trim() || (e as Error).message
        const why = Bun.which('git', { PATH: process.env.PATH ?? '' }) ? said : 'git is not installed'
        throw createError(
            'BACKUP_FAILED',
            `nothing archived and no line removed, as the vault snapshot failed: ${why}`,
            409,
        )
    }
}
