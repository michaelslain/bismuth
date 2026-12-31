// core/src/chat/heldProcesses.ts
// The background processes that wait for the person's answer in a chat (chatProcessWrites.ts), as they read when they last ran:
// one file for each in the machine's daemon folder, written before the process is switched off. An app that ends before the
// answer leaves them, and the next start puts those processes back.
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, rmSync } from 'node:fs'
import { uptime } from 'node:os'
import { join } from 'node:path'
import { readPlainSync } from '@bismuth/memory'
import { writeFileAtomicSync } from '../atomicWrite'
import { bismuthHome } from '../bismuthHome'
import { normalizeForCompare } from '../visibility'

/** `text`: what the process in `file` read when it ran. `held`: what it reads while it waits, null where the agent deleted it. `at`:
 *  when that was written, or was about to be where not `isWritten`. `note`: the last note of it by then (definitionNotes.ts), null for none. `by`: this start of the app, and its process. */
export type HeldProcess = { file: string; text: string; held: string | null; at: number; isWritten: boolean; note?: string | null; by: { id: string; pid: number } }

const OURS = { id: randomUUID(), pid: process.pid }

const folder = () => join(process.env.BISMUTH_DAEMON_DIR || bismuthHome('daemon'), 'held-processes')
const recordOf = (file: string) => join(folder(), `${createHash('sha256').update(normalizeForCompare(file)).digest('hex').slice(0, 32)}.json`)

export function keepHeld(file: string, its: Omit<HeldProcess, 'file' | 'by'>): void {
    mkdirSync(folder(), { recursive: true, mode: 0o700 })
    writeFileAtomicSync(recordOf(file), JSON.stringify({ ...its, file, by: OURS } satisfies HeldProcess), { mode: 0o600, sync: true })
}

export const forgetHeld = (file: string): void => rmSync(recordOf(file), { force: true })

function isRunning(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch (e) {
        return (e as NodeJS.ErrnoException).code === 'EPERM'
    }
}

/** Those whose app is over: nobody waits for their answer. */
export function leftHeld(): HeldProcess[] {
    let names: string[] = []
    try {
        names = readdirSync(folder()).filter(n => n.endsWith('.json'))
    } catch {
        // none was ever held
    }
    const booted = Date.now() - uptime() * 1000
    return names.flatMap(name => {
        try {
            const its = JSON.parse(readPlainSync(join(folder(), name))) as HeldProcess
            if (typeof its.file !== 'string' || typeof its.text !== 'string' || typeof its.at !== 'number' || typeof its.by?.pid !== 'number') return []
            const isOver = its.by.id !== OURS.id && (its.by.pid === process.pid || its.at < booted || !isRunning(its.by.pid))
            return isOver ? [its] : []
        } catch {
            return []
        }
    })
}
