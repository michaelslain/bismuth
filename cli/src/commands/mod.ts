// The `mod` command group: the CLI side of personal mods (`<vault>/.mods/<id>/`). Every command
// runs HEADLESSLY against the vault's files through core's mod store, never through a running app:
// the app notices the `.settings` and `.mods/` change by itself and loads or drops the mod.
// `settings.ts` loads on use (it is heavy); the rest of the import graph stays at `modStore`.
import type { CommandMap } from '../types'
import { requireVault, positionals, fail, out, outFailing } from '../args'
import { getMod, listMods, setModEnabled } from '../../../core/src/mods/modStore'
import { ModInvalidError } from '../../../core/src/mods/modStore'
import type { WriteSetting } from '../../../core/src/mods/modStore'
import { AppError } from '../../../core/src/error'
import type { ModProblem } from '../../../core/src/mods/types'

/** The mod id the command names, or a usage failure. */
function idOf(args: string[], verb: string): string {
    const [id] = positionals(args)
    if (!id) fail(`usage: bismuth mod ${verb} <id> [--vault <dir>]`)
    return id
}

/** A problem as one line: `adds.commands[0].id: must be lowercase words joined by -`. */
const problemLine = (p: ModProblem) => `  ${p.path}: ${p.message}`

/** The mod, or the standard unknown-id failure. */
async function mustFind(vault: string, id: string) {
    const mod = await getMod(vault, id)
    if (!mod) fail(`no mod named ${id} in .mods/`)
    return mod
}

async function switchMod(args: string[], on: boolean) {
    const vault = requireVault(args)
    const id = idOf(args, on ? 'enable' : 'disable')
    const mod = await mustFind(vault, id)
    const { setSettingInFile } = await import('../../../core/src/settings')
    const write: WriteSetting = (path, value) => setSettingInFile(vault, path, value)
    try {
        out(await setModEnabled(vault, id, on, write), args)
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
            const entries = await listMods(requireVault(args))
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
