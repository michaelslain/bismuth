// daemon/src/lib/ownFolder.ts
// How the daemon writes in its folders in `<vault>/.daemon`, by the rule of core/src/daemonFolders.ts: in none that a link
// leads out of the vault, unless the person allowed it. The person is told once of each folder it does not write in.
import { closeSync, constants, mkdirSync, writeFileSync } from 'node:fs'
import { basename, relative } from 'node:path'
import { replaceHere } from '../../../core/src/atomicWrite.ts'
import { openAt } from '../../../core/src/checkedWrite.ts'
import { createDaemonPage } from '../../../core/src/daemonPages.ts'
import { allowCommand, inDaemonFolder, isLedInside, mayDaemonWriteIn, stopsWithout } from '../../../core/src/daemonFolders.ts'
import { toPosix } from '../../../core/src/posixPath.ts'
import { leadsTo } from '../../../core/src/visibility.ts'
import type { VaultContext } from './config'
import { notify } from './platform'
import { readVaultSettingsDoc } from './vaultSettings'

/** What tests swap for a fake: the desktop notice. */
export const ownFolderSeams = { notify }

/** Whether the daemon may write in the folder whose real place is `real`. */
export const mayWriteIn = (ctx: VaultContext, real: string): boolean => mayDaemonWriteIn(ctx.root, real)

/** The notices {@link tell} has started and not sent yet. */
let sending: Promise<unknown> = Promise.resolve()

/** Once every notice started so far is sent, or left out. */
export const noticesSettled = (): Promise<unknown> => sending

/** The folders the person was told of since the daemon started. */
const told = new Set<string>()

/** Says once, in the service log and on a page of the inbox, that `dir` is not written in, and what to do about it. */
function tell(ctx: VaultContext, dir: string): void {
    const key = `${ctx.root}\0${dir}`
    if (told.has(key)) return
    told.add(key)
    const rel = toPosix(relative(ctx.root, dir))
    // no yes covers a hidden folder of the vault itself
    const isInside = isLedInside(ctx.root, rel)
    const where = isInside ? 'leads to a folder of the vault that is hidden, or may be while Bismuth cannot read what a vault hides' : 'leads out of the vault'
    const what = `${rel} is a link that ${where}, so the daemon saves none of what it keeps there and starts no work that needs it`
    console.error(`[${ctx.name}] ${what}. Remove the link, or ${isInside ? 'repair what cannot be read' : `run in the vault: ${allowCommand(rel)}`}`)
    if (filePage(ctx, rel, isInside)) return
    // the inbox leads out as well
    const sent = readVaultSettingsDoc(ctx.root)
        .then(doc => {
            if ((doc as { daemon?: { notifications?: unknown } } | null)?.daemon?.notifications !== true) return
            const todo = isInside ? 'Remove the link, or repair what cannot be read' : `To allow it: ${allowCommand(rel)}`
            ownFolderSeams.notify(`${ctx.name}: a daemon folder is a link`, `${what}. ${todo}`)
        })
        .catch(() => {})
    sending = Promise.all([sending, sent])
}

/** Files the page of {@link tell}, which is announced like any other. False when it cannot be written. */
function filePage(ctx: VaultContext, rel: string, isInside: boolean): boolean {
    if (!mayWriteIn(ctx, leadsTo(ctx.pagesDir))) return false
    const slug = `linked-folder-${rel.replace(/[^a-z0-9]+/gi, '-').replace(/^-/, '')}-${new Date().toISOString().slice(0, 10)}`
    const until = `Until then: ${stopsWithout(rel)}`
    const body = isInside
        ? [`\`${rel}\` is a link to a folder of your vault that is hidden, or may be while Bismuth cannot read what one of your vaults hides. The daemon saves nothing there, because a script could have made the link.`, until, 'Delete the link, or repair what cannot be read, to have the daemon work again.']
        : [
              `\`${rel}\` is a link to a folder outside your vault. The daemon saves nothing there until you allow it, because a script could have made the link.`,
              until,
              `If the link is yours, run this in a terminal, in your vault:\n\n\`\`\`\n${allowCommand(rel)}\n\`\`\``,
              'If it is not, delete the link.',
          ]
    const title = isInside ? 'A daemon folder leads into your notes' : 'A daemon folder leads out of your vault'
    try {
        createDaemonPage(ctx.root, { slug, title, body: body.join('\n\n'), source: 'bismuth' })
        return true
    } catch (e) {
        // told earlier today, before the daemon started again
        return (e as { code?: unknown }).code === 'EEXIST'
    }
}

/** Whether `dir` is a folder the daemon may write in now. When it is not, the person is told, once. */
export function isOwnFolder(ctx: VaultContext, dir: string): boolean {
    const isOwn = mayWriteIn(ctx, leadsTo(dir))
    if (isOwn) told.delete(`${ctx.root}\0${dir}`)
    else tell(ctx, dir)
    return isOwn
}

/** Runs `work` standing in `dir`, which is made when it is missing. Throws, with nothing written, where {@link isOwnFolder}
 *  is false. `work` names files by their bare names and waits for nothing. */
export function inOwnFolder<T>(ctx: VaultContext, dir: string, work: () => T): T {
    const refusal = () => new Error(`${dir} leads out of the vault`)
    if (!isOwnFolder(ctx, dir)) throw refusal()
    mkdirSync(dir, { recursive: true })
    const done = inDaemonFolder(ctx.root, dir, work)
    if (!done) throw refusal()
    return done.result
}

/** Writes the file at `path`, in `dir`, whole or not at all. A link there is replaced. */
export function writeOwn(ctx: VaultContext, dir: string, path: string, text: string): void {
    inOwnFolder(ctx, dir, () => replaceHere(basename(path), text))
}

/** Adds `text` to the file at `path`, in `dir`. Throws for a link there. */
export function appendOwn(ctx: VaultContext, dir: string, path: string, text: string): void {
    inOwnFolder(ctx, dir, () => {
        const fd = openAt(basename(path), true, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND)
        try {
            writeFileSync(fd, text)
        } finally {
            closeSync(fd)
        }
    })
}
