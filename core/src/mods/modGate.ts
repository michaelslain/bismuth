// core/src/mods/modGate.ts: which mods the app runs without the notes hidden from ai. A mod that is on always runs. One that
// reads notes and asks for more than the person agreed to, or whose files are not the ones they agreed to (modConsent.ts),
// is told as `limited`: the app gives it every note but the hidden ones. Only one that is kept in a hidden folder waits, since
// the text of its files may be given for what the person agreed to alone.
import { realpathSync } from 'node:fs'
import { join, posix } from 'node:path'
import { buildDenyPaths, closedToThisShell, isNoteEntry, leadsTo, unseenForms, type DenyEntry } from '../visibility'
import { folderRestricted } from '../visibilityFilter'
import { agreedMods, hasAgreedFiles, isAgreedText, modConsentDir, type AgreedMods } from './modConsent'
import { MANIFEST_FILE, MOD_DIR, type ModListEntry } from './types'

// a row of the mods page cuts its end, so what to do comes first
const LEFT_OUT = 'skips hidden notes until you switch it off and on'
export const NOT_AGREED = `${LEFT_OUT}: you did not agree to all it asks`
export const CHANGED = `${LEFT_OUT}: it was changed`
const WAITS = 'waits for you to switch it off and on'
export const WAITS_NOT_AGREED = `${WAITS}: you did not agree to what it is made of`
export const WAITS_CHANGED = `${WAITS}: it was changed`

/** Whether `deny` keeps a note from an agent that a mod could read: a mod reaches no dot folder. */
const hidesFromMods = (deny: DenyEntry[]): boolean =>
    deny.some(e => isNoteEntry(e) && !e.rel.split('/').some(s => s.startsWith('.'))) || unseenForms(deny).length > 0

/** A vault of which that cannot be told counts as one that hides something. */
async function hidesFromAgentsAndMods(vault: string): Promise<boolean> {
    try {
        return hidesFromMods(await buildDenyPaths(vault, 'daemon')) || hidesFromMods(await buildDenyPaths(vault, 'chat'))
    } catch {
        return true
    }
}

/** Why the mod, which is on, may not read what the vault hides; undefined when the person agreed to it as it is. */
function unagreed(vault: string, m: ModListEntry, agreed: AgreedMods | undefined): string | undefined {
    if (m.state !== 'on' || !m.permissions.includes('notes:read')) return undefined
    const to = agreed && Object.hasOwn(agreed, m.id) ? agreed[m.id]! : undefined
    if (!to || !m.permissions.every(p => to.permissions.includes(p))) return NOT_AGREED
    return hasAgreedFiles(vault, m.id, to) ? undefined : CHANGED
}

/** Whether the mod `id` is a link to a folder that the vault hides, going by `denied`, the list of what it hides, and
 *  `isFolderHidden`, its rules for folders. */
export function isKeptHidden(vault: string, id: string, denied: DenyEntry[], isFolderHidden: (dir: string) => boolean): boolean {
    const dir = `${MOD_DIR}/${id}`
    if (!isLink(vault, id)) return false
    const manifest = join(realpathSync(join(vault, dir)), MANIFEST_FILE)
    return isFolderHidden(dir) || denied.some(e => !e.rel.startsWith(`${dir}/`) && leadsTo(e.abs) === manifest && isFolderHidden(posix.dirname(e.rel)))
}

/** `mods` with each that waits for the person told so. One of which that cannot be told is left to the read of its files. */
async function withWaiting(vault: string, mods: ModListEntry[], agreed: AgreedMods | undefined): Promise<ModListEntry[]> {
    const agreedTo = (id: string) => (agreed && Object.hasOwn(agreed, id) ? agreed[id] : undefined)
    const isChanged = (m: ModListEntry) => {
        const to = agreedTo(m.id)
        return m.state === 'on' && isLink(vault, m.id) && !(to && hasAgreedFiles(vault, m.id, to))
    }
    const changed = new Set(mods.filter(isChanged).map(m => m.id))
    if (changed.size === 0) return mods
    try {
        const denied = await buildDenyPaths(vault, 'daemon')
        const isFolderHidden = await folderRestricted(vault, 'daemon')
        return mods.map(m => {
            if (!changed.has(m.id) || !isKeptHidden(vault, m.id, denied, isFolderHidden)) return m
            return { ...m, waits: true, reason: agreedTo(m.id) ? WAITS_CHANGED : WAITS_NOT_AGREED }
        })
    } catch {
        return mods
    }
}

/** Whether the folder of the mod `id` is elsewhere: it, or the folder of the mods, is a link. */
function isLink(vault: string, id: string): boolean {
    try {
        return realpathSync(join(vault, MOD_DIR, id)) !== join(realpathSync(vault), MOD_DIR, id)
    } catch {
        return false
    }
}

/** `mods` as the app is told of them. A mod is limited also where nothing is hidden, so that a note hidden while it runs is
 *  kept from it; the reason is given only where there is something to leave out. */
export async function gateMods(vault: string, mods: ModListEntry[]): Promise<ModListEntry[]> {
    // looked at with no mod to judge too: the first look is what counts as running
    const agreed = agreedMods(vault)
    // a sandboxed shell cannot read the record, and starts no mod
    if (!agreed && closedToThisShell(modConsentDir())) return mods
    const told = await withWaiting(vault, mods, agreed)
    const reasons = told.map(m => (m.waits ? undefined : unagreed(vault, m, agreed)))
    if (!reasons.some(r => r !== undefined)) return told
    const hides = await hidesFromAgentsAndMods(vault)
    return told.map((m, i) => (reasons[i] === undefined ? m : { ...m, limited: true, ...(hides && { reason: reasons[i] }) }))
}

/** Whether a mod that reads every note may not be given `text` as its file `rel`: it can have changed since the app was told
 *  of the mod. */
export async function refusesModText(vault: string, id: string, rel: string, text: string): Promise<boolean> {
    const agreed = agreedMods(vault)
    if (agreed && Object.hasOwn(agreed, id) && isAgreedText(agreed[id]!, rel, text)) return false
    return hidesFromAgentsAndMods(vault)
}
