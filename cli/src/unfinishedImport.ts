// What an import into a folder has put there so far, kept in `~/.bismuth/imports/` while it runs. An import that is
// killed takes nothing back itself, so the next one into the same folder does: it removes what the notes name, and only
// when that is all there is, each file is still as the import left it, and the new import writes each of them again.
// Anything else in the folder is somebody's, and the import then refuses and deletes nothing.
//
// The notes name each file by a hash, so they tell nobody what a hidden note is called.
import { createHash, randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, unlinkSync, type BigIntStats, type Dirent } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { bismuthHome, vaultCacheKey } from '../../core/src/bismuthHome'
import { pidAlive } from '../../core/src/daemonState'
import { checkOutsideWrite, movedMeanwhile } from '../../core/src/outsideWrite'
import { processStart } from '../../core/src/processStart'
import { standIn } from '../../core/src/standIn'
import { tmpKey } from '../../core/src/tmpFile'
import { normalizeForCompare } from '../../core/src/visibility'

/** Entries at the top of a folder that Bismuth or the system puts there by itself. */
export const SEED_ENTRIES = new Set(['.settings', '.daemon', '.git', '.DS_Store'])

/** An import that runs. `by`: who started it. `from`: a hash of the folder it reads. */
type Owner = { pid: number; start: string | null; by: 'person' | 'agent'; from: string }
/** `changed`: when the system last noted a change of the file, its mode and tags included; there once it has its name. */
type Line = Partial<Owner> & { dir?: string; file?: string; state?: string; changed?: string }

export type Leftovers = { files: string[]; folders: string[]; temps: string[] }
export type Unfinished =
    /** Another import writes there now. */
    | { kind: 'running' }
    /** No import left anything there, or the folder holds something that no import put there. */
    | { kind: 'not ours'; path?: string }
    | { kind: 'left'; leftovers: Leftovers; notes: string[] }

const notesDir = () => bismuthHome('imports')
const nameKey = (rel: string) => createHash('sha1').update(rel.normalize('NFC')).digest('hex')
const stateOf = (s: BigIntStats) => `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}`
const statOf = (path: string) => lstatSync(path, { bigint: true })
/** How long the notes of an import may stay as they are while it runs, where only its number tells. */
const QUIET_MS = 60 * 60_000
const TMP_NAME = /^\.([0-9a-f]{16})\.(\d+)\.\d+\.tmp$/

const linesOf = (file: string): Line[] =>
    readFileSync(file, 'utf8')
        .split('\n')
        .flatMap(l => {
            try {
                return l ? [JSON.parse(l) as Line] : []
            } catch {
                return [] // cut off by the kill
            }
        })

/** Each file that `lines` tell of, as it was last noted. */
const filesOf = (lines: Line[]) => new Map(lines.flatMap(l => (l.file && l.state ? [[l.file, l] as const] : [])))
const isAsNoted = (note: Line | undefined, stat: BigIntStats) =>
    note?.state === stateOf(stat) && (note.changed === undefined || note.changed === String(stat.ctimeNs))

/** The notes of each import into `out` that did not end, `out` being a real path. */
function notesOn(out: string): string[] {
    const key = `${vaultCacheKey(out)}.`
    try {
        return readdirSync(notesDir()).filter(n => n.startsWith(key)).map(n => join(notesDir(), n))
    } catch {
        return []
    }
}

/** The import a file of notes belongs to, by its name: one that takes the notes over renames them. */
const pidOf = (notes: string) => Number(basename(notes).split('.')[1])

async function isRunning(notes: string, lines: Line[]): Promise<boolean> {
    const pid = pidOf(notes)
    if (!pidAlive(pid)) return false
    const start = lines.findLast(l => l.pid === pid)?.start
    const now = await processStart(pid)
    if (start && now) return start === now
    // the system does not say when a process started, so a later one may have the number
    return Date.now() - statSync(notes).mtimeMs < QUIET_MS
}

function* entriesOf(root: string, dir = ''): Generator<{ rel: string; entry: Dirent }> {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
        if (entry.name === '.DS_Store' || (!dir && SEED_ENTRIES.has(entry.name))) continue
        const rel = dir ? `${dir}/${entry.name}` : entry.name
        yield { rel, entry }
        if (entry.isDirectory()) yield* entriesOf(root, rel)
    }
}

/** What earlier imports left in `out`, a real path. `from`: the folder the new import reads. `writes`: the files the new import writes there, once it knows them.
 *  `report`: where the report goes when that is beside the folder. `mine`: the notes of this import. */
