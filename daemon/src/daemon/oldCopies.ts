// The `.replaced-<time>` copies that the guard of a cron run leaves beside cron and process files (definitionGuard.ts)
// go away by themselves, once they are old.
import { lstatSync, readdirSync, rmSync } from 'node:fs'
import { join, relative } from 'node:path'
import { inDaemonFolder } from '../../../core/src/daemonFolders.ts'
import { beginUserWrite } from '../../../core/src/daemonRuns/userWrites.ts'
import { COPY_RETENTION_DAYS, type VaultContext } from '../lib/config.ts'

const DAY_MS = 24 * 3600_000

/** The names the guard gives, with the time in milliseconds. */
const COPY = /^.+\.replaced-(\d{13})(?:-\d+)?$/
/** In `.daemon` itself, only a copy of the folder of the processes is the guard's. */
const FOLDER_COPY = /^processes\.replaced-(\d{13})(?:-\d+)?$/

/** Whether something in `path`, itself included, changed after `since`: the person works on it. Follows no link. */
function isTouched(path: string, since: number): boolean {
    const at = lstatSync(path)
    return at.mtimeMs > since || (at.isDirectory() && readdirSync(path).some(f => isTouched(join(path, f), since)))
}

/** Deletes the copies in the crons and processes folders that were made more than {@link COPY_RETENTION_DAYS} ago and not
 *  changed since. Never throws. */
export function dropOldCopies(ctx: VaultContext, now = Date.now()): void {
    const since = now - COPY_RETENTION_DAYS * DAY_MS
    const folders: [string, RegExp][] = [
        [ctx.cronsDir, COPY],
        [ctx.processesDir, COPY],
        [ctx.daemonDir, FOLDER_COPY],
    ]
    for (const [dir, name] of folders)
        try {
            const oldHere = () => readdirSync('.').filter(f => Number(name.exec(f)?.[1] ?? now) < since && !isTouched(f, since))
            const old = inDaemonFolder(ctx.root, dir, oldHere)?.result ?? []
            if (old.length === 0) continue
            // noted as no write of a run's that is being recorded
            const ended = beginUserWrite(ctx.root, old.map(f => relative(ctx.root, join(dir, f))))
            // looked for again, by the folder that this process then stands in
            inDaemonFolder(ctx.root, dir, () => {
                for (const f of oldHere()) rmSync(f, { recursive: true, force: true })
            })
            ended?.()
            console.log(`[${ctx.name}] deleted ${old.length} kept cop${old.length === 1 ? 'y' : 'ies'} older than ${COPY_RETENTION_DAYS} days in ${relative(ctx.root, dir)}`)
        } catch (e) {
            console.error(`[${ctx.name}] old copies in ${dir} were not deleted: ${e instanceof Error ? e.message : String(e)}`)
        }
}
