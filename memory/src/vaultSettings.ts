import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parse } from 'yaml'

/** The shapes a vault's settings can be in, first readable wins. The daemon is a separate process
 *  that may read a vault BEFORE core migrates it, so it falls back from the single `.settings`
 *  file to the interim `.settings/settings.yaml` and the legacy root `settings.yaml`. */
export const SETTINGS_SHAPES = [
    '.settings',
    join('.settings', 'settings.yaml'),
    'settings.yaml',
]

/** Thrown by {@link readVaultSettingsDoc} in strict mode when a settings file is PRESENT but cannot
 *  be read or is not valid YAML. The message names the shape, e.g. ".settings is not valid YAML (...)"
 *  or ".settings could not be read (EACCES)". */
export class VaultSettingsParseError extends Error {
    constructor(message: string) {
        super(message)
        this.name = 'VaultSettingsParseError'
    }
}

/**
 * The parsed YAML doc of the first readable settings shape, or null when none is readable (absent,
 * a directory such as an interim `.settings/`, or an empty doc). Never throws by default: a shape
 * that cannot be read or whose YAML is invalid is skipped, so a corrupt file reads like a missing one.
 *
 * `strict` makes a PRESENT shape that cannot be read (EACCES, EIO…) or parsed throw
 * {@link VaultSettingsParseError} instead — for callers (the visibility walk) where "cannot read"
 * must not collapse into "nothing set". Only absent (ENOENT, ENOTDIR) and a directory (EISDIR) skip.
 */
export async function readVaultSettingsDoc(
    root: string,
    opts: { strict?: boolean } = {},
): Promise<unknown | null> {
    for (const rel of SETTINGS_SHAPES) {
        let raw: string
        try {
            raw = await readFile(join(root, rel), 'utf-8')
        } catch (e) {
            skipShape(rel, e, opts.strict)
            continue
        }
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
            raw = readFileSync(join(root, rel), 'utf-8')
        } catch (e) {
            skipShape(rel, e, opts.strict)
            continue
        }
        const doc = docOf(rel, raw, opts.strict)
        if (doc !== null) return doc
    }
    return null
}

/** Passes for a shape that is absent or a directory, or in non-strict mode unreadable: the next one is tried. */
function skipShape(rel: string, e: unknown, strict?: boolean): void {
    const code = (e as NodeJS.ErrnoException)?.code
    if (strict && code !== 'ENOENT' && code !== 'ENOTDIR' && code !== 'EISDIR')
        throw new VaultSettingsParseError(`${rel} could not be read (${code ?? 'unknown error'})`)
}

function docOf(rel: string, raw: string, strict?: boolean): unknown | null {
    try {
        return parse(raw)
    } catch (e) {
        if (strict) throw new VaultSettingsParseError(`${rel} is not valid YAML (${e instanceof Error ? e.message : String(e)})`)
        return null
    }
}