export async function unfinishedIn(
    out: string,
    { by, from, writes, report, mine }: { by: Owner['by']; from: string; writes?: string[]; report?: string; mine?: string },
): Promise<Unfinished> {
    const notes = notesOn(out).filter(n => n !== mine)
    const lines: Line[] = []
    for (const file of notes) {
        let own: Line[]
        try {
            own = linesOf(file)
        } catch {
            return { kind: 'running' } // taken over just now
        }
        if (await isRunning(file, own)) return { kind: 'running' }
        lines.push(...own)
    }
    // an agent takes back only what an agent's import wrote
    if (notes.length === 0 || (by === 'agent' && lines.some(l => l.by === 'person'))) return { kind: 'not ours' }
    const pids = new Set(lines.flatMap(l => l.pid ?? []))
    const files = filesOf(lines)
    // the copy of another folder may be all that is left of it
    const isSameSource = lines.every(l => l.from === undefined || l.from === nameKey(from))
    const folders = new Set(lines.flatMap(l => l.dir ?? []))
    const written = writes && new Set(writes.map(nameKey))
    const isTemp = (name: string) => pids.has(Number(TMP_NAME.exec(name)?.[2]))
    const found: Leftovers = { files: [], folders: [], temps: [] }
    if (existsSync(out)) {
        for (const { rel, entry } of entriesOf(out)) {
            const key = nameKey(rel)
            if (entry.isDirectory()) {
                if (folders.has(key)) found.folders.push(rel)
            } else if (entry.isFile() && isTemp(entry.name)) found.temps.push(join(out, rel))
            else if (isSameSource && entry.isFile() && isAsNoted(files.get(key), statOf(join(out, rel))) && written?.has(key) !== false) found.files.push(rel)
            else return { kind: 'not ours', path: rel }
        }
        if (folders.has(nameKey(''))) found.folders.unshift('')
    }
    if (report && existsSync(dirname(report))) {
        const beside = realpathSync.native(dirname(report))
        found.temps.push(...readdirSync(beside).filter(n => isTemp(n) && TMP_NAME.exec(n)?.[1] === tmpKey(basename(report))).map(n => join(beside, n)))
    }
    return { kind: 'left', leftovers: found, notes }
}

/** Runs `work` on the name of `path`, a real path, standing in its folder: a link that a script puts on the way meanwhile
 *  leads to nothing. */
function atRealPlace(path: string, work: (name: string) => void): void {
    checkOutsideWrite(path, { replaces: true })
    const dir = dirname(path)
    const done = standIn(dir, real => {
        if (normalizeForCompare(real) !== normalizeForCompare(dir)) return false
        work(basename(path))
        return true
    })
    if (!done) throw movedMeanwhile(path)
}

/** The notes of an import that runs. */
export class ImportNotes {
    #file: string | undefined
    readonly #out: string
    readonly #owner: Owner

    private constructor(out: string, owner: Owner, file: string) {
        this.#out = out
        this.#owner = owner
        this.#file = file
    }

    /** Starts the notes of an import of the folder `from` into `out`, both real paths. An import works without them where the folder for them
     *  cannot be written, as in the sandbox of an agent: when killed, it then leaves what it wrote. */
    static async start(out: string, from: string, by: Owner['by']): Promise<ImportNotes> {
        const owner: Owner = { pid: process.pid, start: await processStart(process.pid), by, from: nameKey(from) }
        const notes = new ImportNotes(out, owner, join(notesDir(), `${vaultCacheKey(out)}.${process.pid}.${randomBytes(4).toString('hex')}.jsonl`))
        try {
            mkdirSync(notesDir(), { recursive: true, mode: 0o700 })
        } catch {
            /* the first line says so */
        }
        notes.#add(owner)
        return notes
    }

    get file(): string | undefined {
        return this.#file
    }

    #add(line: Line): void {
        if (!this.#file) return
        try {
            appendFileSync(this.#file, `${JSON.stringify(line)}\n`, { mode: 0o600 })
        } catch {
            // no notes at all; or a line is missing, and the next import then finds a file it does not know and stops
            if (!existsSync(this.#file)) this.#file = undefined
        }
    }

    /** Right before the folder `rel` is made. */
    folder(rel: string): void {
        this.#add({ dir: nameKey(rel) })
    }

    /** Right before the new file `rel` gets its name, `stat` telling of it under the one it has until then, and right after,
     *  which counts as a change of the file. */
    placing(rel: string, stat: BigIntStats, isPlaced: boolean): void {
        this.#add({ file: nameKey(rel), state: stateOf(stat), ...(isPlaced ? { changed: String(stat.ctimeNs) } : {}) })
    }

    /** Removes what `left` found. Its notes are taken over first, so that two imports never do this at once, and one that
     *  is killed meanwhile leaves them to the next. Throws when a file has changed, or another import was faster. */
    takeBack({ leftovers, notes }: Extract<Unfinished, { kind: 'left' }>): void {
        const taken = notes.map(from => {
            const [key, , id] = basename(from).split('.')
            const to = join(notesDir(), `${key}.${process.pid}.${id}.jsonl`)
            renameSync(from, to)
            appendFileSync(to, `\n${JSON.stringify({ pid: this.#owner.pid, start: this.#owner.start })}\n`)
            return to
        })
        const noted = filesOf(taken.flatMap(linesOf))
        for (const rel of leftovers.files) {
            atRealPlace(join(this.#out, rel), name => {
                if (!isAsNoted(noted.get(nameKey(rel)), statOf(name))) throw new Error(`"${rel}" has changed`)
                unlinkSync(name)
            })
        }
        for (const path of leftovers.temps) atRealPlace(path, unlinkSync)
        for (const rel of leftovers.folders.reverse())
            try {
                atRealPlace(join(this.#out, rel), name => rmdirSync(name))
            } catch {
                /* something else is in it */
            }
        for (const to of taken) rmSync(to, { force: true })
    }

    /** The import ended, or took everything back itself. */
    end(): void {
        if (this.#file) rmSync(this.#file, { force: true })
        this.#file = undefined
    }
}
