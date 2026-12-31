// core/src/processWriteGuard.ts
// A file tool of an agent that writes the definition of a background process (agentWriteGuard.ts). The daemon runs what such
// a file says, outside every sandbox, so a write that has it run something else, or stops it, is refused and points at the
// command that asks the person (processChange.ts). One that changes nothing the daemon runs passes: a new process that is
// off, an edit of one that is off, and the words below the settings.
import { readdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { readPlainSync } from '@bismuth/memory'
import { isOnIn, parseFrontmatter, processSettings } from './definitionHead'
import { findVaultRoot } from './findVaultRoot'
import { fullAutoOf } from './fullAuto'
import { findVaultsInside, vaultsInside } from './outsideWrite'
import { textAfter } from './toolEdit'
import { readRegisteredVaultRoots } from './vaultRegistry'
import { leadsTo, normalizeForCompare } from './visibility'

const REFUSAL =
    'A background process runs a command on this computer, so only the person can allow an agent to start, stop or change one that is on. ' +
    'Write its file with `enabled: false`, then run `bismuth daemon process toggle <name>`: it asks them. ' +
    'To change one that is on, turn it off with `--off` first. Give the old text of an edit exactly as it is in the file.'

const UNTOLD = 'It cannot be told where this path leads: its links go in a circle, or a `..` follows one. Name the file by the path it really has.'

const orUndefined = <T>(look: () => T): T | undefined => {
    try {
        return look()
    } catch {
        return undefined
    }
}

/** `vault` and those this machine lists. A list that cannot be read leaves what is known without it. */
const knownVaults = (vault: string): string[] => Array.from(new Set([vault, ...(orUndefined(() => readRegisteredVaultRoots()) ?? [])]))

/** `vault`, those this machine lists, and those inside any of them. */
export const processVaults = (vault: string): string[] => {
    const known = knownVaults(vault)
    return Array.from(new Set([...known, ...vaultsInside(known)]))
}

/** Has {@link processVaults} know the vaults inside others as they are now, while other work goes on. */
export const findProcessVaults = (vault: string): Promise<void> => findVaultsInside(knownVaults(vault))

/** The vaults whose process a write to `place` may change. */
const vaultsNear = (place: string, vault: string): string[] =>
    Array.from(new Set([vault, findVaultRoot(dirname(place)) ?? vault, ...namedVault(place), ...processVaults(vault)]))

/** The folder whose process `place` is by its name alone: it may be made a vault later. */
const namedVault = (place: string): string[] => (/[\\/]\.daemon[\\/]processes[\\/][^\\/]+$/i.test(place) ? [dirname(dirname(dirname(place)))] : [])

/** Whether the file at the real place `place` defines a process of the vault at `root`: by its folder, by a link in that
 *  folder, or as another name of a file that is there or that a link there leads to. */
function definesProcess(place: string, root: string): boolean {
    const dir = leadsTo(join(root, '.daemon/processes'))
    const at = normalizeForCompare(place)
    if (/\.md$/i.test(place) && normalizeForCompare(dirname(place)) === normalizeForCompare(dir)) return true
    const names = (orUndefined(() => readdirSync(dir)) ?? []).filter(n => n.endsWith('.md')).map(n => join(dir, n))
    const file = orUndefined(() => statSync(place, { bigint: true }))
    return names.some(name => {
        const own = orUndefined(() => statSync(name, { bigint: true }))
        return normalizeForCompare(leadsTo(name)) === at || (own !== undefined && file !== undefined && own.dev === file.dev && own.ino === file.ino)
    })
}

/** Whether the daemon runs something by a definition that reads `text`. */
export const runs = (text: string): boolean => isOnIn(text) && !!parseFrontmatter(text).frontmatter.command

/** Why a call of the file tool `tool`, which writes at one of `places` (agentWriteReach.ts, `placesByName`), is refused for
 *  a background process, or undefined. With full auto on in the vault of the process, nothing is. */
export function processWriteRefusal(tool: string, input: unknown, places: (string | null)[], vault: string): string | undefined {
    const isRefused = (place: string) => {
        const roots = vaultsNear(place, vault).filter(root => definesProcess(place, root))
        if (roots.length === 0 || roots.every(root => fullAutoOf(root) === 'on')) return false
        const before = orUndefined(() => statSync(place)) ? readPlainSync(place) : ''
        const after = textAfter(tool, (input ?? {}) as Record<string, unknown>, before)
        if (after === undefined) return true
        return (runs(before) || runs(after)) && processSettings(before) !== processSettings(after)
    }
    if (places.includes(null)) return UNTOLD
    return places.some(place => place !== null && isRefused(place)) ? REFUSAL : undefined
}
