// The walk of a folder that the vault's files, its notes and what looks for hidden text go by. Apart from files.ts, which
// brings the bases and tasks with it.
import type { Dirent } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'

/** Recursively walk a directory tree, filtering entries based on a filter function.
 *
 * Filter function signature:
 * - Returns `true` to include the entry (data: undefined)
 * - Returns `false` to skip the entry
 * - Returns `{ data: ... }` to include the entry with attached data
 *
 * Directories are always recursed; filtering only applies to whether they're included in results.
 */
export async function walkDir<T>(
    absRoot: string,
    filter: (entry: Dirent, rel: string) => boolean | { data: T },
    allowDot: (rel: string) => boolean = () => false,
): Promise<Array<{ name: string; rel: string; isDir: boolean; data?: T }>> {
    const out: Array<{ name: string; rel: string; isDir: boolean; data?: T }> =
        []

    const walk = async (absDir: string, relDir: string) => {
        let entries: Dirent[]
        try {
            entries = await readdir(absDir, { withFileTypes: true })
        } catch {
            return
        }

        for (const d of entries) {
            const rel = relDir ? `${relDir}/${d.name}` : d.name
            // Hidden entries are skipped unless explicitly allowed. `allowDot` opts in
            // specific system roots (.settings / .daemon) so they show in the sidebar
            // while their internal dot-state (e.g. .daemon/crons/.last-fired.json) stays
            // hidden and the knowledge graph (listMarkdown, dot:false) is unaffected.
            if (d.name.startsWith('.') && !allowDot(rel)) continue

            if (d.isDirectory()) {
                const result = filter(d, rel)
                if (
                    result === true ||
                    (typeof result === 'object' && result.data !== undefined)
                ) {
                    out.push({
                        name: d.name,
                        rel,
                        isDir: true,
                        data:
                            typeof result === 'object'
                                ? result.data
                                : undefined,
                    })
                }
                await walk(join(absDir, d.name), rel)
            } else {
                const result = filter(d, rel)
                if (
                    result === true ||
                    (typeof result === 'object' && result.data !== undefined)
                ) {
                    out.push({
                        name: d.name,
                        rel,
                        isDir: false,
                        data:
                            typeof result === 'object'
                                ? result.data
                                : undefined,
                    })
                }
            }
        }
    }

    await walk(absRoot, '')
    return out
}
