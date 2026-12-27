import { statSync } from 'node:fs'
import { join } from 'node:path'

/** Which file `rel` is, not where it is: the same after a rename or a write in place, another once a
 *  different file stands at the path. The birth time is in it because a file system may hand a deleted
 *  file's number to the next one. Null when nothing is there. */
export function fileIdOf(root: string, rel: string): string | null {
    try {
        const s = statSync(join(root, rel))
        return `${s.dev}:${s.ino}:${s.birthtimeMs}`
    } catch {
        return null
    }
}

const followers = new Set<(from: string, to: string) => void>()

/** Hear of every file this process saves by putting a new one in its place (highlights, moved pages): the
 *  id changes and the file is the same one to a person. */
export function onFileReplaced(cb: (from: string, to: string) => void): void {
    followers.add(cb)
}

/** Run a save of `rel` that may replace the file, and tell the followers its new id. */
export async function keepingFileId(root: string, rel: string, save: () => Promise<void>): Promise<void> {
    const from = followers.size ? fileIdOf(root, rel) : null
    await save()
    const to = from && fileIdOf(root, rel)
    if (from && to && from !== to) for (const tell of followers) tell(from, to)
}
