// core/src/chatPersonaNote.ts
// What tells an in-app chat agent who it is: the vault's daemon, by the name in
// `<vault>/.daemon/identity.md`, with the personality written below it. A vault whose daemon was never
// set up has no identity file and gets nothing. Every chat backend carries it (chat.ts's append,
// opencode's instructions entry), so a chat answers the way the daemon's own sessions do
// (daemon/src/daemon/persona.ts).
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { IDENTITY, identityForChat } from './identityFile'
import { readDaemonEnabledSync } from './settings'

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
    const found = identityForChat(resolve(vault))
    const line = `You are ${found.name}, this vault's Bismuth daemon, talking with the user in a Bismuth chat tab. Your memory, notes and tools are the vault's; answer to the name ${found.name}.`
    if (!readDaemonEnabledSync(vault)) return line
    if (found.leftOut === 'shared') return `${line} The name and the words the user wrote for you in ${IDENTITY} are left out, since that file has a second name on disk (a hard link) or was changing: say so if the user asks why you do not follow them.`
    if (found.leftOut === 'elsewhere') return `${line} The user wrote who you are and how you answer in ${IDENTITY}: read that file before your first reply and follow it, a name it gives you included.`
    const text = cutNear(found.text, maxChars)
    return text ? `${line} The user wrote the following in ${IDENTITY} about who you are and how you answer; follow it:\n\n${text}` : line
}

/** `text`, or what fits in `max` characters, cut at a line or a word near the end, with a line that says where the rest is. */
function cutNear(text: string, max: number): string {
    if (text.length <= max) return text
    const head = text.slice(0, max)
    const at = [head.lastIndexOf('\n'), head.lastIndexOf(' ')].find(i => i > max / 2) ?? max
    return `${head.slice(0, at).trimEnd()}\n(cut here; the rest is in ${IDENTITY})`
}
