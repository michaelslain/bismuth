// Which processes the daemon itself started, kept in the machine's daemon folder and never in a vault, where a script
// could name any process of the person's and have the daemon stop it. The pid file in the vault (daemon/process.ts) counts
// only when this says the same.
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { writeFileAtomicSync } from '../../../core/src/atomicWrite.ts'
import { MACHINE_DIR } from './config.ts'

const fileOf = (vault: string, name: string, top: string) =>
    join(top, 'started-processes', createHash('sha256').update(`${vault}\0${name}`).digest('hex').slice(0, 32))

/** Notes that `record`, the text of a pid file, is of a process the daemon started as `name` of `vault`. */
export function noteStarted(vault: string, name: string, record: string, top = MACHINE_DIR): void {
    const file = fileOf(vault, name, top)
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    writeFileAtomicSync(file, record, { mode: 0o600 })
}

/** Whether the daemon wrote `record` for `name` of `vault`. */
export function isStarted(vault: string, name: string, record: string, top = MACHINE_DIR): boolean {
    try {
        return readFileSync(fileOf(vault, name, top), 'utf8') === record
    } catch {
        return false
    }
}

/** Never throws: what stays names a process that is gone. */
export function forgetStarted(vault: string, name: string, top = MACHINE_DIR): void {
    try {
        rmSync(fileOf(vault, name, top), { force: true })
    } catch {
        // as said
    }
}
