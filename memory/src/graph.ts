import { existsSync } from 'fs'
import { join, relative, resolve, sep } from 'path'
import { toPosix } from './posixPath'
import { mkdir as fsMkdir, stat, unlink } from 'fs/promises'
import { todayISO } from './dates'
import { readPlainBytes, readPlainBytesSync } from './plainFile'
import { replaceFile } from './replaceFile'

// The memory dir is always supplied explicitly: the daemon passes the active vault's
// .daemon/memory, and the per-session MCP + relay hooks set BISMUTH_MEMORY_DIR. There is
// no machine-global default anymore — getMemoryDir() resolves the env var or throws so a
// missing dir fails loudly instead of silently reading the wrong place.
export function getMemoryDir(): string {
    const dir = process.env.BISMUTH_MEMORY_DIR
    if (!dir)
        throw new Error(
            'BISMUTH_MEMORY_DIR is not set — pass an explicit memory dir',
        )
    return dir
}

export type NoteType =
    'person' | 'project' | 'workflow' | 'fact' | 'preference' | 'daily' | 'auto' | 'profile' | 'hub' | 'now'

export interface NoteFrontmatter {
    type: NoteType
    tags: string[]
    created: string
    updated: string
    /** AI visibility (core/src/visibility.ts's per-file scheme, applied to memory notes too — see
     *  docs/vault/visibility.md). Omitted for the common case (fully visible). Memory notes are
     *  flat under `.daemon/memory`, so there is no folder-cascade tier here, only this explicit
     *  per-note value — a documented simplification vs. the vault's file+folder cascade. */
    visibility?: 'chat-only' | 'hidden'
    /** One line saying what the note is about. Written by `remember`; recall prefers it over the
     *  note's first sentence (`noteDescription`). Omitted when empty. */
    description?: string
}

export interface MemoryNote {
    /** Folder-prefixed (`folder/name`) for non-root notes, bare name for root notes */
    name: string
    frontmatter: NoteFrontmatter
    content: string
    /** Names of notes linked via [[backlinks]] in the content (folder-agnostic) */
    backlinks: string[]
}

const ensuredDirs = new Set<string>()
async function ensureDir(dir: string): Promise<void> {
    if (ensuredDirs.has(dir)) return
    await fsMkdir(dir, { recursive: true })
    ensuredDirs.add(dir)
}

// Prevent directory traversal attacks
function sanitizeSegment(segment: string): string {
    return segment
        .replace(/[\/\\]/g, '-')
        .replace(/\.\./g, '')
        .replace(/^[.\-]+/, '')
        .replace(/[.\-]+$/, '')
        .replace(/-+/g, '-')
        .trim()
}

function sanitizeName(name: string): string {
    return sanitizeSegment(name)
}

/**
 * Sanitize a folder name. Same rules as sanitizeName — single segment, no
 * traversal. Returns "" for missing or fully sanitized-away input.
 */
export function sanitizeFolder(folder?: string): string {
    if (!folder) return ''
    return sanitizeSegment(folder)
}

/**
 * Split a folder-prefixed reference like "moltbook/foo" into its parts.
 * Bare names like "foo" return `{ name: "foo" }`. The .md extension is stripped.
 */
export function parseNoteRef(ref: string): { folder?: string; name: string } {
    const base = ref.replace(/\.md$/, '')
    const slashIdx = base.indexOf('/')
    if (slashIdx === -1) return { name: base }
    const folder = base.slice(0, slashIdx)
    const name = base.slice(slashIdx + 1)
    if (!folder) return { name }
    return { folder, name }
}

/** Whether `segment` is one plain path segment with something on disk at `path`: a file or folder
 *  made by hand can carry a name that sanitising would change. */
function isOnDisk(segment: string, path: string): boolean {
    return !/[\/\\]/.test(segment) && !segment.startsWith('.') && existsSync(path)
}

/** The folder under `dir` that `folder` names, for reads and writes alike: the one already on disk
 *  under exactly that name, else the sanitised one. '' when nothing is left of it. */
export function resolveFolder(dir: string, folder?: string): string {
    if (!folder) return ''
    return isOnDisk(folder, join(dir, folder)) ? folder : sanitizeFolder(folder)
}

