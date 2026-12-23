// The memory package's temp-then-rename write (it imports nothing from core).
import { open, readlink, realpath, rename, stat, unlink, mkdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

let seq = 0

/** The file a write to `path` lands in: a symlink's target, existing or not, else `path` itself. */
async function writeTarget(path: string): Promise<string> {
    try {
        return await realpath(path)
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
        const link = await readlink(path).catch(() => null)
        return link === null ? path : resolve(dirname(path), link)
    }
}

/** Give `path` new contents, the old ones whole until the new ones are on the disk. A symlink stays
 *  a link and an existing file keeps its mode. The temp file is dot-prefixed, so loaders skip it. */
export async function replaceFile(path: string, data: string): Promise<void> {
    const target = await writeTarget(path)
    const folder = dirname(target)
    await mkdir(folder, { recursive: true })
    const mode = await stat(target).then(
        s => s.mode & 0o7777,
        () => null,
    )
    const tmp = join(folder, `.${process.pid}.${seq++}.tmp`)
    try {
        const fh = await open(tmp, 'w')
        try {
            await fh.writeFile(data)
            if (mode !== null) await fh.chmod(mode)
            await fh.sync()
        } finally {
            await fh.close()
        }
        await rename(tmp, target)
    } catch (e) {
        await unlink(tmp).catch(() => {})
        throw e
    }
    // put the rename on the disk too; some file systems cannot sync a folder
    const dirHandle = await open(folder, 'r').catch(() => null)
    await dirHandle?.sync().catch(() => {})
    await dirHandle?.close()
}
