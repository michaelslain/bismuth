// core/src/trashOrigins.ts
// Where each entry of a vault's trash came from, and what the folder rules gave that place when it was deleted.
// The record is in the machine folder, where an agent cannot write: one JSON-lines file for each vault. An entry
// of the trash without a record is closed to agents while the vault hides anything (visibility.ts).
import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { writeFileAtomicSync } from './atomicWrite'
import { bismuthHome, vaultCacheKey } from './bismuthHome'
import { nameFoldFor } from './diskNames'
import { readFolderVisibilitySync } from './folderVisibility'
import { withLockSync } from './lockFile'
import { inTrash, isInInnerVault, preDotStem, resolveFolderVisibility, type Visibility } from './visibility'

/** `from`: the vault-relative place the entry was deleted from. `level`: what the folder rules gave it then. */
export type TrashOrigin = { from: string; level: Visibility }

/** One line of the file. Without `from` and `level` it takes back what an earlier line says of `at`. */
type Line = { at: string; from?: string; level?: Visibility }

/** Past this many lines the file is written again, with the newest half as many of those whose entry is there. */
const MOST_LINES = 20_000
/** The most entries that are looked through in a deleted folder. */
const MOST_IN_FOLDER = 20_000
/** How long a delete waits for another process to be done with the file; one that writes it again takes far less. */
const LOCK_WAIT_MS = 2_000

export const trashLedgerDir = (): string => bismuthHome('trash')

export function trashLedgerFile(vault: string): string {
    let real = resolve(vault)
    try {
        real = realpathSync(real)
    } catch {
        /* a vault that is not there has no trash */
    }
    return join(trashLedgerDir(), `${vaultCacheKey(real)}.jsonl`)
}

function readText(file: string): string {
    try {
        return readFileSync(file, 'utf8')
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return ''
        throw e
    }
}

/** What the lines of `text` say, by entry, in the order of writing. A line that cannot be read says nothing. */
function parse(text: string): Map<string, TrashOrigin> {
    const out = new Map<string, TrashOrigin>()
    for (const line of text.split('\n')) {
        try {
            const { at, from, level } = JSON.parse(line) as Line
            if (typeof at !== 'string') continue
            out.delete(at)
            if (typeof from === 'string' && (level === 'all' || level === 'chat-only' || level === 'hidden')) out.set(at, { from, level })
        } catch {
            /* half a line, or a damaged one */
        }
    }
    return out
}

/** The record of each entry of the trash that has one, by its path (`.trash/<name>`). None when the file cannot be read. */
export function trashOrigins(vault: string): Map<string, TrashOrigin> {
    try {
        return parse(readText(trashLedgerFile(vault)))
    } catch {
        return new Map()
    }
}

/** Writes `line` under the lock of the file, or, where that cannot be had, at its end without it: only a file that is written
 *  again could drop a line of another process, and that waits for the lock. */
function write(vault: string, line: Line): void {
    const file = trashLedgerFile(vault)
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    const add = (): string => {
        const had = readText(file)
        appendFileSync(file, `${had && !had.endsWith('\n') ? '\n' : ''}${JSON.stringify(line)}\n`, { mode: 0o600 })
        return had
    }
    const done = withLockSync(`${file}.lock`, LOCK_WAIT_MS, isHeld => {
        // the line is in the file before that is written again, which may fail
        if (add().split('\n').length > MOST_LINES) shorten(vault, file, isHeld)
    })
    if (!done) add()
}

function shorten(vault: string, file: string, isHeld: () => boolean): void {
    const bytes = readFileSync(file)
    const kept = Array.from(parse(bytes.toString('utf8'))).filter(([at]) => existsSync(join(vault, at))).slice(-MOST_LINES / 2)
    // a process that could not have the lock may have added a line since: the next delete does this then
    if (!isHeld() || statSync(file).size !== bytes.length) return
    writeFileAtomicSync(file, kept.map(([at, origin]) => `${JSON.stringify({ at, ...origin })}\n`).join(''), { mode: 0o600 })
}

/** Whether the folder at `path` holds only folders and files with one name each, and no vault of its own. */
function isPlainTree(path: string): boolean {
    const queue = [path]
    let left = MOST_IN_FOLDER
    for (let dir = queue.pop(); dir !== undefined; dir = queue.pop())
        for (const d of readdirSync(dir, { withFileTypes: true })) {
            if (--left < 0 || ['.settings', 'settings.yaml'].includes(d.name.toLowerCase())) return false
            const at = join(dir, d.name)
            if (d.isDirectory()) queue.push(at)
            else if (!d.isFile() || lstatSync(at).nlink > 1) return false
        }
    return true
}

/** The level to record for the entry now at `at`, deleted from `from`. Undefined when what was shown of it there
 *  cannot be told from these two places and the folder rules. */
function levelAtDelete(vault: string, at: string, from: string): Visibility | undefined {
    if (inTrash(from)) return
    const root = realpathSync(vault)
    const fold = nameFoldFor(root)
    const slash = from.lastIndexOf('/')
    const [dir, name] = [from.slice(0, Math.max(slash, 0)), from.slice(slash + 1)]
    // reached through no link, and in no other vault
    if (fold(realpathSync(join(vault, dir))) !== fold(join(root, dir)) || isInInnerVault(vault, from)) return
    if (lstatSync(join(vault, '.trash')).isSymbolicLink()) return
    const rules = readFolderVisibilitySync(vault)
    if (!rules.ok) return
    const entry = lstatSync(join(vault, at))
    if (entry.isDirectory()) {
        // a rule on a folder in it says more than one level can
        if (Object.keys(rules.map).some(k => fold(k).startsWith(`${fold(from)}/`)) || !isPlainTree(join(vault, at))) return
    } else {
        if (!entry.isFile() || entry.nlink > 1) return
        // a file beside it with the same name before the first dot may be what hides it
        const stem = fold(preDotStem(name))
        if (readdirSync(join(vault, dir), { withFileTypes: true }).some(d => !d.isDirectory() && fold(preDotStem(d.name)) === stem)) return
    }
    // the memory notes go by their own `visibility` alone
    if (`${from}/`.startsWith('.daemon/memory/')) return 'all'
    return resolveFolderVisibility(entry.isDirectory() ? from : dir, rules.map, fold)
}

/** Records that the entry at `from` is now at `at`, both vault-relative, for a move that has happened. Nothing for a
 *  place outside the trash. A move into a folder of the trash takes the record of that folder back. Never throws: an
 *  entry whose record cannot be written has none. */
export function noteTrashed(vault: string, at: string, from: string): void {
    try {
        const [top, name, ...deeper] = at.split('/')
        if (!inTrash(top!) || name === undefined) return
        const item = `.trash/${name}`
        let level: Visibility | undefined
        try {
            if (deeper.length === 0) level = levelAtDelete(vault, at, from)
        } catch (e) {
            console.error(`[trash] cannot tell what was shown of ${at}`, e)
        }
        if (level) write(vault, { at: item, from, level })
        else if (trashOrigins(vault).has(item)) write(vault, { at: item })
    } catch (e) {
        console.error(`[trash] no record of ${at}`, e)
    }
}
