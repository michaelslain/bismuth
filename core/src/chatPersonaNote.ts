// core/src/chatPersonaNote.ts
// What tells an in-app chat agent who it is: the vault's daemon, by the name in
// `<vault>/.daemon/identity.md`, with the personality written below it. A vault whose daemon was never
// set up has no identity file and gets nothing. Every chat backend carries it (chat.ts's append,
// opencode's instructions entry), so a chat answers the way the daemon's own sessions do
// (daemon/src/daemon/persona.ts).
import { existsSync, lstatSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { nameFoldFor } from './diskNames'
import { readFolderVisibilitySync } from './folderVisibility'
import { parseFrontmatter } from './frontmatter'
import { readDaemonEnabledSync } from './settings'
import { openHere, SETTLED_MS, standIn } from './standIn'
import { daemonPlaceKind } from './strayLink'
import { frontmatterVisibility, isVisibleToChat, leadsTo, normalizeForCompare, resolveFolderVisibility } from './visibility'

const IDENTITY = '.daemon/identity.md'

/** The most of the personality a chat opens with, and what a local model with a small window opens with. */
export const PERSONALITY_CHARS = 8_000
export const SMALL_WINDOW_PERSONALITY_CHARS = 1_000
/** A loaded window under this counts as small: the least that holds a full Claude chat (claudeBudget.ts). */
const SMALL_WINDOW_TOKENS = 66_000

/** The most of the personality a chat opens with on a model with this loaded window; none is known of a cloud model. */
export const personalityCharsFor = (window: number | null | undefined): number =>
    window && window < SMALL_WINDOW_TOKENS ? SMALL_WINDOW_PERSONALITY_CHARS : PERSONALITY_CHARS

/** "You are <name>, …" and the personality for a vault with a daemon identity, else ''. Read fresh per call,
 *  so an edit applies to the next chat. */
export function chatPersonaNote(vault: string, maxChars = PERSONALITY_CHARS): string {
    if (!existsSync(join(vault, IDENTITY))) return ''
    const found = identityOf(resolve(vault))
    const line = `You are ${found.name}, this vault's Bismuth daemon, talking with the user in a Bismuth chat tab. Your memory, notes and tools are the vault's; answer to the name ${found.name}.`
    if (!readDaemonEnabledSync(vault)) return line
    if (found.leftOut === 'shared') return `${line} The name and the words the user wrote for you in ${IDENTITY} are left out, since that file has a second name on disk (a hard link) or was changing: say so if the user asks why you do not follow them.`
    if (found.leftOut === 'elsewhere') return `${line} The user wrote who you are and how you answer in ${IDENTITY}: read that file before your first reply and follow it, a name it gives you included.`
    const text = cutNear(found.text, maxChars)
    return text ? `${line} The user wrote the following in ${IDENTITY} about who you are and how you answer; follow it:\n\n${text}` : line
}

type Identity = { name: string; text: string; leftOut?: 'elsewhere' | 'shared' }
const NONE: Identity = { name: 'daemon', text: '' }
/** An identity.md over this is no personality, and reading it would hold up every chat. */
const MAX_BYTES = 1_000_000

/** The name in identity.md and the text below its frontmatter. The text is empty when the file is hidden from chat.
 *  A script can have made the file another name of a hidden note, so neither comes from one that may be: `elsewhere`
 *  for a link, which the agent opens itself, held to what it may read; `shared` for a hard link, whose other name
 *  nothing tells it. The text judged is the text read: the file is opened from inside its folder, once. */
function identityOf(root: string): Identity {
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
            return { name, text: isVisibleToChat(level) ? body.trim() : '' }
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

/** `text`, or what fits in `max` characters, cut at a line or a word near the end, with a line that says where the rest is. */
function cutNear(text: string, max: number): string {
    if (text.length <= max) return text
    const head = text.slice(0, max)
    const at = [head.lastIndexOf('\n'), head.lastIndexOf(' ')].find(i => i > max / 2) ?? max
    return `${head.slice(0, at).trimEnd()}\n(cut here; the rest is in ${IDENTITY})`
}