/** The file for `name`: the one already on disk under exactly that name, else the sanitised one. */
function notePath(dir: string, name: string, folder?: string): string {
    let parent = dir
    if (folder) {
        const safeFolder = resolveFolder(dir, folder)
        if (!safeFolder) throw new Error('Invalid folder name')
        parent = join(dir, safeFolder)
    }
    const bare = name.replace(/\.md$/, '')
    let fileName = `${bare}.md`
    if (!isOnDisk(bare, join(parent, fileName))) {
        const safeName = sanitizeName(name)
        if (!safeName) throw new Error('Invalid note name')
        fileName = safeName.endsWith('.md') ? safeName : `${safeName}.md`
    }
    const full = join(parent, fileName)
    // Final check: resolved path must be inside the directory
    const resolvedFull = resolve(full)
    const resolvedDir = resolve(dir)
    if (
        resolvedFull !== resolvedDir &&
        !resolvedFull.startsWith(resolvedDir + sep)
    ) {
        throw new Error('Invalid note name')
    }
    return full
}

function extractBacklinks(content: string): string[] {
    const matches = content.matchAll(/\[\[([^\]]+)\]\]/g)
    const backlinks: string[] = []
    for (const match of matches) {
        const linked = match[1]?.trim()
        if (linked) backlinks.push(linked)
    }
    return [...new Set(backlinks)]
}

/** One item of an inline `[a, b]` list: a quoted string, which may hold a comma, or a plain one. */
const FLOW_ITEM = /\s*(?:"(?:\\.|[^"\\])*"|'(?:''|[^'])*')\s*(?=,|$)|[^,]+/g

function parseFrontmatterValue(value: string): string | string[] {
    const trimmed = value.trim()
    // Array syntax: [a, b, c]
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
        return (trimmed.slice(1, -1).match(FLOW_ITEM) ?? [])
            .map(unquoteScalar)
            .filter(s => s.length > 0)
    }
    return unquoteScalar(trimmed)
}

type ParsedVisibility = 'all' | 'chat-only' | 'hidden'

const VISIBILITY_STRICTNESS: Record<ParsedVisibility, number> = {
    all: 0,
    'chat-only': 1,
    hidden: 2,
}

/**
 * Read one `visibility:` value, FAILING CLOSED. This parser is line-based while core reads the same
 * files with real YAML, so every spelling YAML would accept has to land on the same side of the line
 * or an agent sees a note core would hide. Strips a
 * trailing ` # comment` and one pair of surrounding quotes, then matches `all|chat-only|hidden`
 * case-insensitively. ANYTHING else (an empty value whose real value sits on the next line, a flow
 * `[hidden]` / `{...}` form, a typo) is `hidden`.
 */
