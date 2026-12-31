// Which process a `bismuth` command that notes its writes as the person's comes from. A script that a session of the daemon
// runs can take away the variables that mark an agent, and then its command looks like the person's own. So each note of a
// command says what it was started by, and the daemon, which knows its sessions, judges that when it reads the note
// (daemon/src/daemon/commandOrigin.ts).
import { AsyncLocalStorage } from 'node:async_hooks'
import { execFile, spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

/** One process: `startedAt` is only known to the second. */
/** `isSystem`: it is what takes in a process whose parent is over, besides the system's first one. */
export type LineProc = { pid: number; group: number; startedAt: number; isSystem?: boolean }

/** `line`: the command and all that is above it, up to the system's first process, which is left out. `from`: what the
 *  system says the command goes back to, the process responsible for it on a Mac and its place among the services on Linux.
 *  `isPage`: it asked as a page does, so it may be the person's own window. `isGone`: it hung up before anyone could look at
 *  it, so `line` is what it said of itself, or empty. */
export type CommandWriter = { line: LineProc[]; from?: number | string; isPage?: true; isGone?: true }

/** `[[days-]hours:]minutes:seconds`, as `ps` gives the age of a process. */
export function ageOf(etime: string): number {
    const [clock, days = '0'] = etime.split('-').reverse() as [string, string?]
    return Number(days) * 86_400 + clock.split(':').reduce((sum, part) => sum * 60 + Number(part), 0)
}

let responsible: ((pid: number) => number) | undefined | null = null

/** Undefined on a system without this call, which no header of Apple's names. */
function responsibleCall(): ((pid: number) => number) | undefined {
    try {
        const { dlopen } = createRequire(import.meta.url)('bun:ffi') as typeof import('bun:ffi')
        const lib = dlopen('/usr/lib/libSystem.B.dylib', { responsibility_get_pid_responsible_for_pid: { args: ['i32'], returns: 'i32' } })
        return pid => lib.symbols.responsibility_get_pid_responsible_for_pid(pid)
    } catch {
        return undefined
    }
}

/** The process that macOS holds responsible for `pid`; undefined where it names none. */
export function responsiblePid(pid: number): number | undefined {
    if (process.platform !== 'darwin') return undefined
    responsible = responsible === null ? responsibleCall() : responsible
    const of = responsible?.(pid)
    return of !== undefined && of > 0 ? of : undefined
}

export function cgroupOf(pid: number): string | undefined {
    try {
        return readFileSync(`/proc/${pid}/cgroup`, 'utf8')
    } catch {
        return undefined
    }
}

/** The line of `pid` in `listed`, what `ps -axo pid=,ppid=,pgid=,etime=,comm=` prints at `now`. */
export function lineIn(listed: string, pid: number, now: number): LineProc[] {
    const all = new Map(
        listed.split('\n').flatMap(l => {
            const [pid, ppid, group, etime, name] = l.trim().split(/\s+/)
            return etime === undefined ? [] : [[Number(pid), { ppid: Number(ppid), group: Number(group), startedAt: now - ageOf(etime) * 1000, name }] as const]
        }),
    )
    const line: LineProc[] = []
    for (let at = pid; at > 1 && line.length < 100; ) {
        const p = all.get(at)
        if (!p) break
        line.push({ pid: at, group: p.group, startedAt: p.startedAt, ...(p.ppid === 1 && p.name === 'systemd' && { isSystem: true }) })
        at = p.ppid
    }
    return line
}

/** By its place, since what started the command says where names are looked for. */
const PS = ['/bin/ps', '/usr/bin/ps', '/run/current-system/sw/bin/ps']

const PS_ARGS = ['-axo', 'pid=,ppid=,pgid=,etime=,comm=']
const psPath = () => PS.find(p => existsSync(p)) ?? 'ps'
const outputOptions = (timeout: number) => ({ encoding: 'utf8' as const, timeout, maxBuffer: 1 << 26, env: { LC_ALL: 'C', PATH: process.env.PATH } })

/** What the program at `path` prints within `limitMs`; empty where it fails. */
export const outputOf = (path: string, args: string[], limitMs: number): Promise<string> =>
    new Promise(done => execFile(path, args, outputOptions(limitMs), (_, stdout) => done(stdout ?? '')))

function writerIn(listed: string, pid: number, now: number): CommandWriter | undefined {
    const line = lineIn(listed, pid, now)
    return line.length === 0 ? undefined : { line, from: process.platform === 'darwin' ? responsiblePid(pid) : cgroupOf(pid) }
}

/** Undefined where the system does not say, as on Windows. */
function look(): CommandWriter | undefined {
    if (process.platform === 'win32') return undefined
    const now = Date.now()
    return writerIn(spawnSync(psPath(), PS_ARGS, outputOptions(5_000)).stdout ?? '', process.pid, now)
}

/** The process `pid` as a {@link CommandWriter}, looked up within `limitMs`; undefined where the system does not say. */
export async function writerOfPid(pid: number, limitMs: number): Promise<CommandWriter | undefined> {
    if (process.platform === 'win32') return undefined
    const now = Date.now()
    return writerIn(await outputOf(psPath(), PS_ARGS, limitMs), pid, now)
}

let isCommand = false
let writer: CommandWriter | undefined

/** From here on, this process is one command of the person's, or of a script that looks like them. */
export const runsOneCommand = (): void => void (isCommand = true)

/** From here on, this process is a server that a command started. What is written there by a request that does not say who
 *  makes it is of what started the server; looked up now, since that can be over by the first request. */
export function runsServer(): void {
    isCommand = true
    writer = look()
}

/** The command that asked for what is done now, in the server that a command has write for it. Null for the person, who
 *  does it in a window. */
const asked = new AsyncLocalStorage<CommandWriter | null>()

/** Says of the owner's request to a server which command makes it: {@link CommandWriter} as base64 of its JSON. */
export const WRITER_HEADER = 'x-bismuth-writer'
export const writerHeader = (): Record<string, string> => {
    const its = commandWriter()
    return its ? { [WRITER_HEADER]: Buffer.from(JSON.stringify(its)).toString('base64') } : {}
}

function writerOfHeader(header: string | null): CommandWriter | undefined {
    try {
        return header === null ? undefined : asWriter(JSON.parse(Buffer.from(header, 'base64').toString('utf8')))
    } catch {
        // no command of ours sent it
        return undefined
    }
}

/** Runs `run`, which answers a request with this {@link WRITER_HEADER}; what it notes is of that command. */
export function forWriter<T>(header: string | null, run: () => T): T {
    const its = writerOfHeader(header)
    return its ? asked.run(its, run) : run()
}

/** Says of a window's request which command from outside ({@link sendCommand} of uiControl.ts) had the window make it. */
export const FOR_HEADER = 'x-bismuth-for'

/** Whether a page in a browser or in the app made the request: a script's has none of these. */
const isFromPage = (headers: Headers): boolean => headers.has('origin') || headers.has('sec-fetch-site')

/** What a calendar sync brings in is what the person wrote on Google. Were it a run's, an undo would take it out of the base, and
 *  the next sync would delete it on Google. */
const ALWAYS_THE_PERSONS = '/gcal/sync'

/** Runs `run`, which answers a request of the owner to `path` with these headers, for the command that made it or had a window make
 *  it (`writerOf` knows that by its id), or for the person in a window. `sender` is the process that the system says sent it
 *  (connectionWriter.ts), which goes before what the request says of itself. A page that is gone is the person's window, which
 *  saves as it closes; any other sender that is gone stays marked so, since a command of ours waits for its answer. */
export function forRequest<T>(path: string, headers: Headers, writerOf: (id: string) => CommandWriter | undefined, run: () => T, sender?: CommandWriter): T {
    if (path === ALWAYS_THE_PERSONS) return asked.run(null, run)
    const header = headers.get(WRITER_HEADER)
    const sent = sender?.isGone ? (isFromPage(headers) ? undefined : { ...sender, ...writerOfHeader(header), isGone: true as const }) : sender && isFromPage(headers) ? { ...sender, isPage: true as const } : sender
    const its = writerOf(headers.get(FOR_HEADER) ?? '') ?? sent
    if (its) return asked.run(its, run)
    if (header !== null) return forWriter(header, run)
    return isFromPage(headers) ? asked.run(null, run) : run()
}

/** What to say of this process in a note of a write; undefined in one that serves the app, but for what a command asked of it.
 *  Looked up at the first note, since what started the command can be gone by the next. */
export function commandWriter(): CommandWriter | undefined {
    const its = asked.getStore()
    if (its !== undefined) return its ?? undefined
    if (isCommand) writer ??= look()
    return writer
}

/** Whether two commands were started by the same: a note of the one may be joined with one of the other. */
export const isSameStarter = (a: CommandWriter | undefined, b: CommandWriter | undefined): boolean => starterOf(a) === starterOf(b)

/** What started a command, as text to compare. */
export const starterOf = (its: CommandWriter | undefined): string => (its ? JSON.stringify([its.from, its.isPage, its.isGone, its.line.slice(1).map(p => p.pid)]) : '')

/** `value`, read from a file, as a {@link CommandWriter}; undefined for anything else. */
export function asWriter(value: unknown): CommandWriter | undefined {
    const { line, from, isPage, isGone } = (value ?? {}) as Partial<CommandWriter>
    if (!Array.isArray(line) || (line.length === 0 && isGone !== true) || !line.every(p => [p?.pid, p?.group, p?.startedAt].every(Number.isFinite))) return undefined
    return { line, ...((typeof from === 'number' || typeof from === 'string') && { from }), ...(isPage === true && { isPage }), ...(isGone === true && { isGone }) }
}
