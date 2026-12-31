// core/src/connectionWriter.ts
// Which process sends the server a request. What a request says of itself, a script can say too: a page's `Origin`, or
// another command's name (commandWriter.ts). The system knows better which process holds the other end of a connection. It is
// asked only while a run of the daemon goes by the answer, since a run is what an undo tells from the person.
import { readFileSync, readdirSync, readlinkSync } from 'node:fs'
import { join } from 'node:path'
import { outputOf, writerOfPid, type CommandWriter } from './commandWriter'
import { isRecording } from './daemonRuns/userWrites'
import { daemonMachineDir } from './vaultRegistry'

/** How long the holder of a connection is taken for the same: a page sends many requests by one. */
const KNOWN_MS = 5_000
/** How long the system may take to answer. */
const LIMIT_MS = 2_000

/** The number of the socket on the port `client` of this computer that is connected to the port `server`, in what
 *  `/proc/net/tcp` or `/proc/net/tcp6` holds. */
export function socketIn(table: string, client: number, server: number): string | undefined {
    const port = (at: string | undefined) => parseInt(at?.split(':')[1] ?? '', 16)
    for (const row of table.split('\n').slice(1)) {
        const [, local, remote, , , , , , , inode] = row.trim().split(/\s+/)
        if (port(local) === client && port(remote) === server && inode !== undefined && inode !== '0') return inode
    }
    return undefined
}

/** The process in what `lsof -Fpn` printed whose end of a connection is the port `client`, with the port `server` at the other. */
export function holderIn(listed: string, client: number, server: number): number | undefined {
    let pid: number | undefined
    for (const line of listed.split('\n')) {
        if (line.startsWith('p')) pid = Number(line.slice(1))
        else if (line.startsWith('n') && new RegExp(`:${client}->.*:${server}$`).test(line)) return pid
    }
    return undefined
}

const textOr = (path: string): string => {
    try {
        return readFileSync(path, 'utf8')
    } catch {
        return ''
    }
}

const namesOr = (dir: string): string[] => {
    try {
        return readdirSync(dir)
    } catch {
        // over by now, or another user's
        return []
    }
}

function holderOnLinux(client: number, server: number): number | undefined {
    const inode = ['tcp', 'tcp6'].map(t => socketIn(textOr(`/proc/net/${t}`), client, server)).find(i => i !== undefined)
    if (inode === undefined) return undefined
    const isIt = (fd: string) => {
        try {
            return readlinkSync(fd) === `socket:[${inode}]`
        } catch {
            return false
        }
    }
    const pid = namesOr('/proc').filter(n => /^\d+$/.test(n)).find(n => namesOr(`/proc/${n}/fd`).some(fd => isIt(`/proc/${n}/fd/${fd}`)))
    return pid === undefined ? undefined : Number(pid)
}

const holderOnMac = async (client: number, server: number): Promise<number | undefined> =>
    holderIn(await outputOf('/usr/sbin/lsof', ['-nP', `-iTCP:${client}`, '-sTCP:ESTABLISHED', '-Fpn'], LIMIT_MS), client, server)

async function look(client: number, server: number): Promise<CommandWriter | undefined> {
    try {
        const pid = process.platform === 'linux' ? holderOnLinux(client, server) : process.platform === 'darwin' ? await holderOnMac(client, server) : undefined
        return pid === undefined ? undefined : await writerOfPid(pid, LIMIT_MS)
    } catch {
        return undefined
    }
}

const known = new Map<string, { at: number; its: Promise<CommandWriter | undefined> }>()

/** The process that holds the port `client` of a connection to the port `server` of this computer, and what started it.
 *  Undefined where the system does not say, as on Windows. */
export function writerOfConnection(client: number, server: number): Promise<CommandWriter | undefined> {
    const now = performance.now()
    for (const [key, { at }] of known) if (now - at >= KNOWN_MS) known.delete(key)
    const key = `${client} ${server}`
    const had = known.get(key)
    if (had) return had.its
    const its = look(client, server)
    known.set(key, { at: now, its })
    return its
}

/** Whether the daemon puts right what a run did to the crons and processes, of any vault: it goes by who changed one. */
const isAnyRunHeld = (): boolean => {
    const top = join(daemonMachineDir(), 'held-definitions')
    return namesOr(top).some(dir => namesOr(join(top, dir)).some(name => !name.endsWith('.kept')))
}

/** Answers requests in the order they came, though who sent one takes a moment to tell: two saves of a note that change
 *  places would leave the older text. */
export function inOrder(): <T>(vault: string, find: () => Promise<CommandWriter | undefined>, answer: (its?: CommandWriter) => T | Promise<T>) => Promise<T> {
    let waiting = 0
    let last: Promise<unknown> = Promise.resolve()
    return async (vault, find, answer) => {
        const isAsked = isRecording(vault) || isAnyRunHeld()
        // nobody waits, so nothing can be overtaken
        if (!isAsked && waiting === 0) return await answer()
        waiting++
        const its = isAsked ? find() : undefined
        const turn = last.then(() => its)
        last = turn
        const by = await turn
        waiting--
        return await answer(by)
    }
}
