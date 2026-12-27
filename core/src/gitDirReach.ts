// Whether a repo's git folder leads out of itself. Git appends to its logs, writes its objects and
// refs and rewrites its index through whatever links stand in their place, so a snapshot into such a
// folder would write into another repo, or over a file that is no part of one.
import { readdirSync, readlinkSync, realpathSync, type Dirent } from 'node:fs'
import { join } from 'node:path'
import { isUnderPath } from './posixPath'

/** What a snapshot never writes: a link here is often the person's own (hooks they share). */
const NOT_WRITTEN = ['hooks', 'config', 'config.worktree', 'description', 'modules', 'annex', 'info/attributes']

/** The first link in the git folder `gitDir`, or in `commonDir` where its refs and objects are, that
 *  leads out of both, with where it leads. Null when there is none. Both are real paths. Throws on a
 *  folder it may not list. */
export function gitDirLeak(gitDir: string, commonDir: string): { link: string; to: string } | null {
    const roots = [...new Set([gitDir, commonDir])]
    const notWritten = roots.flatMap(r => NOT_WRITTEN.map(n => join(r, n)))
    // where a link may not lead either: this walk does not look at everything in there
    const unseen = [...notWritten, ...roots.map(r => join(r, 'objects'))]
    /** Where the link at `path` leads, or null when that is a place this walk looks at too. */
    const leadsOut = (path: string): string | null => {
        let to: string
        try {
            to = realpathSync.native(path)
        } catch {
            // nothing there yet, and git would make it. HEAD may name an unborn branch this way.
            const named = readlinkSync(path)
            return roots.some(r => path === join(r, 'HEAD')) && /^refs\/heads\/[^.][^/]*$/.test(named) ? null : named
        }
        return roots.some(r => isUnderPath(to, r)) && !unseen.some(n => isUnderPath(to, n) || isUnderPath(n, to)) ? null : to
    }
    const walk = (dir: string, depth: number, objects: boolean): { link: string; to: string } | null => {
        let entries: Dirent[]
        try {
            entries = readdirSync(dir, { withFileTypes: true })
        } catch (e) {
            if ((e as { code?: string }).code === 'ENOENT') return null // another git just removed it
            throw e
        }
        for (const e of entries) {
            const path = join(dir, e.name)
            if (notWritten.includes(path)) continue
            if (e.isSymbolicLink()) {
                // packs are made whole and renamed into place, never written through
                if (objects && e.name.startsWith('pack-')) continue
                const to = leadsOut(path)
                if (to !== null) return { link: path, to }
            } else if (e.isDirectory()) {
                // so are single objects, and there can be thousands
                if (objects && /^[0-9a-f]{2}$/.test(e.name)) continue
                const found = walk(path, depth + 1, objects || (depth === 0 && e.name === 'objects'))
                if (found) return found
            }
        }
        return null
    }
    for (const root of roots) {
        const found = walk(root, 0, false)
        if (found) return found
    }
    return null
}
