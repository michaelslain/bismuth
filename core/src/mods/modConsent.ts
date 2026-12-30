// core/src/mods/modConsent.ts: which permissions of a vault's mods the person has agreed to, by switching a mod on
// themselves. A mod that reads notes runs, in a vault that hides anything from agents, only with all it asks agreed to
// (modGate.ts). The record is in the machine folder, where an agent cannot write: one file for each vault.
import { mkdirSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { readPlainSync } from '@bismuth/memory'
import { parse } from 'yaml'
import { writeFileAtomicSync } from '../atomicWrite'
import { bismuthHome, vaultCacheKey } from '../bismuthHome'
import { MANIFEST_FILE, MOD_DIR, MOD_ID_RE } from './types'

/** By mod id, the permissions agreed to. */
export type AgreedMods = Record<string, string[]>

export const modConsentDir = (): string => bismuthHome('mods-agreed')

function fileOf(vault: string): string {
    let real = resolve(vault)
    try {
        real = realpathSync(real)
    } catch {
        /* a vault that is not there has no mods */
    }
    return join(modConsentDir(), `${vaultCacheKey(real)}.json`)
}

/** The ids that the settings `text` switches on. */
export function modsOn(text: string): string[] {
    try {
        const mods: unknown = (parse(text) as { mods?: unknown } | null)?.mods
        if (!mods || typeof mods !== 'object' || Array.isArray(mods)) return []
        return Object.entries(mods).filter(([id, on]) => on === true && MOD_ID_RE.test(id)).map(([id]) => id)
    } catch {
        return []
    }
}

/** What the mod's manifest asks; nothing where there is no manifest that says. */
function permissionsAt(vault: string, id: string): string[] {
    try {
        const asked: unknown = JSON.parse(readPlainSync(join(vault, MOD_DIR, id, MANIFEST_FILE))).permissions
        return Array.isArray(asked) ? asked.filter(p => typeof p === 'string') : []
    } catch {
        return []
    }
}

/** Never throws: what is not recorded is not agreed to. */
function write(vault: string, agreed: AgreedMods): void {
    try {
        mkdirSync(modConsentDir(), { recursive: true, mode: 0o700 })
        writeFileAtomicSync(fileOf(vault), `${JSON.stringify(agreed)}\n`, { mode: 0o600 })
    } catch (e) {
        console.error(`[mods] what you agreed to could not be recorded on this computer: ${e instanceof Error ? e.message : String(e)}`)
    }
}

/** The record of `vault`, or undefined when it cannot be read. The first look makes it: the mods that are on then count
 *  as agreed to. */
export function agreedMods(vault: string): AgreedMods | undefined {
    try {
        const doc: unknown = JSON.parse(readPlainSync(fileOf(vault)))
        return doc && typeof doc === 'object' ? (doc as AgreedMods) : {}
    } catch (e) {
        if (e instanceof SyntaxError) return {}
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return undefined
    }
    let settings = ''
    try {
        settings = readPlainSync(join(vault, '.settings'))
    } catch {
        /* no settings, so no mod is on */
    }
    const running: AgreedMods = Object.fromEntries(modsOn(settings).map(id => [id, permissionsAt(vault, id)]))
    write(vault, running)
    return running
}

/** The person switched `id` on: they agree to what it asks now. */
export function agreeToMod(vault: string, id: string): void {
    if (!MOD_ID_RE.test(id)) return
    const agreed = agreedMods(vault)
    // one that cannot be read now still holds what was agreed to
    if (!agreed) return console.error(`[mods] that you switched ${id} on could not be recorded on this computer`)
    write(vault, { ...agreed, [id]: permissionsAt(vault, id) })
}

/** The person saved `saved` as the settings, over `before`: they agree to each mod that the save switches on. */
export function agreeToModsSaved(vault: string, before: string | undefined, saved: string): void {
    if (before === undefined) return
    const was = new Set(modsOn(before))
    for (const id of modsOn(saved)) if (!was.has(id)) agreeToMod(vault, id)
}

/** What an agent is told when it may not switch the mod `id` on. */
export const readingModRefusal = (id: string): string =>
    `Refused: ${id} asks to read notes, and this vault hides some from AI sessions. A mod that is on reads every note ` +
    'with no further question, so only the person can switch it on (the mods page, or their own terminal).'
