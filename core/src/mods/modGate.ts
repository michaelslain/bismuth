// core/src/mods/modGate.ts: what a mod that reads notes is told as in a vault that hides some. The app starts the mods
// that are told as on, so one that asks for more than the person agreed to (modConsent.ts) does not run.
import { buildDenyPaths, closedToThisShell, isNoteEntry, unseenForms, type DenyEntry } from '../visibility'
import { agreedMods, modConsentDir } from './modConsent'
import type { ModListEntry } from './types'

export const NOT_AGREED = 'asks to read notes, which this vault hides some of: switch it on yourself'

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

/** `mods` as the app is told of them: one that may not run is off, with the reason. */
export async function gateMods(vault: string, mods: ModListEntry[]): Promise<ModListEntry[]> {
    // looked at with no mod to judge too: the first look is what counts as running
    const agreed = agreedMods(vault)
    // a sandboxed shell cannot read the record, and starts no mod
    if (!agreed && closedToThisShell(modConsentDir())) return mods
    const unagreed = new Set(
        mods.filter(m => m.state === 'on' && m.permissions.includes('notes:read') && !m.permissions.every(p => agreed?.[m.id]?.includes(p))),
    )
    if (unagreed.size === 0 || !(await hidesFromAgentsAndMods(vault))) return mods
    return mods.map(m => (unagreed.has(m) ? { ...m, enabled: false, state: 'off', reason: NOT_AGREED } : m))
}