function parseVisibilityValue(raw: string): ParsedVisibility {
    let v = raw.replace(/\s+#.*$/, '').trim()
    const quoted = v.match(/^(['"])(.*)\1$/)
    if (quoted) v = (quoted[2] ?? '').trim()
    v = v.toLowerCase()
    return v === 'all' || v === 'chat-only' || v === 'hidden' ? v : 'hidden'
}

/** Read a scalar value: one pair of surrounding quotes is removed (JSON escapes honoured for the
 *  double-quoted form `serializeFrontmatter` writes). */
function unquoteScalar(raw: string): string {
    const v = raw.trim()
    if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
        try {
            const parsed: unknown = JSON.parse(v)
            if (typeof parsed === 'string') return parsed.trim()
        } catch {
            // fall through to the plain strip
        }
        return v.slice(1, -1).trim()
    }
    if (v.length >= 2 && v.startsWith("'") && v.endsWith("'"))
        return v.slice(1, -1).replace(/''/g, "'").trim()
    return v
}

function parseFrontmatter(raw: string): NoteFrontmatter {
    const lines = raw.split('\n')
    const data: Record<string, string | string[]> = {}
    // The strictest `visibility` seen on ANY line wins, so a duplicate key (or an indented one inside
    // a block) can only ever tighten the note, never relax it.
    let visibility: ParsedVisibility = 'all'
    let description = ''
    // Set under a `tags:` key with no value: the `- item` lines that follow are its list.
    let tagList: string[] | null = null

    for (const line of lines) {
        const item = tagList && /^\s*-(?:\s+(.*))?$/.exec(line.trimEnd())
        if (item) {
            const tag = unquoteScalar(item[1] ?? '')
            if (tag) tagList!.push(tag)
            continue
        }
        if (line.trim() && !line.trim().startsWith('#')) tagList = null
        const colonIdx = line.indexOf(':')
        if (colonIdx === -1) continue
        const key = line
            .slice(0, colonIdx)
            .trim()
            .replace(/^(['"])(.*)\1$/, '$2')
        const value = line.slice(colonIdx + 1).trim()
        if (key === 'visibility') {
            const v = parseVisibilityValue(value)
            if (VISIBILITY_STRICTNESS[v] > VISIBILITY_STRICTNESS[visibility])
                visibility = v
            continue
        }
        // Any other indented line belongs to the key above it.
        if (/^\s/.test(line)) continue
        if (key === 'description') {
            description = unquoteScalar(value)
            continue
        }
        if (key === 'tags' && !value) data[key] = tagList = []
        else if (key) data[key] = parseFrontmatterValue(value)
    }

    return {
        type: (data['type'] as NoteType) ?? 'fact',
        tags: Array.isArray(data['tags'])
            ? data['tags']
            : data['tags']
              ? [data['tags'] as string]
              : [],
        created: (data['created'] as string) ?? todayISO(),
        updated: (data['updated'] as string) ?? todayISO(),
        ...(description ? { description } : {}),
        ...(visibility !== 'all' ? { visibility } : {}),
    }
}

/** A description is one line. It is double-quoted (JSON, which is valid YAML) whenever a plain
 *  scalar would be misread — by this parser's `[a, b]` array form or by core's real YAML reader. */
function serializeDescription(description: string): string {
    const one = description.replace(/\s+/g, ' ').trim()
    if (!one) return ''
    const needsQuote =
        /^[\[\]{}"'&*!|>%@`#?:,-]/.test(one) || /: | #|\t/.test(one) || /:$/.test(one)
    return `\ndescription: ${needsQuote ? JSON.stringify(one) : one}`
}

/** What ends a line for a reader of YAML, or of this file. */
const LINE_BREAKS = /[\r\n\u0085\u2028\u2029]+/g

/** A plain value on its own line: with a line break in it, the rest would be keys of the note. */
const oneLine = (value: string): string => String(value).replace(LINE_BREAKS, ' ').trim()

/** A tag is quoted when written plain it would split in two or stop being valid YAML. */
function serializeTag(text: string): string {
    // JSON leaves the rarer line breaks as they are
    const tag = text.replace(/[\r\u0085\u2028\u2029]+/g, ' ')
    return /^[\[\]{}"'&*!|>%@`#]|^[?:-](\s|$)|[,\[\]{}\n]|:(\s|$)|\s#/.test(tag) ? JSON.stringify(tag) : tag
}

function serializeFrontmatter(fm: NoteFrontmatter, unknown: string): string {
    const tagsStr = `[${fm.tags.map(serializeTag).join(', ')}]`
    const visibilityLine = fm.visibility ? `\nvisibility: ${fm.visibility}` : ''
    const descriptionLine = fm.description
        ? serializeDescription(fm.description)
        : ''
    return `---\ntype: ${oneLine(fm.type)}\ntags: ${tagsStr}\ncreated: ${oneLine(fm.created)}\nupdated: ${oneLine(fm.updated)}${descriptionLine}${visibilityLine}${unknown ? `\n${unknown}` : ''}\n---`
}

const OWN_KEYS = new Set(['type', 'tags', 'created', 'updated', 'description', 'visibility'])

/** The frontmatter block of a note file, or null when it has none. */
function frontmatterBlock(raw: string): string | null {
    const parts = raw.split(/^---\s*$/m)
    return parts.length >= 3 && parts[0]!.trim() === '' ? parts[1]! : null
}

/** The lines of a note file's frontmatter that a rewrite carries over as they stand: every key this
 *  module does not write, with the lines under it, and top-level comments. */
function unknownFrontmatter(raw: string): string {
    const kept: string[] = []
    let own = false
    for (const line of (frontmatterBlock(raw) ?? '').split(/\r?\n/)) {
        const comment = line.startsWith('#')
        const key = /^(?![\s#\]}]|-(?:\s|$))([^:]*):/.exec(line)?.[1]
        if (key !== undefined) own = OWN_KEYS.has(key.trim().replace(/^(['"])(.*)\1$/, '$2'))
        if (comment || (!own && line.trim())) kept.push(line)
    }
    return kept.join('\n')
}

/** Memory notes are flat under `.daemon/memory` (no folder cascade) — a note is restricted from
 *  daemon-facing recall when its OWN frontmatter says so. See docs/vault/visibility.md. */
export function isMemoryNoteVisibleToDaemon(note: MemoryNote): boolean {
    return (
        note.frontmatter.visibility !== 'chat-only' &&
        note.frontmatter.visibility !== 'hidden'
    )
}

const DESCRIPTION_MAX = 160

/** The note that describes the person, whatever its `type`. */
export const PROFILE_NOTE = 'user-profile'

export const isProfileNote = (n: MemoryNote): boolean =>
    n.frontmatter.type === 'profile' || n.name === PROFILE_NOTE

/** The note's one-line description: its frontmatter `description`, else its first prose sentence
 *  (headings, fences, tables and inline markup skipped), at most 160 chars. */
export function noteDescription(note: MemoryNote): string {
    const own = note.frontmatter.description?.replace(/\s+/g, ' ').trim()
    if (own) return clipDescription(own)
    let inFence = false
    for (const raw of note.content.split('\n')) {
        const line = raw.trim()
        if (/^(```|~~~)/.test(line)) {
            inFence = !inFence
            continue
        }
        if (inFence || !line) continue
        if (/^(#{1,6}\s|---+$|\*\*\*+$|\||>\s*$)/.test(line)) continue
        if (line.endsWith(':')) continue
        const prose = line
            .replace(/^([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/, '')
            .replace(/^>\s*/, '')
            .replace(/!?\[\[([^\]|]+)(\|([^\]]+))?\]\]/g, (_m, a, _b, c) => c ?? a)
            .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
            .replace(/[*_`~]+/g, '')
            .trim()
        if (!prose || prose.endsWith(':')) continue
        // A short `Label:` prefix (Status, Last Updated, RULE) is not prose: keep what follows it.
        const body = prose
            .replace(/^(?:CRITICAL\s+)?(?:UPDATE|Updated|Last Updated|Status|Note|RULE|IMPORTANT)\b[^:]{0,40}:\s*/i, '')
            .replace(/^(?:\w+\s+){0,2}\w+:\s+(?=\S)/, '')
            .replace(/^\([^)]*\)\s*/, '')
            .trim()
        if (!body) continue
        const end = body.search(/[.!?](\s|$)/)
        return clipDescription(end === -1 ? body : body.slice(0, end + 1))
    }
    return ''
}

function clipDescription(s: string): string {
    return s.length <= DESCRIPTION_MAX ? s : `${s.slice(0, DESCRIPTION_MAX - 1).trimEnd()}…`
}

function parseNoteFile(name: string, raw: string): MemoryNote {
    // Split on --- delimiters
    const parts = raw.split(/^---\s*$/m)
    // Typical structure: ["", frontmatter, content]
    let frontmatter: NoteFrontmatter
    let content: string

    if (parts.length >= 3 && parts[0] !== undefined && parts[0].trim() === '') {
        frontmatter = parseFrontmatter(parts[1] ?? '')
        content = parts.slice(2).join('---').trim()
    } else if (parts.length === 2 && parts[0] !== undefined && parts[0].trim() === '') {
        // A `---` fence opened and never closed: the head is malformed, so what it would have said
        // about visibility is unknowable. Fail closed.
        frontmatter = {
            type: 'fact',
            tags: [],
            created: todayISO(),
            updated: todayISO(),
            visibility: 'hidden',
        }
        content = (parts[1] ?? '').trim()
    } else {
        // No frontmatter block found
        frontmatter = {
            type: 'fact',
            tags: [],
            created: todayISO(),
            updated: todayISO(),
        }
        content = raw.trim()
    }

    return {
        name,
        frontmatter,
        content,
        backlinks: extractBacklinks(content),
    }
}

/**
 * If `folder` is supplied, treat `name` as a bare name within that folder.
 * Otherwise, allow `name` to be folder-prefixed (e.g. "moltbook/foo").
 * If the inferred folder portion is unsafe (e.g. "../foo"), fall back to
 * treating the whole input as a flat name — sanitizeName will clean it.
 */
function resolveRef(
    name: string,
    folder?: string,
): { folder?: string; name: string } {
    const parsed = parseNoteRef(name)
    // a name may carry the folder it is given beside: `fo/n` in `fo` is one note, not `fo/fo-n`
    if (folder !== undefined) return { folder: folder || undefined, name: folder && parsed.folder === folder ? parsed.name : name }
    if (parsed.folder && !sanitizeFolder(parsed.folder)) return { name }
    return parsed
}

/**
 * List note references in the memory directory.
 *
 * - When `folder` is given: scans only that folder, returns folder-prefixed
 *   names (e.g. `moltbook/foo`).
 * - When omitted: scans recursively (single level only), returns
 *   folder-prefixed names for non-root notes and bare names for root notes.
 */
export async function listNotes(
    dir: string = getMemoryDir(),
    folder?: string,
): Promise<string[]> {
    await ensureDir(dir)

    if (folder !== undefined) {
        const safeFolder = resolveFolder(dir, folder)
        if (!safeFolder) return []
        const folderPath = join(dir, safeFolder)
        const resolvedFolderPath = resolve(folderPath)
        const resolvedDir = resolve(dir)
        if (
            resolvedFolderPath !== resolvedDir &&
            !resolvedFolderPath.startsWith(resolvedDir + sep)
        ) {
            return []
        }
        const glob = new Bun.Glob('*.md')
        const names: string[] = []
        try {
            for await (const file of glob.scan(folderPath)) {
                names.push(`${safeFolder}/${toPosix(file).replace(/\.md$/, '')}`)
            }
        } catch {
            // folder doesn't exist yet — return empty
        }
        return names
    }

    const glob = new Bun.Glob('**/*.md')
    const names: string[] = []
    for await (const file of glob.scan(dir)) {
        const noExt = toPosix(file).replace(/\.md$/, '')
        // Single-level only — silently ignore deeper paths
        const slashCount = (noExt.match(/\//g) ?? []).length
        if (slashCount > 1) continue
        names.push(noExt)
    }
    return names
}

/** The on-disk path read/write/delete resolve `name` (+ `folder`) to, sanitisation included, for
 *  callers that must check that exact path against a deny list. Throws on an invalid name. */
export function memoryNotePath(
    name: string,
    dir: string,
    folder?: string,
): string {
    const ref = resolveRef(name, folder)
    return notePath(dir, ref.name, ref.folder)
}

/**
 * Read and parse a single note. `name` may be folder-prefixed
 * (e.g. "moltbook/foo") or bare. Pass `folder` explicitly to override.
 * Returns null if the note does not exist.
 */
export async function readNote(
    name: string,
    dir: string = getMemoryDir(),
    folder?: string,
): Promise<MemoryNote | null> {
    await ensureDir(dir)
    const ref = resolveRef(name, folder)
    const path = notePath(dir, ref.name, ref.folder)
    // something other than a file there, such as a named pipe, is no note
    if (!(await isFileAt(path))) return null
    return parseNoteBytes(toPosix(relative(dir, path)).replace(/\.md$/, ''), readPlainBytesSync(path))
}

/** The text of a note's bytes, without the mark some programs start a file with, which would hide the frontmatter
 *  behind it: UTF-8, or UTF-16 in either byte order where the mark says so. */
function textOf(bytes: Buffer): string {
    const mark = bytes.length >= 2 ? bytes.readUInt16BE(0) : 0
    if (mark === 0xfffe) return bytes.toString('utf16le', 2)
    // a cut off last byte is no letter, and `swap16` takes whole ones alone
    if (mark === 0xfeff) return Buffer.from(bytes.subarray(2, bytes.length - (bytes.length % 2))).swap16().toString('utf16le')
    return bytes.toString('utf8').replace(/^\uFEFF/, '')
}

/** The note `name`, folder-prefixed, as the bytes of its file say. */
export const parseNoteBytes = (name: string, bytes: Buffer): MemoryNote => parseNoteFile(name, textOf(bytes))

const isFileAt = (path: string): Promise<boolean> => stat(path).then(at => at.isFile(), () => false)

/** A note file's body as it stands on the disk: everything under the frontmatter, `---` rules and
 *  blank lines included (`readNote` trims its copy). */
function rawBody(raw: string): string {
    if (frontmatterBlock(raw) === null) return raw
    const fences = raw.matchAll(/^---[^\S\n]*(?:\n|$)/gm)
    fences.next()
    const end = fences.next().value
    return end ? raw.slice(end.index + end[0].length) : raw
}

const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s/

/** `added` under `body`: the next line of a list it continues, else a paragraph of its own. */
function appendBody(body: string, added: string): string {
    const old = body.replace(/^\s*\n/, '').trimEnd()
    if (!old) return added
    const last = old.slice(old.lastIndexOf('\n') + 1)
    return `${old}${LIST_ITEM.test(last) && LIST_ITEM.test(added) ? '\n' : '\n\n'}${added}`
}

/** How a note reaches the disk. A process that works for an agent passes one that checks where each write lands. */
export type NoteDisk = {
    /** Gives the file at `path` new contents, the old ones whole until the new ones are there. */
    replace: (path: string, text: string) => Promise<void>
    remove: (path: string) => Promise<void>
}

const OWN_DISK: NoteDisk = { replace: replaceFile, remove: unlink }

/**
 * Write (create or overwrite) a note. `name` may be folder-prefixed; pass
 * `folder` explicitly to override. With `append` the old body stays as it is and `content` goes under
 * it. An overwrite keeps the frontmatter keys `NoteFrontmatter` does not hold, and a write that fails
 * leaves the old file whole.
 */
export async function writeNote(
    name: string,
    frontmatter: NoteFrontmatter,
    content: string,
    dir: string = getMemoryDir(),
    folder?: string,
    opts: { append?: boolean; disk?: NoteDisk } = {},
): Promise<void> {
    await ensureDir(dir)
    const ref = resolveRef(name, folder)
    const path = notePath(dir, ref.name, ref.folder)
    const old = await readPlainBytes(path).then(textOf, e => {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return ''
        throw e
    })
    const body = opts.append ? appendBody(rawBody(old), content) : content
    const serialized = `${serializeFrontmatter(frontmatter, unknownFrontmatter(old))}\n\n${body}\n`
    await (opts.disk ?? OWN_DISK).replace(path, serialized)
}

/**
 * Delete a note. `name` may be folder-prefixed; pass `folder` explicitly to override.
 * Returns true if the note existed and was deleted.
 */
export async function deleteNote(
    name: string,
    dir: string = getMemoryDir(),
    folder?: string,
    disk: NoteDisk = OWN_DISK,
): Promise<boolean> {
    await ensureDir(dir)
    const ref = resolveRef(name, folder)
    const path = notePath(dir, ref.name, ref.folder)
    if (!(await isFileAt(path))) return false
    await disk.remove(path)
    return true
}

/**
 * Load all notes in the memory directory. When `folder` is supplied, only
 * loads notes from that folder. Names on returned notes are folder-prefixed
 * for non-root notes.
 */
export async function loadAllNotes(
    dir: string = getMemoryDir(),
    folder?: string,
): Promise<MemoryNote[]> {
    const refs = await listNotes(dir, folder)
    const results = await Promise.all(
        refs.map(ref => {
            const parsed = parseNoteRef(ref)
            return readNote(parsed.name, dir, parsed.folder)
        }),
    )
    return results.filter((n): n is MemoryNote => n !== null)
}
