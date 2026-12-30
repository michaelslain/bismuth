// What the guard of each cron run under way found (definitionGuard.ts), on the disk, so that a run cut off with the
// daemon is put right when the daemon starts again. It is kept in the machine's daemon folder and never in the vault,
// so that no sync carries it and no undo of a run reaches it. A run that ends takes its file away.
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileAtomicSync } from '../../../core/src/atomicWrite.ts'
import { parseJsonObj } from '../../../core/src/daemonState.ts'
import { MACHINE_DIR } from '../lib/config.ts'
import { backgroundNow, onBackground } from './commandOrigin.ts'
import type { Held } from './definitionGuard.ts'

/** How often a run under way notes that it still is. */
const BEAT_MS = 15_000
/** How long past the last note a run may still have gone on. */
const LATE_MS = 2 * BEAT_MS
/** How long until a run that could not be put right is tried again. */
const AGAIN_MS = 10 * 60_000

const VERSION = 1

type Kept = { version: number; vault: string; held: Held }

/** The files of the runs under way in this process. */
const own = new Set<string>()
/** When this process last tried each file of an earlier one. */
const triedAt = new Map<string, number>()

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** Never throws: a run must come to its end. */
function drop(file: string): void {
    try {
        rmSync(file, { force: true })
    } catch (e) {
        console.error(`[cron] ${file} could not be deleted, so the next start of the daemon goes by it: ${message(e)}`)
    }
}

const folderOf = (vault: string, top: string) => join(top, 'held-definitions', createHash('sha256').update(vault).digest('hex').slice(0, 16))

/** How the put-back went. `isRight`: nothing is left for another try. `isCronRight`: at least the cron needs none.
 *  `isLost`: a text the run found is nowhere else. */
export type End = { isRight: boolean; isCronRight: boolean; isLost: boolean }

export type Remembered = {
    /** The run goes on no more. */
    ended: (end: End) => void
    /** The run is over and its cron is right, but a run beside it goes on: what it found is kept until `ended`. */
    goesOn: () => void
}

/** Take `file` away, keep it for the text in it, or have it say what of `kept` is done. `at` is when its run was last known to go on. */
function end(file: string, kept: Kept, at: number, { isRight, isCronRight, isLost }: End): void {
    if (isRight && !isLost) return drop(file)
    if (!isRight && (!isCronRight || kept.held.isCronRight)) return
    try {
        if (isRight) {
            // by a name that is not tried again
            renameSync(file, `${file}.kept`)
            return console.warn(`[cron] a cron or process definition was changed or deleted, and its text is only in ${file}.kept now`)
        }
        // the person may delete the cron before the rest can be put back
        writeFileAtomicSync(file, JSON.stringify({ ...kept, held: { ...kept.held, isCronRight } }), { mode: 0o600, sync: true })
        utimesSync(file, new Date(at), new Date(at))
    } catch (e) {
        console.error(`[cron] ${file} could not be written: ${message(e)}`)
    }
}

/** Keep `held` on the disk until the run ends. Throws where it cannot be written. */
export function rememberHeld(vault: string, held: Held, top = MACHINE_DIR): Remembered {
    const dir = folderOf(vault, top)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    // the time first, so that the names are in the order the runs began in
    const file = join(dir, `${String(Date.now()).padStart(15, '0')}-${randomUUID()}.json`)
    own.add(file)
    const kept: Kept = { version: VERSION, vault, held }
    const write = (held: Held) => writeFileAtomicSync(file, JSON.stringify({ ...kept, held: { ...held, background: backgroundNow() } }), { mode: 0o600, sync: true })
    write(held)
    // `held` changes as the run goes on, and the next daemon goes by what the run found
    let found = structuredClone(held)
    const off = onBackground(() => {
        try {
            write(found)
        } catch {
            // a command of a process started since is then not told from one of a session, should the daemon die
        }
    })
    const beat = setInterval(() => {
        try {
            const now = new Date()
            utimesSync(file, now, now)
        } catch {
            // the next one says it
        }
    }, BEAT_MS)
    beat.unref?.()
    return {
        goesOn: () => {
            try {
                // from here on the person may edit the cron
                found = structuredClone({ ...held, isCronRight: true })
                write(found)
            } catch (e) {
                console.error(`[cron] ${file} could not be written: ${message(e)}`)
            }
        },
        ended: how => {
            clearInterval(beat)
            off()
            // what is left to put back is tried again like that of an earlier daemon
            own.delete(file)
            triedAt.set(file, Date.now())
            end(file, { ...kept, held: { ...held, background: backgroundNow() } }, Date.now(), how)
        },
    }
}

export type Interrupted = {
    held: Held
    /** The time by which the daemon that ran it was gone, and the run with it: a later change is taken for the person's. */
    until: number
    /** Takes the file away, or leaves it to be tried again. */
    ended: (end: End) => void
}

/** Whether something that a run of `vault` found is still kept. */
export function isAnyHeld(vault: string, top = MACHINE_DIR): boolean {
    try {
        return readdirSync(folderOf(vault, top)).some(f => f.endsWith('.json'))
    } catch {
        return false
    }
}

/** The runs of `vault` that a daemon before this one left unfinished, the oldest first. One whose `ended` was not told that
 *  all is right is given again after {@link AGAIN_MS}, or with `isNow` at once. Its file may hold the only copy of a definition, so it is deleted for
 *  no other reason. */
export function interruptedRuns(vault: string, top = MACHINE_DIR, isNow = false): Interrupted[] {
    let dir: string
    let names: string[]
    try {
        dir = folderOf(vault, top)
        names = readdirSync(dir).filter(f => f.endsWith('.json')).sort()
    } catch {
        return []
    }
    return names.flatMap(name => {
        const file = join(dir, name)
        const now = Date.now()
        if (own.has(file) || (!isNow && now - (triedAt.get(file) ?? -Infinity) < AGAIN_MS)) return []
        triedAt.set(file, now)
        try {
            const at = statSync(file).mtimeMs
            const kept = parse(readFileSync(file, 'utf8'))
            if (kept === undefined) {
                renameSync(file, `${file}.damaged`)
                throw new Error(`it is damaged, and kept as ${file}.damaged`)
            }
            if (kept.version !== VERSION || kept.vault !== vault) throw new Error('it is of another version of Bismuth')
            const ended = (how: End) => end(file, kept, at, how)
            return [{ held: kept.held, until: at + LATE_MS, ended }]
        } catch (e) {
            console.error(`[cron] what an interrupted run found could not be read, so nothing it changed is put back: ${message(e)}`)
            return []
        }
    })
}

/** Undefined for what no version of Bismuth wrote. */
function parse(text: string): Kept | undefined {
    const kept = parseJsonObj(text) as Partial<Kept> | null
    if (typeof kept?.version !== 'number') return undefined
    if (kept.version !== VERSION) return kept as Kept
    const held = kept.held as Partial<Held> | undefined
    return held?.first && held.processes && held.cron && held.crons && held.parents && held.inodes ? (kept as Kept) : undefined
}
