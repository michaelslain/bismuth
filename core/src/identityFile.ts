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

/** The name in identity.md and the text below its frontmatter, or neither when the file is hidden from chat.
 *  A script can have made the file another name of a hidden note, so neither comes from one that may be: `elsewhere`
 *  for a link, which the agent opens itself, held to what it may read; `shared` for a hard link, whose other name
 *  nothing tells it. The text judged is the text read: the file is opened from inside its folder, once. */
export function identityForChat(root: string): Identity {
    try {
        return standIn(join(root, '.daemon'), (here): Identity => {
            const seen = lstatSync('identity.md')
            if (seen.isSymbolicLink() || !isOwnDaemon(root, here)) return { ...NONE, leftOut: 'elsewhere' }
            if (seen.nlink > 1) return { ...NONE, leftOut: 'shared' }
            if (seen.size > MAX_BYTES) return NONE
            const { text, isAlone } = openHere('identity.md')
            // one saved this very moment is asked again
            if (!isAlone()) Bun.sleepSync(SETTLED_MS + 20)
            if (!isAlone()) return { ...NONE, leftOut: 'shared' }
            const rules = readFolderVisibilitySync(root)
            if (!rules.ok) return NONE
            const { data, body } = parseFrontmatter(text)
            const name = (typeof data.name === 'string' && data.name.trim()) || NONE.name
            const level = frontmatterVisibility(text) ?? resolveFolderVisibility(IDENTITY, rules.map, nameFoldFor(root))
            return isVisibleToChat(level) ? { name, text: body.trim() } : NONE
        }) ?? NONE
    } catch {
        return NONE
    }
}

/** Whether `here` is the vault's own `.daemon`, or the place outside the vault, in no hidden folder, where the person keeps it. */
function isOwnDaemon(root: string, here: string): boolean {
    const [top, at] = [normalizeForCompare(leadsTo(root)), normalizeForCompare(here)]
    return at === `${top}/.daemon` || (!`${at}/`.startsWith(`${top}/`) && daemonPlaceKind(root, here) === 'own')
}
