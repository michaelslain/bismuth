// Writes a converted web page into the vault as a new note.
import { lstat, mkdir, realpath, rmdir, writeFile } from 'node:fs/promises'
import { posix, resolve, sep } from 'node:path'
import { stringify } from 'yaml'
import { AppError } from '../error'
import { todayISO } from '../dates'
import { loadAppConfig } from '../settings'
import {
    agentChannel,
    agentDenyEntries,
    folderRestricted,
    isDeniedPath,
} from '../visibilityFilter'
import { isCompanionable } from '../fileKinds'
import { fetchPage } from './fetchPage'
import { pageToNote } from './pageToNote'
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
}

/** The two steps that touch a page. Tests replace them with fixtures. */
export const saveClipDeps = { fetchPage, pageToNote }

const DEFAULT_FOLDER = 'clippings'
const MAX_NAME_CHARS = 120
// Leaves room for ` 99.md` under the 255-byte file name limit of most filesystems.
const MAX_NAME_BYTES = 230
const FORBIDDEN_IN_NAME = /[/\\:*?"<>|#^[\]\u0000-\u001f\u007f-\u009f]/g
const RESERVED_WINDOWS = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i
// Files a coding agent loads as instructions when it works in the folder that holds one.
const AGENT_FILES = /^(claude|claude\.local|agents|agents\.override|gemini)$/i
const NOT_VISIBLE = 'refused: that path is not visible to this agent'

/** Always creates a new file, never overwrites one. An agent may not save where it cannot see. */
export async function saveClip(
    vault: string,
    opts: SaveClipOptions,
): Promise<SavedClip> {
    const cfg = await clipConfig(vault)
    const folder = cleanFolder(opts.folder ?? cfg.folder)
    await refuseHiddenFolder(vault, folder)
    const root = await realpath(vault)
    await refuseEscapingFolder(root, folder)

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
        created = await createExclusive(vault, folder, name, note)
    } catch (e) {
        await kept?.undo()
        throw e
    }
    const saved: SavedClip = { path: created, title, words: page.words }
    if (kept) saved.images = kept.written
    return saved
}

/** Downloads the page's pictures into `folder`, when that folder is one a save may write to. When
 *  it is not (outside the vault, hidden, or out of an agent's sight), the pictures stay linked. */
