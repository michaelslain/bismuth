// core/src/chatAnswersNote.ts
// The page on how the person wants to be answered, as a chat's own instructions: the memory note `how-to-answer`
// (memory/src/answers.ts), which the dream keeps from their corrections and they edit like any note.
import { join, resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { ANSWERS_NOTE, answersText, parseNoteFile } from '@bismuth/memory'
import { nameFoldFor } from './diskNames'
import { findVaultRoot } from './findVaultRoot'
import { readFolderVisibilitySync } from './folderVisibility'
import { daemonFileForChat } from './identityFile'
import { readRecallEnabledSync } from './settings'
import { isVisibleToChat, resolveFolderVisibility } from './visibility'

const FILE = `memory/${ANSWERS_NOTE}.md`

/** The instructions, else '' (no page, a page hidden from chat or that cannot be told to be the vault's own, or memory
 *  not given to agents unasked). Read fresh per call. */
export function chatAnswersNote(vault: string): string {
    const root = resolve(vault)
    if (!existsSync(join(root, '.daemon', FILE)) || !readRecallEnabledSync(root)) return ''
    const text = daemonFileForChat(root, FILE)?.text
    if (!text) return ''
    // memory reads a note's head more strictly than core: one it cannot make out is hidden
    const note = parseNoteFile(ANSWERS_NOTE, text)
    return note.frontmatter.visibility === 'hidden' ? '' : answersText(note.content)
}

/** Whether the instructions of a chat in `cwd` leave the page out for how it is stored (a linked
 *  memory folder, a second name on disk), not for being hidden. Its brain then shows the page when memory's own check of
 *  what a note's file is lets it; a page that is itself a link is no memory note, and nothing shows it. */
export function isAnswersLeftToBrain(cwd: string): boolean {
    const vault = findVaultRoot(cwd)
    if (!vault || daemonFileForChat(resolve(vault), FILE)?.leftOut === undefined) return false
    // a file that is left out was not judged, and memory's check knows no folder rule for the graph
    const rules = readFolderVisibilitySync(vault)
    return rules.ok && isVisibleToChat(resolveFolderVisibility(`.daemon/${FILE}`, rules.map, nameFoldFor(vault)))
}
