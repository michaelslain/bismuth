// A PDF's extracted page texts, kept on disk so a boot reads them instead of running pdf.js again.
// One JSON file per PDF under bismuthHome('cache', 'pdf-text', sha1(vault)), named by sha1(path) and
// holding `{ v, path, sig, pages }`; `sig` is `${size}:${mtimeMs}` of the PDF it was read from and `v` the
// entry format, raised whenever the extraction changes what it returns, so an unchanged PDF is read again.
// A read failure, a sig mismatch or another `v` is a miss; nothing here throws. node:fs and node:crypto
// load dynamically: a runtime without them (no Node APIs) gets "no cache" instead of a load failure.
import { bismuthHome } from './bismuthHome'

const FORMAT = 1

async function dirFor(vault: string) {
    const { createHash } = await import('node:crypto')
    return bismuthHome('cache', 'pdf-text', createHash('sha1').update(vault).digest('hex'))
}

async function fileFor(vault: string, path: string) {
    const { createHash } = await import('node:crypto')
    const { join } = await import('node:path')
    return join(await dirFor(vault), `${createHash('sha1').update(path).digest('hex')}.json`)
}

export async function readCachedPageTexts(vault: string, path: string, sig: string): Promise<string[] | null> {
    try {
        const { readFile } = await import('node:fs/promises')
        const got = JSON.parse(await readFile(await fileFor(vault, path), 'utf8')) as {
            v?: unknown
            path?: unknown
            sig?: unknown
            pages?: unknown
        }
        if (got.v !== FORMAT || got.path !== path || got.sig !== sig) return null
        if (!Array.isArray(got.pages) || !got.pages.every(p => typeof p === 'string')) return null
        return got.pages as string[]
    } catch {
        return null
    }
}

export async function writeCachedPageTexts(vault: string, path: string, sig: string, pages: string[]): Promise<void> {
    try {
        const { mkdir, rename, writeFile } = await import('node:fs/promises')
        const { dirname } = await import('node:path')
        const file = await fileFor(vault, path)
        await mkdir(dirname(file), { recursive: true })
        const tmp = `${file}.${process.pid}.tmp`
        await writeFile(tmp, JSON.stringify({ v: FORMAT, path, sig, pages }))
        await rename(tmp, file)
    } catch {}
}

export async function dropCachedPageTexts(vault: string, path: string): Promise<void> {
    try {
        const { rm } = await import('node:fs/promises')
        await rm(await fileFor(vault, path), { force: true })
    } catch {}
}

/** Drop every entry of `vault` whose PDF is not in `keep` (vault-relative paths), and any entry that
 *  cannot be read: a PDF deleted while core was not running leaves its entry behind otherwise. */
export async function prunePageTexts(vault: string, keep: Iterable<string>): Promise<void> {
    try {
        const { readdir, readFile, rm } = await import('node:fs/promises')
        const { join } = await import('node:path')
        const dir = await dirFor(vault)
        const live = new Set(keep)
        for (const name of await readdir(dir)) {
            if (!name.endsWith('.json')) continue
            const file = join(dir, name)
            let path: unknown
            try {
                path = (JSON.parse(await readFile(file, 'utf8')) as { path?: unknown }).path
            } catch {}
            if (typeof path !== 'string' || !live.has(path)) await rm(file, { force: true })
        }
    } catch {}
}
