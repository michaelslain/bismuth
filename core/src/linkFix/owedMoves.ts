// core/src/linkFix/owedMoves.ts
// The moves an agent made whose links in notes hidden from it are still to follow. The agent's process cannot read
// those notes, and must not learn that there are any, so it writes down every move it makes in a vault that hides
// something, and the app finishes it as the person (finishOwed in moveLinks.ts). One small file per move in
// `.daemon/state/moves-owed`: the two paths the agent moved and which agent it was, and no hidden name.
//
// An agent can write in that folder and leave a link in place of anything there, and the app works outside every
// sandbox. So a file is only ever made, read whole or taken away, by its bare name, standing in the very folder, and
// nothing goes through a link: no text of the app's lands anywhere else.
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { openAt } from '../checkedWrite'
import { mayCommandWriteIn } from '../daemonFolders'
import { makeHeld, refuseLinkToNothing } from '../heldFolder'
import { checkOutsideWrite, movedMeanwhile } from '../outsideWrite'
import { isSamePlace } from '../samePlace'
import { standIn } from '../standIn'
import { isInLinkedDaemon } from '../strayLink'
import { leadsTo, type VisibilityChannel } from '../visibility'
import { isRecord } from './values'

/** The folder, by its path in the vault. */
export const OWED_DIR = '.daemon/state/moves-owed'

export type OwedMove = { from: string; to: string; channel: VisibilityChannel }

/** More moves than an app that is closed for weeks would find. The oldest go first. */
const MAX_OWED = 500
const MAX_BYTES = 10_000
/** When it was made, and a part of its own: the names sort as the moves happened. */
const NAME = /^\d{15}-\d{6}-[0-9a-f-]{36}\.json$/

const isPath = (v: unknown): v is string =>
    typeof v === 'string' && v !== '' && v.length < 4096 && !/[\\\0\r\n]/.test(v) && v.split('/').every(s => s !== '' && s !== '.' && s !== '..')

function parsed(text: string): OwedMove | null {
    try {
        const v: unknown = JSON.parse(text)
        if (!isRecord(v) || !isPath(v.from) || !isPath(v.to)) return null
        if (v.channel !== 'chat' && v.channel !== 'daemon') return null
        return { from: v.from, to: v.to, channel: v.channel }
    } catch {
        return null
    }
}

/** Runs `work` standing in the folder, made first with `make`. Undefined, with nothing done, where there is none or a
 *  link leads there. A `.daemon` that is kept elsewhere as a whole is the person's arrangement, but in a hidden folder. */
function inOwed<T>(root: string, make: boolean, work: () => T): T | undefined {
    const daemon = leadsTo(join(root, '.daemon'))
    if (!mayCommandWriteIn(root, daemon)) return undefined
    const isAt = (real: string, ...inner: string[]) => isSamePlace(real, [daemon, ...inner].join(sep))
    if (make) {
        refuseLinkToNothing(join(root, '.daemon'))
        makeHeld(daemon, () => movedMeanwhile(join(root, '.daemon')))
    }
    const enter = (names: string[], real: string, inner: string[]): T | undefined => {
        if (!isAt(real, ...inner)) return undefined
        const [name, ...rest] = names
        if (name === undefined) return work()
        if (make)
            try {
                mkdirSync(name)
            } catch (e) {
                if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
            }
        return standIn(name, at => enter(rest, at, [...inner, name]))
    }
    return standIn(daemon, real => enter(['state', 'moves-owed'], real, []))
}

let made = 0

/** Writes `moves` down, in the order they happened. */
export function owe(root: string, moves: OwedMove[]): void {
    if (!moves.length) return
    const file = join(root, OWED_DIR, 'move.json')
    // a `.daemon` that the person keeps elsewhere as a whole needs no yes, as for a lock there
    if (!isInLinkedDaemon(root, file)) checkOutsideWrite(file, { ahead: true })
    const isDone = inOwed(root, true, () => {
        for (const move of moves) {
            const name = `${String(Date.now()).padStart(15, '0')}-${String(made++ % 1_000_000).padStart(6, '0')}-${crypto.randomUUID()}.json`
            const fd = openAt(name, true, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL)
            try {
                writeFileSync(fd, JSON.stringify(move))
            } finally {
                closeSync(fd)
            }
        }
        return true
    })
    if (!isDone) throw new Error(`${OWED_DIR} is a link to another place`)
}

function drop(name: string): void {
    try {
        unlinkSync(name)
    } catch {
        // gone, or a folder
    }
}

/** The moves owed, oldest first, each by its id and with when it was written down. What is no such move is taken away. */
export function owedMoves(root: string): { id: string; at: number; move: OwedMove }[] {
    return (
        inOwed(root, false, () => {
            const names = readdirSync('.').filter(n => NAME.test(n)).sort()
            names.slice(0, -MAX_OWED).forEach(drop)
            return names.slice(-MAX_OWED).flatMap(id => {
                let move: OwedMove | null = null
                try {
                    const fd = openAt(id, true, constants.O_RDONLY)
                    try {
                        // still being written by the agent's process
                        const { size } = fstatSync(fd)
                        if (size === 0) return []
                        if (size <= MAX_BYTES) move = parsed(readFileSync(fd, 'utf8'))
                    } finally {
                        closeSync(fd)
                    }
                } catch {
                    // a link, or no file
                }
                if (!move) drop(id)
                return move ? [{ id, at: Number(id.slice(0, 15)), move }] : []
            })
        }) ?? []
    )
}

/** Strikes off moves; whether they are gone. */
export const settleOwed = (root: string, ids: string[]): boolean =>
    inOwed(root, false, () => {
        ids.forEach(drop)
        return ids.every(id => !lstatSync(id, { throwIfNoEntry: false }))
    }) ?? false
