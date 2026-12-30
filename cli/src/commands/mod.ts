// The `mod` command group: the CLI side of personal mods (`<vault>/.mods/<id>/`). Every command
// runs HEADLESSLY against the vault's files through core's mod store, never through a running app:
// the app notices the `.settings` and `.mods/` change by itself and loads or drops the mod.
// `settings.ts` loads on use (it is heavy); the rest of the import graph stays at `modStore`.
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { CommandMap } from '../types'
import { requireVault, positionals, fail, out, outFailing } from '../args'
import { writtenByApp } from '../settingsByApp'
import { getMod, listMods, setModEnabled } from '../../../core/src/mods/modStore'
import { ModInvalidError } from '../../../core/src/mods/modStore'
import type { WriteSetting } from '../../../core/src/mods/modStore'
import { AppError } from '../../../core/src/error'
import type { ModListEntry, ModProblem } from '../../../core/src/mods/types'
import { MOD_DIR } from '../../../core/src/mods/types'
import { readDeniedIn } from '../../../core/src/readDenied'
import { agentChannel, agentDenyEntries } from '../../../core/src/visibilityFilter'
import { cliIsAgentHand } from '../../../core/src/visibilityCliGate'
import { agreeToMod, readingModRefusal } from '../../../core/src/mods/modConsent'
import { gateMods, hidesFromMods } from '../../../core/src/mods/modGate'

/** The mod id the command names, or a usage failure. */
function idOf(args: string[], verb: string): string {
    const [id] = positionals(args)
    if (!id) fail(`usage: bismuth mod ${verb} <id> [--vault <dir>]`)
    return id
}

/** A problem as one line: `adds.commands[0].id: must be lowercase words joined by -`. */
const problemLine = (p: ModProblem) => `  ${p.path}: ${p.message}`

const modDir = (id: string) => `${MOD_DIR}/${id}`

/** Whether the mod `id` reads to this caller as not there: one of the files the store opens for it is hidden
 *  from the agent running this, or a link that leads it to a hidden note. Never for the owner. */
async function unseen(vault: string, id: string): Promise<boolean> {
    const deny = await agentDenyEntries(vault)
    return [MOD_DIR, modDir(id), `${modDir(id)}/mod.json`, `${MOD_DIR}/.faults.json`].some(p => readDeniedIn(vault, deny, p))
}

/** {@link listMods}, opening none of the files of a mod that reads as not there. */
async function visibleMods(vault: string): Promise<ModListEntry[]> {
    if (!agentChannel()) return listMods(vault)
    let ids: string[]
    try {
        ids = readdirSync(join(vault, MOD_DIR)).filter(n => !n.startsWith('.')).sort()
    } catch {
        return []
    }
    const found: ModListEntry[] = []
    for (const id of ids) {
        const mod = (await unseen(vault, id)) ? null : await getMod(vault, id)
        if (mod) found.push(mod)
    }
    return found
}

/** A mod that is on reads every note through the app, hidden ones too, and the app asks the person nothing
 *  more once it is on: in a vault that hides a note from the agent, switching such a mod on is the person's. */
async function refuseReadingMod(vault: string, mod: ModListEntry): Promise<void> {
    if (!agentChannel() || !mod.permissions.includes('notes:read')) return
    if (hidesFromMods(await agentDenyEntries(vault))) fail(readingModRefusal(mod.id))
}

/** The mod, or the standard unknown-id failure. */
async function mustFind(vault: string, id: string) {
    const mod = (await unseen(vault, id)) ? null : await getMod(vault, id)
    if (!mod) fail(`no mod named ${id} in .mods/`)
    return mod
}

async function switchMod(args: string[], on: boolean) {
    const vault = requireVault(args)
    const id = idOf(args, on ? 'enable' : 'disable')
    const mod = await mustFind(vault, id)
    if (on) await refuseReadingMod(vault, mod)
    const { setSettingInFile } = await import('../../../core/src/settings')
    const write: WriteSetting = async (path, value) => {
        if (!(await writtenByApp(vault, { path, value }))) await setSettingInFile(vault, path, value, { modsChecked: true })
        // the person's own hand: what the mod asks now is agreed to
        if (value === true && !cliIsAgentHand()) agreeToMod(vault, id)
    }
    try {
        const [told] = await gateMods(vault, [await setModEnabled(vault, id, on, write)])
        out(told, args)
    } catch (e) {
        if (e instanceof ModInvalidError) {
            out({ id, enabled: mod.enabled, valid: false, problems: e.problems }, args)
            console.error(
                `error: ${id} is invalid and cannot be turned on\n${e.problems.map(problemLine).join('\n')}\n` +
                    `fix mod.json, then run \`bismuth mod check ${id}\``,
            )
            process.exitCode = 1
            return
        }
        if (e instanceof AppError) {
            console.error(`error: ${e.message}`)
            process.exitCode = 1
            return
        }
        throw e
    }
}

export const commands: CommandMap = {
    'mod list': {
        summary:
            'List the mods in .mods/: id, name, state (on, off, crashed, invalid), problems, last fault, permissions and what each adds',
        usage: '[--vault <dir>] [--pretty]',
        run: async args => {
            const vault = requireVault(args)
            const entries = await gateMods(vault, await visibleMods(vault))
            out(
                entries.map(({ manifest: _manifest, ...rest }) => rest),
                args,
            )
        },
    },
    'mod check': {
        summary:
            'Validate a mod\'s mod.json and entry file; prints { id, valid, problems } and exits 1 when there are problems',
        usage: '<id> [--vault <dir>] [--pretty]',
        run: async args => {
            const vault = requireVault(args)
            const id = idOf(args, 'check')
            const mod = await mustFind(vault, id)
            const result = { id, valid: mod.valid, problems: mod.problems }
            if (mod.valid) out(result, args)
            else outFailing(result, args)
        },
    },
    'mod enable': {
        summary:
            'Switch a mod on in .settings (refuses an invalid mod, clears its recorded fault); a running app loads it at once',
        usage: '<id> [--vault <dir>] [--pretty]',
        run: args => switchMod(args, true),
    },
    'mod disable': {
        summary: 'Switch a mod off in .settings; a running app unloads it at once',
        usage: '<id> [--vault <dir>] [--pretty]',
        run: args => switchMod(args, false),
    },
}
