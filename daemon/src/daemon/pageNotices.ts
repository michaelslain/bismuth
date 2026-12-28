// The daemon's desktop notice for a new inbox page. Every way a page gets filed ends here: a cron
// run checks when it ends, and the vault's file watcher checks after any burst under
// `.daemon/pages/` (`bismuth page create`, the app's create route, the email bridge, an agent
// writing the file by hand). One per-vault set of slugs already seen means each page is announced
// once, whichever path noticed it first.
import { notify } from '../lib/platform'
import { readVaultSettingsDoc } from '../lib/vaultSettings'
import { parseFrontmatter } from '../lib/frontmatter'
import type { VaultContext } from '../lib/config.ts'
import { readPageFiles } from '../../../core/src/daemonPages.ts'

/** settings.daemon.notifications, read straight from the vault's `.settings` at send time so a
 *  toggle reaches the very next notice. Only an explicit `true` is on: absent, malformed or
 *  unreadable is off. */
export async function notificationsEnabled(root: string): Promise<boolean> {
    try {
        const doc = (await readVaultSettingsDoc(root)) as {
            daemon?: Record<string, unknown>
        } | null
        return doc?.daemon?.notifications === true
    } catch {
        return false
    }
}

/** Page slugs already seen per vault root: present when the brain started, or announced since. */
const seen = new Map<string, Set<string>>()

/** Record the pages already in the inbox, so only pages filed after this are announced. A no-op
 *  once the vault is seeded, and while `.daemon/pages` leads to files that are no pages: those kept
 *  there before are not new when it is back. */
export async function seedPageNotices(ctx: VaultContext): Promise<void> {
    if (seen.has(ctx.root)) return
    const pages = readPageFiles(ctx.root)
    if (pages) seen.set(ctx.root, new Set(pages.keys()))
}

/** Drop a vault's seen set (its brain stopped). */
export function forgetPageNotices(ctx: VaultContext): void {
    seen.delete(ctx.root)
}

/** Does this inbox-page path (vault-relative, posix) sit under `.daemon/pages`? */
export function isPagesPath(rel: string): boolean {
    return rel === '.daemon/pages' || rel.startsWith('.daemon/pages/')
}

export interface AnnounceOptions {
    /** Posts the notice; the OS notification by default. */
    send?: (title: string, body: string) => void
    /** True for a cron that posts its own per-run notice (`notify: true`): a page whose `source`
     *  is `cron:<that file>` is left to it. */
    selfNotifyingCron?: (file: string) => Promise<boolean>
}

/** One desktop notice per inbox page not seen before. A vault not yet seeded is seeded silently.
 *  A page filed while notifications are off is marked seen, so turning them on later does not
 *  announce the backlog. Returns the slugs announced. */
export async function announceNewPages(
    ctx: VaultContext,
    opts: AnnounceOptions = {},
): Promise<string[]> {
    const known = seen.get(ctx.root)
    if (!known) {
        await seedPageNotices(ctx)
        return []
    }
    const fresh = [...(readPageFiles(ctx.root) ?? [])]
        .filter(([slug]) => !known.has(slug))
        .sort(([a], [b]) => (a < b ? -1 : 1))
    // Claimed before any await, so two checks racing on one burst never announce a page twice.
    for (const [slug] of fresh) known.add(slug)
    if (fresh.length === 0 || !(await notificationsEnabled(ctx.root))) return []

    const send = opts.send ?? notify
    const announced: string[] = []
    for (const [slug, text] of fresh) {
        let title = slug
        try {
            const { frontmatter } = parseFrontmatter(text)
            const source =
                typeof frontmatter.source === 'string'
                    ? frontmatter.source.trim()
                    : ''
            if (
                source.startsWith('cron:') &&
                opts.selfNotifyingCron &&
                (await opts.selfNotifyingCron(source.slice(5)))
            )
                continue
            title = frontmatter.title?.trim() || slug
        } catch {}
        announced.push(slug)
        send(`${ctx.name}: ${title}`, 'New in your inbox')
    }
    return announced
}
