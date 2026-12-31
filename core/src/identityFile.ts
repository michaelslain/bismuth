// core/src/identityFile.ts
// The daemon's name and personality in `<vault>/.daemon/identity.md` as a chat may see them. The chats go by it
// (chatPersonaNote.ts), and so does a file in the vault that every agent may read (`AGENTS.md`).
import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { nameFoldFor } from './diskNames'
import { readFolderVisibilitySync } from './folderVisibility'
import { parseFrontmatter } from './frontmatter'
import { openHere, SETTLED_MS, standIn } from './standIn'
import { daemonPlaceKind } from './strayLink'
import { frontmatterVisibility, isVisibleToChat, leadsTo, normalizeForCompare, resolveFolderVisibility } from './visibility'

export const IDENTITY = '.daemon/identity.md'

export type Identity = { name: string; text: string; leftOut?: 'elsewhere' | 'shared' }
const NONE: Identity = { name: 'daemon', text: '' }
/** An identity.md over this is no personality, and reading it would hold up every chat. */
const MAX_BYTES = 1_000_000

/** A file of `.daemon` (`rel` to it, at most one folder deep) as a chat may read it, or null when it is hidden from chat,
 *  missing or too large. A script can have made the file another name of a hidden note, so no text comes from one that
 *  may be: `elsewhere` for a link, which the agent opens itself, held to what it may read; `shared` for a hard link,
 *  whose other name nothing tells it. The text judged is the text read: the file is opened from inside its folder, once. */
export function daemonFileForChat(root: string, rel: string): { text: string; leftOut?: Identity['leftOut'] } | null {
    const [file, folder] = rel.split('/').reverse() as [string, string?]
    try {
        return standIn(join(root, '.daemon'), here => {
            if (!isOwnDaemon(root, here)) return { text: '', leftOut: 'elsewhere' as const }
            const read = () => {
                const seen = lstatSync(file)
                if (seen.isSymbolicLink()) return { text: '', leftOut: 'elsewhere' as const }
                if (seen.nlink > 1) return { text: '', leftOut: 'shared' as const }
                if (seen.size > MAX_BYTES) return null
                const { text, isAlone } = openHere(file)
                // one saved this very moment is asked again
                if (!isAlone()) Bun.sleepSync(SETTLED_MS + 20)
                if (!isAlone()) return { text: '', leftOut: 'shared' as const }
                const rules = readFolderVisibilitySync(root)
                if (!rules.ok) return null
                const level = frontmatterVisibility(text) ?? resolveFolderVisibility(`.daemon/${rel}`, rules.map, nameFoldFor(root))
                return isVisibleToChat(level) ? { text } : null
            }
            if (!folder) return read()
            // the folder stood in is the one judged, whatever its name led to a moment before; in a `.daemon` kept elsewhere
            // a rule of the vault it lies in, or one under another name, can hide it or the file
            return standIn(folder, inside => (normalizeForCompare(inside) === normalizeForCompare(join(here, folder)) && daemonPlaceKind(root, join(inside, file)) === 'own' && daemonPlaceKind(root, inside) === 'own' ? read() : { text: '', leftOut: 'elsewhere' as const })) ?? null
        }) ?? null
    } catch {
        return null
    }
}

/** The name in identity.md and the text below its frontmatter, or neither when the file is hidden from chat. */
export function identityForChat(root: string): Identity {
    const found = daemonFileForChat(root, 'identity.md')
    if (!found) return NONE
    if (found.leftOut) return { ...NONE, leftOut: found.leftOut }
    const { data, body } = parseFrontmatter(found.text)
    return { name: (typeof data.name === 'string' && data.name.trim()) || NONE.name, text: body.trim() }
}

/** Whether `here` is the vault's own `.daemon`, or the place outside the vault, in no hidden folder, where the person keeps it. */
function isOwnDaemon(root: string, here: string): boolean {
    const [top, at] = [normalizeForCompare(leadsTo(root)), normalizeForCompare(here)]
    return at === `${top}/.daemon` || (!`${at}/`.startsWith(`${top}/`) && daemonPlaceKind(root, here) === 'own')
}
