// core/src/fullAuto.ts
// Whether the agents of a vault do everything without asking the person: the setting `agents.fullAuto`. Each check that would
// ask goes by it, so that one switch turns every question off. An agent can change `.settings` with its own file tools, so the
// setting counts only once the person has turned it on in Bismuth, which is noted on this computer (outsideWriteStore.ts) and
// not in the vault. It never shows a hidden note: what is off-limits is refused, not asked about.
import { lstatSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { readPlainSync } from '@bismuth/memory'
import { parse } from 'yaml'
import { hasFullAuto, isAlwaysAllowed, setFullAuto, touchesOwnFolder } from './outsideWriteStore'

// named here and not imported from settings.ts, which would pull the bases into the daemon
const SETTINGS_FILE = '.settings'

export const FULL_AUTO_KEY = 'agents.fullAuto'

/** Whether `settings`, the text of a `.settings`, has it on. Undefined where that cannot be told. */
export function isFullAutoIn(settings: string | null): boolean | undefined {
    if (settings === null) return undefined
    try {
        return (parse(settings) as { agents?: { fullAuto?: unknown } } | null)?.agents?.fullAuto === true
    } catch {
        return undefined
    }
}

function settingsText(vault: string): string | null {
    try {
        return readPlainSync(join(vault, SETTINGS_FILE))
    } catch {
        return null
    }
}

/** An editor or a sync that saves the settings can take the file away for a moment. */
const MOMENT_MS = 3_000

/** When the settings of a vault were first seen missing. */
const missingSince = new Map<string, number>()

/** Whether `vault` is there and has had no settings for more than a moment: the time of a folder is that of the last file to
 *  come or go. Before that, it is looked at again by itself. One on a drive that is away has them, as far as anybody knows. */
function hasNoSettings(vault: string): boolean {
    try {
        if (lstatSync(join(vault, SETTINGS_FILE), { throwIfNoEntry: false }) !== undefined || readdirSync(vault).length === 0) {
            missingSince.delete(vault)
            return false
        }
        const now = Date.now()
        const since = missingSince.get(vault)
        if (Math.min(since ?? now, statSync(vault).mtimeMs) < now - MOMENT_MS) {
            missingSince.delete(vault)
            return true
        }
        if (since === undefined) {
            missingSince.set(vault, now)
            setTimeout(() => fullAutoOf(vault), MOMENT_MS + 100).unref?.()
        }
        return false
    } catch {
        return false
    }
}

/** `on`: agents ask nothing. `unconfirmed`: the setting is on, but the person did not turn it on in Bismuth. */
export function fullAutoOf(vault: string): 'on' | 'off' | 'unconfirmed' {
    const isOn = isFullAutoIn(settingsText(vault))
    const isNoted = hasFullAuto(vault)
    if (isOn !== undefined) missingSince.delete(vault)
    if (isOn) return isNoted ? 'on' : 'unconfirmed'
    // turned off in another editor or by an agent, or deleted with the file: an agent must not turn it on again by itself
    if (isNoted && (isOn === false || hasNoSettings(vault))) note(vault, false)
    return 'off'
}

/** Never throws: unnoted, agents ask. */
function note(vault: string, isOn: boolean): void {
    try {
        setFullAuto(vault, isOn)
    } catch (e) {
        console.error(`[settings] ${FULL_AUTO_KEY} was turned ${isOn ? 'on' : 'off'}, but that could not be noted on this computer: ${e instanceof Error ? e.message : String(e)}`)
    }
}

/** The person saved `saved` as the whole file of the settings, over `before`. What the file holds by now is not asked: a
 *  script may have written it again already. Turned on it counts only where `before` had it off for certain: with it on
 *  already, or in a text nobody could read, somebody else may have put it there. */
export function noteSettingsSaved(vault: string, before: string | undefined, saved: string): void {
    const isOn = isFullAutoIn(saved)
    if (isOn === true && isFullAutoIn(before ?? null) === false) note(vault, true)
    else if (isOn === false && hasFullAuto(vault)) note(vault, false)
}

/** The person set the setting at `path` to `value`. */
export function noteSettingSet(vault: string, path: readonly string[], value: unknown): void {
    const at = path.join('.')
    if (at !== FULL_AUTO_KEY && at !== 'agents') return
    const isOn = turnsOnFullAuto(path, value)
    if (isOn || hasFullAuto(vault)) note(vault, isOn)
}

/** Whether setting `path` to `value` turns it on. */
export function turnsOnFullAuto(path: readonly string[], value: unknown): boolean {
    const at = path.join('.')
    if (at === FULL_AUTO_KEY) return value === true
    return at === 'agents' && (value as { fullAuto?: unknown } | null)?.fullAuto === true
}

/** Whether an agent of `vault` may write at `landing`, outside it, without a question. Bismuth's own folder holds what keeps
 *  hidden notes hidden, so no setting opens it. */
export const mayWriteOutside = (vault: string, landing: string): boolean =>
    isAlwaysAllowed(vault, landing) || (!touchesOwnFolder(landing) && fullAutoOf(vault) === 'on')
