// core/src/linkFix/moveStore.ts
// What the last moves changed in the files that link to them, for a move that takes one back: the app and every
// `bismuth` command read the same, and a restart forgets nothing. One file per vault in `~/.bismuth/moves`, which only
// the person can read and no agent's shell can (machineDenyPaths): it holds names out of links, also of hidden notes,
// and no other words. A file's text is known by its hash, so the names go back only into the text the move left.
//
// It is a help and never a condition: a store that cannot be read or written makes a move back follow the links the
// way any move does.
import { createHash } from 'node:crypto'
import { mkdirSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { readPlainSync } from '../../../memory/src/plainFile'
import { writeFileAtomicSync } from '../atomicWrite'
import { bismuthHome } from '../bismuthHome'
import { withFileLock } from '../files'
import { isRecord } from './values'
import type { Edit } from './rewrite'

/** The targets a move left in a file though they lead elsewhere now, those it gave to links, and the hash of the
 *  text after it. */
export type Names = { kept: string[]; written: string[]; hash: string }

/** What a move changed, by path after it. */
export type DoneMove = {
    from: string
    to: string
    /** The hash of the text after the move, and the edits that make the text of before out of it. */
    texts: Record<string, { hash: string; back: Edit[] }>
    names: Record<string, Names>
}

const KEPT_MOVES = 50
const KEPT_CHARS = 8 * 1024 * 1024

export const hashOf = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 32)

export const movesDir = (): string => bismuthHome('moves')

function fileOf(root: string): string {
    let real = root
    try {
        real = realpathSync.native(root)
    } catch {
        // no such folder: the name as given
    }
    return `${createHash('sha256').update(real).digest('hex').slice(0, 24)}.json`
}

const isEdit = (v: unknown): v is Edit =>
    isRecord(v) && Number.isInteger(v.start) && Number.isInteger(v.end) && typeof v.text === 'string' && (v.start as number) >= 0 && (v.end as number) >= (v.start as number)
const isNames = (v: unknown): v is string[] => Array.isArray(v) && v.every(s => typeof s === 'string')

function isDone(v: unknown): v is DoneMove {
    if (!isRecord(v) || typeof v.from !== 'string' || typeof v.to !== 'string' || !isRecord(v.texts) || !isRecord(v.names)) return false
    return (
        Object.values(v.texts).every(t => isRecord(t) && typeof t.hash === 'string' && Array.isArray(t.back) && t.back.every(isEdit)) &&
        Object.values(v.names).every(n => isRecord(n) && typeof n.hash === 'string' && isNames(n.kept) && isNames(n.written))
    )
}

function read(path: string): DoneMove[] {
    try {
        const all: unknown = JSON.parse(readPlainSync(path))
        return Array.isArray(all) ? all.filter(isDone) : []
    } catch {
        return []
    }
}

/** Whether one of the last moves took `a` to `b`, or `b` to `a`, by itself or in a folder, and links followed it. */
export const wasMoved = (root: string, a: string, b: string): boolean => {
    const isWay = (from: string, to: string) => (a === from && b === to) || (a.startsWith(`${from}/`) && b === to + a.slice(from.length))
    return read(join(movesDir(), fileOf(root))).some(m => isWay(m.from, m.to) || isWay(m.to, m.from))
}

/** Runs `work` while no other process finishes the vault's owed moves. `isHeld` is asked before each step of it. */
export async function finishingAlone(root: string, work: (isHeld: () => boolean) => Promise<void>): Promise<void> {
    const dir = movesDir()
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    await withFileLock(dir, `finish-${fileOf(root)}`, work)
}

/** Has `change` make the new list of the vault's moves out of the kept one, oldest first, held against every other
 *  process. Null keeps the list. Never throws: `change` sees no moves then, and nothing is kept. */
export async function changeDone(root: string, change: (moves: DoneMove[]) => DoneMove[] | null): Promise<void> {
    const file = fileOf(root)
    let isAsked = false
    try {
        const dir = movesDir()
        mkdirSync(dir, { recursive: true, mode: 0o700 })
        await withFileLock(dir, file, async stillHeld => {
            const path = join(dir, file)
            isAsked = true
            let next = change(read(path))
            if (!next || !stillHeld()) return
            next = next.slice(-KEPT_MOVES)
            const sizes = next.map(m => JSON.stringify(m).length)
            let size = sizes.reduce((n, one) => n + one, 0)
            while (size > KEPT_CHARS && next.length) {
                size -= sizes.shift()!
                next = next.slice(1)
            }
            if (next.length) writeFileAtomicSync(path, JSON.stringify(next), { mode: 0o600 })
            else rmSync(path, { force: true })
        })
    } catch {
        // an agent's shell is not let at the folder
        if (!isAsked) change([])
    }
}