async function keepPictures(
    vault: string,
    root: string,
    markdown: string,
    opts: { pageUrl: string; folder: string; name: string },
) {
    let folder: string
    try {
        folder = cleanFolder(opts.folder)
        await refuseHiddenFolder(vault, folder)
        await refuseEscapingFolder(root, folder)
    } catch {
        return null
    }
    const channel = agentChannel()
    const entries = channel ? await agentDenyEntries(vault) : []
    return keepImages(vault, markdown, {
        pageUrl: opts.pageUrl,
        folder,
        name: opts.name,
        writable: rel => !channel || !isDeniedPath(entries, rel),
        checkFolder: () => refuseEscapingFolder(root, folder),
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

/** A vault-relative folder in canonical form (`''` is the vault root). Throws when it leaves the
 *  vault or names a dot-folder, however it is spelled. */
export function cleanFolder(raw: string): string {
    const bad = () =>
        new AppError(
            'CLIP_BAD_FOLDER',
            `the folder "${raw}" must be inside the vault and not start with a dot. choose a folder such as clippings`,
            400,
        )
    if (raw.includes('\u0000')) throw bad()
    const slashed = raw.replace(/\\/g, '/')
    if (slashed.startsWith('/') || /^[a-zA-Z]:/.test(slashed)) throw bad()
    const norm = posix.normalize(slashed || '.')
    const parts = norm.split('/').filter(p => p !== '' && p !== '.')
    if (parts.some(p => p === '..' || p.startsWith('.'))) throw bad()
    return parts.join('/')
}

async function refuseHiddenFolder(vault: string, folder: string) {
    const channel = agentChannel()
    if (!channel) return
    const entries = await agentDenyEntries(vault)
    const hidden =
        isDeniedPath(entries, `${folder}/x.md`.replace(/^\//, '')) ||
        (await folderRestricted(vault, channel))(folder)
    if (hidden) throw new AppError('CLIP_NOT_VISIBLE', NOT_VISIBLE, 403)
}

/** Refuses a folder whose deepest existing part is a symlink (or sits under one) that resolves
 *  outside the vault, or into a dot-folder of it. */
async function refuseEscapingFolder(root: string, folder: string) {
    let probe = folder
    while (probe) {
        const abs = resolve(root, probe)
        try {
            await lstat(abs)
        } catch {
            probe = posix.dirname(probe) === '.' ? '' : posix.dirname(probe)
            continue
        }
        const real = await realpath(abs)
        if (real !== root && !real.startsWith(root + sep))
            throw new AppError(
                'CLIP_BAD_FOLDER',
                `the folder "${folder}" leads outside the vault. choose a real folder inside it`,
                400,
            )
        const inside = real.slice(root.length + 1)
        if (inside.split(sep).some(p => p.startsWith('.')))
            throw new AppError(
                'CLIP_BAD_FOLDER',
                `the folder "${folder}" leads into a hidden folder. choose another folder`,
                400,
            )
        return
    }
}

function graphemes(s: string): string[] {
    return Array.from(
        new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s),
        x => x.segment,
    )
}

const trimEnds = (s: string) => s.replace(/^[. ]+|[. ]+$/g, '')

/** A title made safe as a file name on macOS, Windows and Linux and inside a wikilink. Empty when
 *  nothing usable is left. */
export function safeFileName(title: string): string {
    let name = trimEnds(
        title
            .normalize('NFC')
            .replace(FORBIDDEN_IN_NAME, ' ')
            .replace(/\s+/g, ' '),
    )
    const cut = graphemes(name)
    let kept = ''
    let n = 0
    for (const g of cut) {
        if (n + 1 > MAX_NAME_CHARS) break
        if (Buffer.byteLength(kept + g) > MAX_NAME_BYTES) break
        kept += g
        n++
    }
    // A cut name ends on a whole word, with no comma or dash left hanging.
    if (n < cut.length) kept = kept.replace(/(?<=.{40}) [^ ]*$/u, '').replace(/[\s,;&–—-]+$/u, '')
    name = trimEnds(kept)
    if (name && RESERVED_WINDOWS.test(name.split('.')[0].trim()))
        name = `${name}_`
    if (AGENT_FILES.test(name.trim())) name = `${name}_`
    // `diagram.png.md` is the companion note of an image.
    if (isCompanionable(name)) name = `${name}_`
    return name
}

/** Creates `<folder>/<name>.md` (or `<name> 1`, `<name> 2`, …) with `text`, failing over to the
 *  next name when the filesystem says one exists. Folders it made are removed again on failure. */
async function createExclusive(
    vault: string,
    folder: string,
    name: string,
    text: string,
): Promise<string> {
    const channel = agentChannel()
    const entries = channel ? await agentDenyEntries(vault) : []
    const absFolder = resolve(vault, folder)
    const firstMade = await mkdir(absFolder, { recursive: true })
    try {
        // The folder may have become a link while the page downloaded.
        await refuseEscapingFolder(await realpath(vault), folder)
        for (let i = 0; i < 10000; i++) {
            const file = i === 0 ? `${name}.md` : `${name} ${i}.md`
            const rel = folder ? `${folder}/${file}` : file
            if (channel && isDeniedPath(entries, rel))
                throw new AppError('CLIP_NOT_VISIBLE', NOT_VISIBLE, 403)
            try {
                await writeFile(resolve(absFolder, file), text, { flag: 'wx' })
                return rel
            } catch (e) {
                if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue
                throw e
            }
        }
        throw new AppError(
            'CLIP_NAME_TAKEN',
            'too many notes share that title. rename or move some of them',
            409,
        )
    } catch (e) {
        await removeMade(absFolder, firstMade)
        throw e
    }
}

/** Removes the folders `mkdir -p` created, deepest first, while they are empty. */
export async function removeMade(abs: string, firstMade: string | undefined) {
    if (!firstMade) return
    let dir = abs
    while (dir === firstMade || dir.startsWith(firstMade + sep)) {
        try {
            await rmdir(dir)
        } catch {
            return
        }
        if (dir === firstMade) return
        dir = resolve(dir, '..')
    }
}
