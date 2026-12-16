// The files an HTML page loads by relative address, read from beside it, for `bismuth render pdf`.
// The page renders in a browser that can reach none of this machine's files (core/src/render/
// renderPdf.ts), so the CLI reads them, under whatever the shell may read, and sends them along.
// `collectAssets` is pure over `read`, which answers undefined for a file it cannot read.
import { realpathSync } from 'node:fs'
import { dirname, posix, relative } from 'node:path'
import { findVaultRoot } from '../../core/src/findVaultRoot'
import { agentChannel, agentDenyEntries, type DenyEntry } from '../../core/src/visibilityFilter'
import { readDeniedIn } from '../../core/src/readDenied'

/** Relative addresses in HTML attributes and CSS (`src=`, `href=`, `poster=`, `url()`, `@import`). */
const REFS = [
    /\b(?:src|href|poster)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'>]+))/gi,
    /url\(\s*["']?([^"')]+?)["']?\s*\)/gi,
    /@import\s+["']([^"']+)["']/gi,
]

/** The most files a page may bring along. */
const MAX_FILES = 500

/** True for an address that names a file beside the page: no scheme, not protocol-relative, not a
 *  fragment. */
function isRelative(ref: string): boolean {
    return !/^[a-z][a-z0-9+.-]*:/i.test(ref) && !ref.startsWith('//') && !ref.startsWith('#') && ref.trim() !== ''
}

/** Every file `html` loads, directly or through its stylesheets, keyed by its path relative to the
 *  page's folder. An address that leaves that folder, or a file `read` cannot read, is left out. */
export function collectAssets(
    html: string,
    read: (rel: string) => Uint8Array | undefined,
): Record<string, Uint8Array> {
    const assets: Record<string, Uint8Array> = {}
    const queue: { text: string; dir: string }[] = [{ text: html, dir: '' }]
    while (queue.length > 0 && Object.keys(assets).length < MAX_FILES) {
        const { text, dir } = queue.shift()!
        const refs = [
            ...REFS.flatMap(re => [...text.matchAll(re)].map(m => (m[1] ?? m[2] ?? m[3])!)),
            // `srcset="a.png 1x, b.png 2x"`: each candidate's address.
            ...[...text.matchAll(/\bsrcset\s*=\s*["']([^"']+)["']/gi)].flatMap(m =>
                m[1]!.split(',').map(c => c.trim().split(/\s+/)[0]!),
            ),
        ]
        for (const raw of refs) {
                const ref = raw.trim().split(/[?#]/)[0]!
                if (!isRelative(ref)) continue
                let rel: string
                try {
                    // A root-absolute address resolves against the page origin, the page's folder.
                    const path = decodeURIComponent(ref)
                    rel = posix.normalize(path.startsWith('/') ? path : posix.join(dir, path)).replace(/^\/+/, '')
                } catch {
                    continue
                }
                if (rel.startsWith('..') || rel in assets) continue
                const bytes = read(rel)
                if (!bytes) continue
                assets[rel] = bytes
                if (rel.toLowerCase().endsWith('.css'))
                    queue.push({ text: new TextDecoder().decode(bytes), dir: posix.dirname(rel) === '.' ? '' : posix.dirname(rel) })
            }
    }
    return assets
}

/** Whether an agent may send the file at `path` to be rendered: it must really sit in a vault (a link
 *  beside the page may lead out of it, or into its hidden folder), and that vault must not hide it
 *  from the agent. The run's tool calls the CLI outside the agent's sandbox, so a file outside every
 *  vault is one the agent may not have been able to read. Always true for the owner. */
export function visibleToAgent(
    env: Record<string, string | undefined> = process.env,
): (path: string) => Promise<boolean> {
    if (!agentChannel(env)) return async () => true
    const deniedByVault = new Map<string, DenyEntry[]>()
    return async path => {
        let abs: string
        try {
            abs = realpathSync(path)
        } catch {
            return false
        }
        const vault = findVaultRoot(dirname(abs))
        if (!vault) return false
        if (!deniedByVault.has(vault)) deniedByVault.set(vault, await agentDenyEntries(vault, env))
        return !readDeniedIn(vault, deniedByVault.get(vault)!, relative(vault, abs))
    }
}
