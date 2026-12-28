import { existsSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import { readPlain, readPlainSync } from './plainFile'

/** The shapes a vault's settings can be in, first readable wins. The daemon is a separate process
 *  that may read a vault BEFORE core migrates it, so it falls back from the single `.settings`
 *  file to the interim `.settings/settings.yaml` and the legacy root `settings.yaml`. */
export const SETTINGS_SHAPES = [
    '.settings',
    join('.settings', 'settings.yaml'),
    'settings.yaml',
]

/** Thrown by {@link readVaultSettingsDoc} in strict mode when a settings file is PRESENT but cannot
 *  be read, is a link that leads to no settings, or is not valid YAML. The message names the shape, e.g.
 *  ".settings is not valid YAML (at or before line 3)" or ".settings could not be read (EACCES)". */
export class VaultSettingsParseError extends Error {
    constructor(message: string) {
        super(message)
        this.name = 'VaultSettingsParseError'
    }
}

/** Whether `path` is a link and there is nothing where it leads, such as after a folder on the way was deleted. */
function isDeadLink(path: string): boolean {
    return isLink(path) && !existsSync(path)
}

/** Whether `path` is a link, wherever it leads. */
export const isLink = (path: string): boolean => entryAt(path)?.isSymbolicLink() === true

/** Settings that a link leads away from: which shape, and where the link leads. */
export type LostSettings = { rel: string; problem: string }

/** The shape of the settings in the vault at `root` that is a link to nothing, to an empty file or to a folder that
 *  holds none, when no settings stand before it: a value written there would then hide that the rules are lost. */
export function lostSettingsLink(root: string): LostSettings | undefined {
    for (const rel of SETTINGS_SHAPES) {
        const path = join(root, rel)
        try {
            const raw = readPlainSync(path)
            const lost = lostText(root, rel, raw)
            if (lost) return lost
            if (docOf(rel, raw) !== null) return undefined
        } catch (e) {
            // a loop of links is one to nothing as well
            const lost = lostAt(root, rel, (e as NodeJS.ErrnoException)?.code) ?? (isDeadLink(path) ? { rel, problem: NOWHERE } : undefined)
            if (lost) return lost
        }
    }
    return undefined
}

const NOWHERE = 'leads to nothing'

/** What `.settings` or `settings.yaml` leads to when it is a link that a read of `rel` failed on with `code`. Asked after
 *  the read, and not where the link leads: what was away for the read may be back by now. */
function lostAt(root: string, rel: string, code: string | undefined): LostSettings | undefined {
    const isFolder = code === 'EISDIR'
    if (!isFolder && code !== 'ENOENT' && code !== 'ENOTDIR') return undefined
    const [file, inFolder] = SETTINGS_SHAPES as [string, string]
    // a folder may hold the interim shape, which is read next
    if (rel === file && isFolder) return undefined
    if (isLink(join(root, rel))) return { rel, problem: isFolder ? 'leads to a folder' : NOWHERE }
    // ENOTDIR says that `.settings` is a file, which was read
    return rel === inFolder && code !== 'ENOTDIR' && isLink(join(root, file)) ? { rel: file, problem: 'leads to a folder with no settings in it' } : undefined
}

/** The same for a file that was read: one with nothing in it says nothing of what the vault hides. One that the person
 *  keeps elsewhere with no value set holds at least the comments it was made with. */
function lostText(root: string, rel: string, raw: string): LostSettings | undefined {
    if (!/^[\s\0]*$/.test(raw)) return undefined
    const [file, inFolder] = SETTINGS_SHAPES as [string, string]
    const link = [rel, ...(rel === inFolder ? [file] : [])].find(r => isLink(join(root, r)))
    return link === undefined ? undefined : { rel: link, problem: 'leads to an empty file' }
}

/** Whether something is at `path`, a link that leads to nothing included. */
export const isEntry = (path: string): boolean => entryAt(path) !== undefined

function entryAt(path: string) {
    try {
        return lstatSync(path)
    } catch {
        return undefined
    }
}

/**
 * The parsed YAML doc of the first readable settings shape, or null when none is readable (absent,
 * a directory such as an interim `.settings/`, or an empty doc). Never throws by default: a shape
 * that cannot be read or whose YAML is invalid is skipped, so a corrupt file reads like a missing one.
 *
 * `strict` makes a PRESENT shape that cannot be read (EACCES, EIO…) or parsed throw
 * {@link VaultSettingsParseError} instead — for callers (the visibility walk) where "cannot read"
 * must not collapse into "nothing set". Only absent (ENOENT, ENOTDIR) and a directory (EISDIR) skip. A
 * link that leads to nothing, to an empty file or to a folder without settings is not absent: the settings were
 * there, and what they hid cannot be told.
 */
export async function readVaultSettingsDoc(
    root: string,
    opts: { strict?: boolean } = {},
): Promise<unknown | null> {
    for (const rel of SETTINGS_SHAPES) {
        let raw: string
        try {
            raw = await readPlain(join(root, rel))
        } catch (e) {
            skipShape(root, rel, e, opts.strict)
            continue
        }
        if (opts.strict) refuseLost(lostText(root, rel, raw))
        const doc = docOf(rel, raw, opts.strict)
        if (doc !== null) return doc
    }
    return null
}

/** {@link readVaultSettingsDoc}, for a check that cannot wait. */
export function readVaultSettingsDocSync(root: string, opts: { strict?: boolean } = {}): unknown | null {
    for (const rel of SETTINGS_SHAPES) {
        let raw: string
        try {
            raw = readPlainSync(join(root, rel))
        } catch (e) {
            skipShape(root, rel, e, opts.strict)
            continue
        }
        if (opts.strict) refuseLost(lostText(root, rel, raw))
        const doc = docOf(rel, raw, opts.strict)
        if (doc !== null) return doc
    }
    return null
}

/** Passes for a shape that is absent or a directory, or in non-strict mode unreadable: the next one is tried. */
function skipShape(root: string, rel: string, e: unknown, strict?: boolean): void {
    if (!strict) return
    const code = (e as NodeJS.ErrnoException)?.code
    if (code !== 'ENOENT' && code !== 'ENOTDIR' && code !== 'EISDIR')
        throw new VaultSettingsParseError(`${rel} could not be read (${code ?? 'unknown error'})`)
    refuseLost(lostAt(root, rel, code))
}

function refuseLost(lost: LostSettings | undefined): void {
    if (lost) throw new VaultSettingsParseError(`${lost.rel} is a link that ${lost.problem}`)
}

/** The line of a YAML error in `raw`, or undefined when it has none. A quote that never closes is an error at the end
 *  of the file, which may be past its last line. Said in place of the parser's own text, which quotes the file: agents
 *  read these reasons, and the settings name hidden folders and hold keys. */
export function yamlErrorLine(e: unknown, raw: string): number | undefined {
    const line = (e as { linePos?: { line: number }[] } | undefined)?.linePos?.[0]?.line
    return line === undefined ? undefined : Math.min(line, raw.trimEnd().split('\n').length)
}

function docOf(rel: string, raw: string, strict?: boolean): unknown | null {
    try {
        return parse(raw)
    } catch (e) {
        const line = yamlErrorLine(e, raw)
        if (strict) throw new VaultSettingsParseError(`${rel} is not valid YAML${line ? ` (at or before line ${line})` : ''}`)
        return null
    }
}
