// core/src/mods/modGate.ts: which mods the app runs without the notes hidden from ai. A mod that is on always runs. One that
// reads notes and asks for more than the person agreed to, or whose files are not the ones they agreed to (modConsent.ts),
// is told as `limited`: the app gives it every note but the hidden ones.
import { buildDenyPaths, closedToThisShell, isNoteEntry, unseenForms, type DenyEntry } from '../visibility'
import { agreedMods, hasAgreedFiles, isAgreedText, modConsentDir, type AgreedMods } from './modConsent'
import type { ModListEntry } from './types'

// a row of the mods page cuts its end, so what to do comes first
const LEFT_OUT = 'skips hidden notes until you switch it off and on'
export const NOT_AGREED = `${LEFT_OUT}: you did not agree to all it asks`
export const CHANGED = `${LEFT_OUT}: it was changed`

/** Whether `deny` keeps a note from an agent that a mod could read: a mod reaches no dot folder. */
export const hidesFromMods = (deny: DenyEntry[]): boolean =>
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

/** `mods` as the app is told of them. A mod is limited also where nothing is hidden, so that a note hidden while it runs is
 *  kept from it; the reason is given only where there is something to leave out. */
export async function gateMods(vault: string, mods: ModListEntry[]): Promise<ModListEntry[]> {
    // looked at with no mod to judge too: the first look is what counts as running
    const agreed = agreedMods(vault)
    // a sandboxed shell cannot read the record, and starts no mod
    if (!agreed && closedToThisShell(modConsentDir())) return mods
    const reasons = mods.map(m => unagreed(vault, m, agreed))
    if (!reasons.some(r => r !== undefined)) return mods
    const hides = await hidesFromAgentsAndMods(vault)
    return mods.map((m, i) => (reasons[i] === undefined ? m : { ...m, limited: true, ...(hides && { reason: reasons[i] }) }))
}

/** Whether a mod that reads every note may not be given `text` as its file `rel`: it can have changed since the app was told
 *  of the mod. */
export async function refusesModText(vault: string, id: string, rel: string, text: string): Promise<boolean> {
    const agreed = agreedMods(vault)
    if (agreed && Object.hasOwn(agreed, id) && isAgreedText(agreed[id]!, rel, text)) return false
    return hidesFromAgentsAndMods(vault)
}
