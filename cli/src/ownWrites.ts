// cli/src/ownWrites.ts
// What the person writes with a command while a daemon run is recorded is theirs, as what they save in the app is: the run is
// put back without it. A command says of each path that it is about to write it (core/src/outsideWrite.ts), and the note
// (core/src/daemonRuns/userWrites.ts) lasts until the command ends. An agent's command has no note, since what it writes is
// the run's own. One that a script of the run started without the mark of an agent has one, which says what started it, and the
// daemon does not count it (core/src/commandWriter.ts).
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { openUserWrites, vaultSpellings, type OpenWrites } from '../../core/src/daemonRuns/userWrites'
import { tellOwnWrites } from '../../core/src/outsideWrite'
import { agentWriteRoots } from '../../core/src/visibilityCliGate'

/** The folders that `path` is in and that have a daemon's folder, the nearest first: each may be a vault with a run. */
function vaultsAround(path: string): string[] {
    const vaults: string[] = []
    for (let at = dirname(path); ; at = dirname(at)) {
        if (existsSync(join(at, '.daemon'))) vaults.push(at)
        if (dirname(at) === at) return vaults
    }
}

/** Notes every write of this process, which runs the person's command `argv`. */
export function noteOwnWrites(argv: string[]): void {
    const open = new Map<string, OpenWrites>()
    const noted = new Set<string>()
    let named: string[] | undefined
    tellOwnWrites(paths => {
        try {
            const added = paths.filter(p => !noted.has(p))
            for (const path of added) noted.add(path)
            if (added.length === 0) return
            // one that the command names may be reached over a link from there, as a memory folder kept elsewhere is
            if (named === undefined) {
                const { vaults, others } = agentWriteRoots(argv)
                named = [...vaults.map(v => v.path), ...others]
            }
            for (const vault of new Set([...named, ...added.flatMap(vaultsAround)])) {
                // The vault itself is only looked at, by a command such as `backup`: a note of it would stand for every file
                const own = added.flatMap(p => vaultSpellings(vault, p).slice(0, 1)).filter(p => p !== '')
                if (own.length === 0) continue
                if (!open.has(vault)) open.set(vault, openUserWrites(vault))
                open.get(vault)!.add(own)
            }
        } catch (e) {
            // the command goes on: without the note, a run that is put back may take this along
            console.error(`warning: this was not noted as yours for a daemon run that is going on: ${e instanceof Error ? e.message : String(e)}`)
        }
    })
    // also where a command ends the process itself
    process.once('exit', () => {
        for (const writes of open.values()) writes.end()
    })
}
