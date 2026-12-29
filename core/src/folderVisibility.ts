// core/src/folderVisibility.ts
// The vault's per-folder AI visibility rules (`folderVisibility` in the settings): the strict read
// every visibility check uses, and the normalizer that turns a stored map into the keys the
// resolvers compare against. Kept apart from settings.ts, whose schema and theme code it does not
// need, so the daemon can import the visibility walk without them.
import { readVaultSettingsDoc, readVaultSettingsDocSync, VaultSettingsParseError } from '@bismuth/memory'

const SETTINGS_FILE = '.settings'

/** Strip a trailing slash + collapse repeated slashes so a folder key matches the slash-free
 *  paths resolveVisibility compares against. A trailing slash is routine from shell/CLI tab-
 *  completion; without normalizing, such a key silently never enforces. Applied on both WRITE
 *  (setFolderVisibility) and READ (here) so keys already persisted with a slash still enforce. */
export function normalizeFolderKey(k: string): string {
    return k.replace(/\/+$/, '').replace(/\/{2,}/g, '/')
}

/** Pull a clean `{folderPath: "chat-only"|"hidden"}` map out of parsed settings data. Entries whose
 *  value is anything else (`all` included) are dropped. */
export function readFolderVisibilityFrom(
    data: Record<string, unknown>,
): Record<string, 'chat-only' | 'hidden'> {
    const raw = data.folderVisibility
    // no prototype: a folder may be named `constructor` or `__proto__`
    const out: Record<string, 'chat-only' | 'hidden'> = Object.create(null)
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        for (const [k, v] of Object.entries(raw as Record<string, unknown>))
            if (v === 'chat-only' || v === 'hidden') out[normalizeFolderKey(k)] = v
    }
    return out
}

/** Either the folder-visibility map, or the reason it could not be determined. */
export type FolderVisibilityResult =
    | { ok: true; map: Record<string, 'chat-only' | 'hidden'> }
    | { ok: false; reason: string }

/**
 * The folder-visibility map for a reader that must distinguish "no folders are restricted" from
 * "this file does not say what is restricted".
 *
 * Read through `readVaultSettingsDoc` (`@bismuth/memory`), the one settings reader every AI-visibility
 * check shares: the `.settings` file, else the interim `.settings/settings.yaml`, else a root
 * `settings.yaml`, first readable wins, so core, the CLI and the daemon answer the same for a vault
 * that has not been migrated yet.
 *
 * No settings in any shape is `ok` with an empty map: a vault that has never been configured restricts
 * nothing, and that is a fact, not a gap. A shape that exists but does not parse is NOT ok: its
 * `folderVisibility:` block may well have named the folder the user is relying on, and
 * an empty map is byte-identical to the answer for a vault that hides nothing.
 *
 * Also fails closed on a file whose top level is a list or a single value, and on a `folderVisibility` that is present but malformed: a non-map, or any value
 * other than `chat-only`/`hidden`/`all` (a typo like `hiden` would otherwise leave the folder
 * visible). `all` is valid and restricts nothing, so it is dropped from the map.
 */
export async function readFolderVisibilityResult(
    vault: string,
): Promise<FolderVisibilityResult> {
    let doc: unknown
    try {
        doc = await readVaultSettingsDoc(vault, { strict: true })
    } catch (e) {
        if (e instanceof VaultSettingsParseError)
            return { ok: false, reason: e.message }
        throw e
    }
    return folderRulesOf(doc)
}

/** {@link readFolderVisibilityResult}, for a check that cannot wait. */
export function readFolderVisibilitySync(vault: string): FolderVisibilityResult {
    try {
        return folderRulesOf(readVaultSettingsDocSync(vault, { strict: true }))
    } catch (e) {
        if (e instanceof VaultSettingsParseError) return { ok: false, reason: e.message }
        throw e
    }
}

/** What settings that are read already say of folders, as {@link readFolderVisibilityResult} has it. */
export function folderRulesOf(doc: unknown): FolderVisibilityResult {
    if (doc === null || doc === undefined) return { ok: true, map: {} }
    // a mistyped `- ` makes a list of the settings, and the rules in it are still the person's
    if (typeof doc !== 'object' || Array.isArray(doc))
        return { ok: false, reason: `${SETTINGS_FILE} holds a list or a single value, not settings by name` }
    const data = doc as Record<string, unknown>
    const raw = data.folderVisibility
    if (raw === undefined || raw === null) return { ok: true, map: {} }
    if (typeof raw !== 'object' || Array.isArray(raw)) {
        return {
            ok: false,
            reason: `${SETTINGS_FILE} folderVisibility must be a map of folder → chat-only|hidden`,
        }
    }
    for (const v of Object.values(raw as Record<string, unknown>)) {
        if (v !== 'chat-only' && v !== 'hidden' && v !== 'all') {
            return {
                ok: false,
                // Never quote the key: it is a hidden folder's name, and this reason reaches agents.
                reason: `${SETTINGS_FILE} a folderVisibility entry is not chat-only, hidden or all`,
            }
        }
    }
    return { ok: true, map: readFolderVisibilityFrom(data) }
}
