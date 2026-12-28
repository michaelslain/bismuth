// daemon/src/lib/ownFolder.ts
// The folders in `<vault>/.daemon` where the daemon writes what it goes by: the state of the crons, the activity log, the
// state of pages and buttons. A script that a session runs can leave a link in place of one, and the daemon works
// outside every sandbox. So it writes in no folder that a link leads out of the vault, unless the person allowed
// writes there (core/src/outsideWriteStore.ts). A `.daemon` that is kept elsewhere as a whole is their arrangement.
import { closeSync, constants, mkdirSync, writeFileSync } from 'node:fs'
import { basename, relative } from 'node:path'
import { replaceHere } from '../../../core/src/atomicWrite.ts'
import { openAt } from '../../../core/src/checkedWrite.ts'
import { createDaemonPage } from '../../../core/src/daemonPages.ts'
import { isAlwaysAllowed } from '../../../core/src/outsideWriteStore.ts'
import { standIn } from '../../../core/src/standIn.ts'
import { leadsTo, normalizeForCompare } from '../../../core/src/visibility.ts'
import type { VaultContext } from './config'
import { notify } from './platform'
import { readVaultSettingsDoc } from './vaultSettings'

/** What tests swap for a fake: the desktop notice. */
export const ownFolderSeams = { notify }

const isWithin = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`)

/** Whether the daemon may write in the folder whose real place is `real`. */
export function mayWriteIn(ctx: VaultContext, real: string): boolean {
    const at = normalizeForCompare(real)
    return [ctx.root, ctx.daemonDir].some(top => isWithin(at, normalizeForCompare(leadsTo(top)))) || isAlwaysAllowed(ctx.root, real)
}

/** The notices {@link tell} has started and not sent yet. */
let sending: Promise<unknown> = Promise.resolve()

/** Once every notice started so far is sent, or left out. */
export const noticesSettled = (): Promise<unknown> => sending

/** The folders the person was told of since the daemon started. */
const told = new Set<string>()

/** Says once, in the service log and on a page of the inbox, that `dir` is not written in, and how to allow it. */
function tell(ctx: VaultContext, dir: string): void {
    const key = `${ctx.root}\0${dir}`
    if (told.has(key)) return
    told.add(key)
    const rel = relative(ctx.root, dir)
    const what = `${rel} is a link that leads out of the vault, so the daemon saves none of what it keeps there and starts no work that needs it`
    console.error(`[${ctx.name}] ${what}. Remove the link, or run in the vault: bismuth link-writes allow ${rel}`)
    if (filePage(ctx, rel)) return
    // the inbox leads out as well
    const sent = readVaultSettingsDoc(ctx.root)
        .then(doc => {
            if ((doc as { daemon?: { notifications?: unknown } } | null)?.daemon?.notifications !== true) return
            ownFolderSeams.notify(`${ctx.name}: a folder leads out of the vault`, `${what}. To allow it: bismuth link-writes allow ${rel}`)
        })
        .catch(() => {})
    sending = Promise.all([sending, sent])
}

/** Files the page of {@link tell}, which is announced like any other. False when it cannot be written. */
function filePage(ctx: VaultContext, rel: string): boolean {
    if (!mayWriteIn(ctx, leadsTo(ctx.pagesDir))) return false
    const slug = `linked-folder-${rel.replace(/[^a-z0-9]+/gi, '-').replace(/^-/, '')}-${new Date().toISOString().slice(0, 10)}`
    const body = [
        `\`${rel}\` is a link to a folder outside your vault. The daemon saves nothing there until you allow it, because a script could have made the link.`,
        STOPS[basename(rel)] ?? 'What the daemon would save there is left out until then.',
        `If the link is yours, run this in a terminal, in your vault:\n\n\`\`\`\nbismuth link-writes allow ${rel}\n\`\`\``,
        'If it is not, delete the link.',
    ]
    try {
        createDaemonPage(ctx.root, { slug, title: 'A daemon folder leads out of your vault', body: body.join('\n\n'), source: 'bismuth' })
        return true
    } catch (e) {
        // told earlier today, before the daemon started again
        return (e as { code?: unknown }).code === 'EEXIST'
    }
}

/** What waits, by the name of the folder that leads out. */
const STOPS: Record<string, string> = {
    crons: 'Until then no cron runs in this vault. Runs you asked for wait.',
    logs: 'Until then no activity is logged, and what a run changes is not recorded, so it cannot be undone.',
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
    // judged again by where this process stands, since a script can lead `dir` elsewhere at any moment
    const done = standIn(dir, real => (mayWriteIn(ctx, real) ? { result: work() } : undefined))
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
