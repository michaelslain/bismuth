// Saves the pictures a clipped page shows into the vault, so the note keeps them when the site
// removes them. A picture that does not download stays linked to the web, as it would be without
// this step: a save never fails because of a picture.
import { lstat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createFileAtomic } from '../atomicWrite'
import { makeFolderFor, removeChecked } from '../checkedWrite'
import { stripCode } from '../wikilinks'
import { fetchImage, IMAGE_TYPES, type FetchedImage } from './fetchPage'
import { firstMissing, removeMade } from '../newNoteFile'
import { markedCreate, type WriteMarks } from '../selfWriteMarks'

/** The download step and its time limit. Tests replace them. */
export const clipImagesDeps = { fetchImage, imagesMs: 60_000 }

/** Pictures past this many in one page stay linked. */
export const MAX_IMAGES = 100
/** Bytes of pictures one page may add to the vault; the pictures past it stay linked. */
const MAX_IMAGES_BYTES = 200 * 1024 * 1024
const AT_ONCE = 6

// `![alt](https://… "title")` as the page converter writes it (the alt may hold escaped brackets,
// the address balanced parentheses, as a Wikipedia file name does), and `<img src="https://…">`
// in a table kept as HTML.
const MD_IMAGE = /(!\[(?:\\.|[^\]\\\n])*\]\()(https?:\/\/(?:[^()\s]|\([^()\s]*\))+)((?:[ \t]+"(?:\\.|[^"\\\n])*")?\))/g
const HTML_IMAGE = /(<img\b[^>]*?\bsrc=")(https?:\/\/[^"\s]+)(")/gi
// What a markdown image address may hold without brackets around it.
const PLAIN_ADDRESS = /^[^\s()<>"]+$/

export type KeepImagesOptions = {
    /** The page's address, sent as the Referer: some sites serve a picture only to their pages. */
    pageUrl: string
    /** Vault-relative folder the pictures go in (`''` is the vault root). */
    folder: string
    /** The note's file name; the pictures are named after it. */
    name: string
    /** Whether a file may be created at this vault-relative path. */
    writable: (rel: string) => boolean
    /** Throws when the folder, once made, is not one a save may write to: it can turn into a link
     *  out of the vault while the pictures download. */
    checkFolder?: () => Promise<void>
    /** Told of each picture before and after it is written. */
    marks?: WriteMarks
}

export type KeptImages = {
    markdown: string
    /** Vault-relative paths of the pictures written. */
    written: string[]
    /** Removes what was written, and the folders made for it. */
    undo: () => Promise<void>
}

type Hit = { at: number; length: number; head: string; url: string; tail: string }

/** Every picture address in `markdown`'s prose, in order. Code is left as written. */
function findImages(markdown: string): Hit[] {
    const prose = stripCode(markdown)
    const hits: Hit[] = []
    for (const re of [MD_IMAGE, HTML_IMAGE])
        for (const m of prose.matchAll(re))
            hits.push({ at: m.index, length: m[0].length, head: m[1], url: m[2], tail: m[3] })
    hits.sort((a, b) => a.at - b.at)
    // A picture written inside another's alt text (an `<img>` in a markdown image) goes with that
    // one: it is not downloaded on its own.
    const out: Hit[] = []
    for (const h of hits) {
        const last = out[out.length - 1]
        if (!last || h.at >= last.at + last.length) out.push(h)
    }
    return out
}

/** A note name as the stem of a picture's file name: no spaces or characters a markdown address
 *  would need brackets for. */
export function pictureStem(name: string): string {
    return (
        name
            .replace(/[\s()<>"'%]+/g, '-')
            .replace(/-+/g, '-')
            .replace(/^-|-$/g, '') || 'picture'
    )
}

/** Downloads the pictures, a few at a time, until the page's byte budget or time is spent. */
async function downloadAll(urls: string[], referer: string): Promise<Map<string, FetchedImage>> {
    const got = new Map<string, FetchedImage>()
    const stop = new AbortController()
    // How long one page's pictures may take; the ones still coming stay linked.
    const timer = setTimeout(() => stop.abort(), clipImagesDeps.imagesMs)
    let next = 0
    let bytes = 0
    const worker = async () => {
        while (next < urls.length && !stop.signal.aborted && bytes < MAX_IMAGES_BYTES) {
            const url = urls[next++]
            try {
                const image = await clipImagesDeps.fetchImage(url, referer, {
                    maxBytes: MAX_IMAGES_BYTES - bytes,
                    signal: stop.signal,
                })
                if (bytes + image.bytes.length > MAX_IMAGES_BYTES) continue
                bytes += image.bytes.length
                got.set(url, image)
            } catch {
                // stays linked
            }
        }
    }
    try {
        await Promise.all(Array.from({ length: Math.min(AT_ONCE, urls.length) }, worker))
    } finally {
        clearTimeout(timer)
    }
    return got
}

/** Downloads each distinct picture `markdown` links to, writes it to `opts.folder` as
 *  `<name>-<n>.<ext>` (never over an existing file), and points the note at the copy. */
export async function keepImages(
    vault: string,
    markdown: string,
    opts: KeepImagesOptions,
): Promise<KeptImages> {
    const hits = findImages(markdown)
    const urls = [...new Set(hits.map(h => h.url))].slice(0, MAX_IMAGES)
    const nothing = { markdown, written: [], undo: async () => {} }
    if (urls.length === 0) return nothing
    const got = await downloadAll(urls, opts.pageUrl)
    if (got.size === 0) return nothing

    const absFolder = resolve(vault, opts.folder)
    const written: string[] = []
    let firstMade: string | undefined
    const undo = async () => {
        for (const rel of written)
            try {
                removeChecked(resolve(vault, rel))
            } catch {
                // gone already, or its folder leads elsewhere by now
            }
        await removeMade(absFolder, firstMade)
    }
    const stem = pictureStem(opts.name)
    const local = new Map<string, string>()
    let n = 1
    // A picture that cannot be written stays linked, like one that did not download: the note is
    // still saved.
    try {
        // Known before the mkdir, so a mkdir that fails halfway is undone too.
        firstMade = await firstMissing(absFolder)
        const { type } = [...got.values()][0]!
        makeFolderFor(resolve(absFolder, `${stem}-${n}.${IMAGE_TYPES[type]}`), { replaces: true })
        await opts.checkFolder?.()
        for (const url of urls) {
            const image = got.get(url)
            if (!image) continue
            const ext = IMAGE_TYPES[image.type]
            for (; ; n++) {
                const file = `${stem}-${n}.${ext}`
                const rel = opts.folder ? `${opts.folder}/${file}` : file
                if (!opts.writable(rel)) break
                const abs = resolve(absFolder, file)
                if (await lstat(abs).then(() => true, () => false)) continue
                const made = await markedCreate(opts.marks, rel, () => createFileAtomic(abs, image.bytes, { check: { replaces: true } }))
                if (!made) continue
                written.push(rel)
                // An address with a space would end the markdown image early; the app also finds a
                // picture by its file name alone.
                local.set(url, PLAIN_ADDRESS.test(rel) ? rel : file)
                n++
                break
            }
        }
    } catch {
        await undo()
        return nothing
    }
    if (written.length === 0) {
        await undo()
        return nothing
    }

    let out = ''
    let from = 0
    for (const h of hits) {
        const rel = local.get(h.url)
        if (!rel) continue
        out += markdown.slice(from, h.at) + h.head + rel + h.tail
        from = h.at + h.length
    }
    return { markdown: out + markdown.slice(from), written, undo }
}
