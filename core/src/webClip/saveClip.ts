// Writes a converted web page into the vault as a new note.
import { realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import { stringify } from 'yaml'
import { AppError } from '../error'
import { todayISO } from '../dates'
import { loadAppConfig } from '../settings'
import { agentChannel, agentDenyEntries, isDeniedPath } from '../visibilityFilter'
import {
    cleanFolder,
    createNewNote,
    folderStays,
    refuseDotFolder,
    refuseHiddenFolder,
    safeFileName,
} from '../newNoteFile'
import { mayWriteAt } from '../outsideWrite'
import { fetchPage } from './fetchPage'
import { pageToNote } from './pageToNote'
import type { WriteMarks } from '../selfWriteMarks'
import { quietNote } from './quietNote'
import { keepImages } from './clipImages'

export type SavedClip = {
    /** Vault-relative path of the new note. */
    path: string
    title: string
    words: number
    /** Vault-relative paths of the pictures saved with it, when pictures are downloaded. */
    images?: string[]
}

/** What a saved page does with its pictures: `link` leaves them on the web, `download` saves each
 *  into the vault's attachment folder. */
export type ClipImages = 'link' | 'download'

export type SaveClipOptions = {
    url: string
    /** The page's HTML, already in hand. Absent: the page is fetched. */
    html?: string
    /** Overrides the page's own title. */
    title?: string
    /** Vault-relative folder; absent: the vault's `clip.folder` setting. */
    folder?: string
    /** Absent: the vault's `clip.images` setting. */
    images?: ClipImages
    /** The server's, so its watcher does not report the note and pictures as someone else's change. */
    marks?: WriteMarks
}

/** The two steps that touch a page. Tests replace them with fixtures. */
export const saveClipDeps = { fetchPage, pageToNote }

const DEFAULT_FOLDER = 'clippings'

/** Always creates a new file, never overwrites one. An agent may not save where it cannot see. */
export async function saveClip(
    vault: string,
    opts: SaveClipOptions,
): Promise<SavedClip> {
    const cfg = await clipConfig(vault)
    const folder = cleanFolder(opts.folder ?? cfg.folder)
    await refuseHiddenFolder(vault, folder)
    const root = await realpath(vault)
    await refuseDotFolder(root, folder)
    const stays = folderStays(vault, folder)

    let html = opts.html
    let source = opts.url
    if (html === undefined) {
        const page = await saveClipDeps.fetchPage(opts.url)
        html = page.html
        source = page.url
    }
    const host = hostOf(source)
    const page = await saveClipDeps.pageToNote(html, source)
    const title = opts.title?.trim() || page.title
    const name = safeFileName(title) || safeFileName(host) || 'web page'

    const images = opts.images ?? cfg.images
    const kept =
        images === 'download'
            ? await keepPictures(vault, root, page.markdown, {
                  pageUrl: source,
                  folder: cfg.attachments === '.' ? folder : cfg.attachments,
                  name,
                  marks: opts.marks,
              })
            : null

    let created: string
    try {
        const note = noteText(
            {
                title,
                source,
                author: page.author,
                site: page.site,
                published: page.published,
                saved: todayISO(),
            },
            kept?.markdown ?? page.markdown,
        )
        created = await createNewNote(vault, folder, name, note, undefined, stays, opts.marks)
    } catch (e) {
        await kept?.undo()
        throw e
    }
    const saved: SavedClip = { path: created, title, words: page.words }
    if (kept) saved.images = kept.written
    return saved
}

/** Downloads the page's pictures into `folder`, when that folder is one a save may write to. When
 *  it is not (hidden, out of an agent's sight, or a link out of the vault that no agent was allowed
 *  to write through), the pictures stay linked. */
async function keepPictures(
    vault: string,
    root: string,
    markdown: string,
    opts: { pageUrl: string; folder: string; name: string; marks?: WriteMarks },
) {
    let folder: string
    try {
        folder = cleanFolder(opts.folder)
        await refuseHiddenFolder(vault, folder)
        await refuseDotFolder(root, folder)
        if (!mayWriteAt(resolve(root, folder, 'picture'))) return null
    } catch {
        return null
    }
    const stays = folderStays(vault, folder)
    const channel = agentChannel()
    const entries = channel ? await agentDenyEntries(vault) : []
    return keepImages(vault, markdown, {
        pageUrl: opts.pageUrl,
        folder,
        name: opts.name,
        marks: opts.marks,
        writable: rel => !channel || !isDeniedPath(entries, rel),
        checkFolder: async () => {
            await refuseDotFolder(root, folder)
            stays()
        },
    })
}

function noteText(
    data: Record<string, string | undefined>,
    markdown: string,
): string {
    const lines = Object.entries(data)
        .filter(([, v]) => v)
        .map(([k, v]) => `${k}: ${yamlValue(v as string)}\n`)
    // The whole file is checked last, as a reader gets it.
    return quietNote(`---\n${lines.join('')}---\n\n${markdown.trim()}\n`)
}

// What a note reader acts on when it scans the whole file: a wikilink or embed, a comment, a tag,
// a memory reference, a line break (a line of its own can be a task or a fence).
const READER_TRIGGER = /\[\[|%%|(?:^|[\s(`])[#~]|[\r\n]/

/** A YAML scalar that round-trips through the frontmatter parser and holds nothing a note reader
 *  would act on. */
function yamlValue(v: string): string {
    if (!READER_TRIGGER.test(v)) return stringify(v, { lineWidth: 0 }).trimEnd()
    return JSON.stringify(v).replace(
        /[[#~%]/g,
        c => `\\x${c.charCodeAt(0).toString(16)}`,
    )
}

function hostOf(url: string): string {
    try {
        const u = new URL(url)
        if (u.protocol === 'http:' || u.protocol === 'https:')
            return u.hostname
    } catch {}
    throw new AppError(
        'CLIP_BAD_URL',
        'that is not a web address. use one that starts with http:// or https://',
        400,
    )
}

async function clipConfig(
    vault: string,
): Promise<{ folder: string; images: ClipImages; attachments: string }> {
    const cfg = (await loadAppConfig(vault)) as unknown as {
        clip?: { folder?: unknown; images?: unknown }
        attachments?: { folder?: unknown }
    }
    const folder = cfg.clip?.folder
    const attachments = cfg.attachments?.folder
    return {
        folder: typeof folder === 'string' ? folder : DEFAULT_FOLDER,
        images: cfg.clip?.images === 'download' ? 'download' : 'link',
        attachments:
            typeof attachments === 'string' ? attachments.trim().replace(/^\/+|\/+$/g, '') : 'attachments',
    }
}
