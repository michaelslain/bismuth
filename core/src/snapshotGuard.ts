// The check behind a bulk edit whose only undo is the vault snapshot (replace, task archive). It
// reads settings, so it stays out of backup.ts, which the daemon compiles.
import { existsSync, realpathSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { commitVault, gitEnv, gitSetup, runGit, snapshotMessage, snapshotsLeaveFolder } from './backup'
import { createError } from './error'
import { readSettings } from './settings'

type Missing = {
    rel: string
    /** The filter the file goes through, when that is one only the folder's own git settings name, and
     *  so is not run: the commit may hold what the filter once made of the file. */
    filter?: string
}

/** The setting that names the program of filter `name`, of those `blocked`. Git runs `process` first. */
const programOf = (name: string, blocked: string[]) =>
    ['process', 'clean'].map(kind => `filter.${name}.${kind}`).find(key => blocked.includes(key))

/** The `rels` whose contents on disk the last commit does not hold: ignored, inside a repo of
 *  their own, left out of the snapshot, or changed since. */
async function notInSnapshot(dir: string, rels: string[]): Promise<{ missing: Missing[]; blocked: string[] }> {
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
    const missing: Missing[] = []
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
        else missing.push({ rel })
    }
    const { env, programs } = gitSetup(dir) // hash-object reads the files through their filters
    const changed: typeof held = []
    for (let i = 0; i < held.length; i += 200) {
        const some = held.slice(i, i + 200)
        const hash = (files: typeof held) => runGit(dir, ['hash-object', '--', ...files.map(h => h.real)], env)
        const r = await hash(some)
        // one file whose filter fails stops the whole call
        const now = r.code === 0 ? r.out.split('\n') : []
        if (r.code !== 0) for (const h of some) now.push((await hash([h])).out.trim())
        changed.push(...some.filter((h, j) => now[j] !== h.sha))
    }
    const { blocked } = programs
    const notRun = blocked.some(key => /^filter\..*\.(clean|process)$/s.test(key))
    for (let i = 0; i < changed.length; i += 200) {
        const some = changed.slice(i, i + 200)
        // three fields a file: its path, the attribute, the value
        const said = notRun
            ? (await runGit(dir, ['check-attr', '-z', 'filter', '--', ...some.map(h => h.real)], env)).out.split('\0')
            : []
        for (const [j, h] of some.entries()) {
            const filter = said[j * 3 + 2]
            missing.push(filter && programOf(filter, blocked) ? { rel: h.rel, filter } : { rel: h.rel })
        }
    }
    return { missing, blocked }
}

/** What to say of the files among `missing` whose filter is not run: which filter, and the ways on. */
async function filtersNotRun(dir: string, missing: Missing[], blocked: string[]): Promise<string> {
    const names = [...new Set(missing.flatMap(m => m.filter ?? []))]
    let said = ''
    for (const name of names) {
        const files = missing.filter(m => m.filter === name).map(m => m.rel)
        const key = programOf(name, blocked)!
        const required = await runGit(dir, ['config', '--type=bool', '--get', `filter.${name}.required`], gitEnv(dir))
        // the folder chose the name: only a plain one is repeated, or put in a command to copy
        const plain = /^[\w.-]+$/.test(name)
        said +=
            `. ${plain ? `The git filter "${name}"` : 'A git filter with an unusual name'} is not run for ${listed(files)}, ` +
            "as only this folder's own git settings name it, and the snapshot may still hold what it stored before. " +
            `To have it run, name it in your own git settings${plain ? `: git config --global ${key} "<command>"` : ''}` +
            // a required filter that is not run keeps the file out of every snapshot
            (required.out.trim() === 'true' ? '' : '. To have a file stored without it, change and save the file')
    }
    return said
}

const listed = (files: string[]) =>
    files.slice(0, 20).join(', ') + (files.length > 20 ? ` and ${files.length - 20} more` : '')

/** For an edit whose only undo is the snapshot just taken: throws, naming the files, when the
 *  snapshot does not hold one of `rels` as it is now. Asks nothing of a vault with backup
 *  switched off or with no repo. */
export async function requireInSnapshot(dir: string, rels: string[]): Promise<void> {
    if (rels.length === 0 || !existsSync(join(dir, '.git'))) return
    const data = (await readSettings(dir))?.data as { vault?: { backupOnSave?: unknown } } | undefined
    if (data?.vault?.backupOnSave === false) return
    // the last commit is then another project's, and no way back for this folder
    const leaves = await snapshotsLeaveFolder(dir)
    if (leaves !== null)
        throw createError(
            'NOT_IN_SNAPSHOT',
            `nothing changed: this folder gets no snapshots, so the edit could not be undone: ${leaves}. To make it anyway, set vault.backupOnSave to false first`,
            409,
        )
    const { missing, blocked } = await notInSnapshot(dir, rels)
    if (missing.length === 0) return
    throw createError(
        'NOT_IN_SNAPSHOT',
        `nothing changed: the vault snapshot does not hold ${listed(missing.map(m => m.rel))}, so the edit could not be undone` +
            `${await filtersNotRun(dir, missing, blocked)}. To make it anyway, set vault.backupOnSave to false first`,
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
