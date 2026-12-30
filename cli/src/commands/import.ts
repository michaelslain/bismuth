// `bismuth import obsidian`: convert an Obsidian vault into a Bismuth vault copy (takes a folder,
// not --vault: the source is read-only and the result goes to --out).
// `bismuth import anki`: convert an Anki package into flashcard bases inside the --vault.
import type { CommandMap } from '../types'
import { out, flag, bool, fail, positionals, requireVault } from '../args'
import { resolve } from 'node:path'
import { leadsTo } from '../../../core/src/visibility'
import { agentVaults, cliGateChannel, closedPlaceCheck } from '../../../core/src/visibilityCliGate'
import { importObsidian } from '../obsidianImport'

/** Not SIGHUP, which `nohup` has the command ignore. */
const STOP_SIGNALS = ['SIGINT', 'SIGTERM'] as const

/** An agent writes no copy, and no report beside it, over or into a hidden note or folder, also where its path is
 *  the default one, which no argument names. What the source holds is judged by the import (`mayCopyFrom`). */
async function refuseClosedCopy(folder: string, named: string | undefined, args: string[]): Promise<void> {
    const channel = cliGateChannel()
    if (!channel) return
    const out = resolve(named ?? `${resolve(folder)}-bismuth`)
    for (const vault of agentVaults(['import', 'obsidian', ...args])) {
        const isClosed = await closedPlaceCheck(vault, channel)
        const hit = [out, `${out}.conversion-report.md`].find(p => isClosed(leadsTo(p), false))
        if (hit !== undefined) fail(`refused: ${hit} is off-limits to AI sessions. Pass another folder with --out`)
    }
}

export const commands: CommandMap = {
    'import obsidian': {
        summary:
            'Convert an Obsidian vault into a Bismuth vault copy and write a conversion report listing what needs a decision',
        usage: '<folder> [--out <dir>] [--dry-run]',
        run: async args => {
            const [folder] = positionals(args)
            if (!folder) fail('<folder> required: the Obsidian vault to convert')
            // stopped once, it takes back what it wrote; a second time, it ends at once
            await refuseClosedCopy(folder, flag(args, 'out'), args)
            const stop = new AbortController()
            const abort = () => {
                for (const s of STOP_SIGNALS) process.off(s, abort)
                stop.abort()
            }
            for (const s of STOP_SIGNALS) process.on(s, abort)
            const r = await importObsidian(folder, {
                out: flag(args, 'out'),
                dryRun: bool(args, 'dry-run'),
                signal: stop.signal,
            }).finally(() => STOP_SIGNALS.forEach(s => process.off(s, abort)))
            const { report, ...summary } = r
            out(bool(args, 'dry-run') ? { ...summary, report } : summary, args)
        },
    },
    'import anki': {
        summary:
            'Import an Anki package (.apkg or .colpkg) as flashcard bases, one per deck, keeping each card\'s schedule and review history',
        usage: '<file> [--into <folder>] [--dry-run] [--vault <dir>]',
        run: async args => {
            const [file] = positionals(args)
            if (!file) fail('<file> required: the .apkg or .colpkg to import')
            const vault = requireVault(args)
            // Loaded here so every other command starts without SQLite or the converter.
            const { importAnki } = await import('../../../core/src/ankiImport/run')
            try {
                out(
                    await importAnki(file, {
                        vault,
                        into: flag(args, 'into'),
                        dryRun: bool(args, 'dry-run'),
                        elsewhere: 'Pass --into <folder> to import somewhere else.',
                    }),
                    args,
                )
            } catch (e) {
                fail((e as Error).message)
            }
        },
    },
}
