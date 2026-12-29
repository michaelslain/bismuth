// A script that a cron's session starts can go on after the session is over, and change the cron and process
// definitions once its guard (definitionGuard.ts) has put them back. So as long as one does, a guard goes on too.
import { existsSync, readFileSync, readlinkSync } from 'node:fs'
import { join, sep } from 'node:path'
import { leadsTo } from '../../../core/src/visibility.ts'
import type { DefinitionGuard, GuardedRun } from './definitionGuard.ts'

/** How often the definitions are looked at while a script goes on. They are too before each time the daemon goes by them. */
const LOOK_MS = 5_000
/** Of those looks, the ones that also ask whether it still goes on: every so many. */
const SCAN_EVERY = 6
/** For as long as this after the run, a script may still hang under its session, which is closing, or the system may not
 *  say what runs. Each look asks then. */
const UNSURE_MS = 30_000

/** What `ps` says of a process. `age` is in seconds. `isTyped`: it belongs to a terminal, which no script of a session has.
 *  `name`: of its program. */
export type Proc = { pid: number; ppid: number; group: number; uid: number; age: number; isTyped: boolean; name?: string }

/** `[[days-]hours:]minutes:seconds`, as `ps` gives the age of a process. */
export function ageOf(etime: string): number {
    const [clock, days = '0'] = etime.split('-').reverse() as [string, string?]
    return Number(days) * 86_400 + clock.split(':').reduce((sum, part) => sum * 60 + Number(part), 0)
}

async function outputOf(cmd: string[]): Promise<string> {
    try {
        const proc = Bun.spawn(cmd, { stdout: 'pipe', stderr: 'ignore', env: { ...process.env, LC_ALL: 'C' } })
        const text = await new Response(proc.stdout).text()
        await proc.exited
        return text
    } catch {
        return ''
    }
}

/** Undefined when the system does not say. */
async function processes(): Promise<Proc[] | undefined> {
    if (process.platform === 'win32') return []
    const lines = (await outputOf(['ps', '-axo', 'pid=,ppid=,pgid=,uid=,etime=,stat=,tty=,comm='])).split('\n')
    const all = lines.flatMap(line => {
        const [pid, ppid, group, uid, etime, state, tty, ...name] = line.trim().split(/\s+/)
        // one that is over is listed until its parent asks
        return etime === undefined || state?.startsWith('Z') ? [] : [{ pid: Number(pid), ppid: Number(ppid), group: Number(group), uid: Number(uid), age: ageOf(etime), isTyped: tty !== undefined && !/^[?-]/.test(tty), name: name.join(' ') }]
    })
    // it lists this process at the least
    return all.length === 0 ? undefined : all
}

/** The folder `pid` stands in; undefined when it cannot be told. */
async function folderOf(pid: number): Promise<string | undefined> {
    try {
        if (process.platform === 'linux') return readlinkSync(`/proc/${pid}/cwd`)
    } catch {
        return undefined
    }
    const name = (await outputOf(['lsof', '-a', '-d', 'cwd', '-Fn', '-p', String(pid)])).split('\n').find(l => l.startsWith('n'))
    return name?.slice(1)
}

/** Whose script `pid` is by the variables that a session of the daemon gives its own (session.ts): one in `vault`, in
 *  another vault that is there, or neither. A script can change these for its own, and macOS shows none of a program it
 *  ships, such as its shells: one of those is known by its group and its folder alone. */
async function sessionOf(pid: number, vault: string): Promise<'own' | 'other' | undefined> {
    const [daemon, name] = ['BISMUTH_AGENT_CHANNEL=daemon', 'BISMUTH_VAULT=']
    const own = name + vault
    const real = leadsTo(vault)
    // it can be spelled in other ways
    const whose = (at: string) => (at === '' || !existsSync(join(at, '.daemon')) ? undefined : leadsTo(at) === real ? 'own' : 'other')
    try {
        if (process.platform === 'linux') {
            const env = readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0')
            if (!env.includes(daemon)) return undefined
            if (env.includes(own)) return 'own'
            return whose(env.find(v => v.startsWith(name))?.slice(name.length) ?? '')
        }
        // one line, with a space between two, and the folder may hold spaces too
        const line = ` ${(await outputOf(['ps', '-E', '-ww', '-o', 'command=', '-p', String(pid)])).trim()} `
        if (!line.includes(` ${daemon} `)) return undefined
        if (line.includes(` ${own} `)) return 'own'
        const words = (line.split(` ${name}`)[1] ?? '').split(' ')
        return words.map((_, i) => whose(words.slice(0, i + 1).join(' '))).find(w => w !== undefined)
    } catch {
        return undefined
    }
}

/** Test seams. */
export const leftoverSeams = { processes, folderOf, sessionOf, lookMs: LOOK_MS, unsureMs: UNSURE_MS }

/** `isUnsure`: more may come to light, since a script of a session is still under it, or the system did not say what runs. */
export type Leftovers = { pids: Set<number>; isUnsure: boolean }

/** The processes that a session of the daemon in `vault` may have left behind in the last `seconds`: started since, by this
 *  user, and now nobody's child but the system's. One the person opened looks the same but for its terminal, its group, its
 *  variables and the folder it stands in. `known` are those found before, whose own children count too. */
export async function leftoversOf(vault: string, seconds: number, known: ReadonlySet<number> = new Set()): Promise<Leftovers> {
    const listed = await leftoverSeams.processes()
    if (listed === undefined) return { pids: new Set(known), isUnsure: true }
    const all = new Map(listed.map(p => [p.pid, p]))
    const own = process.getuid?.()
    const isRecent = (p: Proc) => p.uid === own && p.age <= seconds + 1
    const lineOf = (p: Proc): Proc[] => {
        const line = [p]
        for (let at = all.get(p.ppid); at && line.length < 100; at = all.get(at.ppid)) line.push(at)
        return line
    }
    const real = leadsTo(vault)
    // what is left in a group with a program from before the run is that program's
    const oldGroups = new Set(listed.filter(p => p.age > seconds + 1).map(p => p.group))
    // the daemon's own is older than any run, and what a session starts can be in it
    oldGroups.delete(all.get(process.pid)?.group ?? 0)
    const pids = new Set<number>()
    let isUnsure = false
    for (const p of all.values()) {
        if (p.pid === process.pid || !isRecent(p)) continue
        const line = lineOf(p)
        if (line.some(a => a.pid === process.pid)) {
            isUnsure ||= (await leftoverSeams.sessionOf(p.pid, vault)) === 'own'
            continue
        }
        const session = await leftoverSeams.sessionOf(p.pid, vault)
        if (session === 'own' || line.some(a => known.has(a.pid))) {
            pids.add(p.pid)
            continue
        }
        // the oldest of the line that is as young as the run. What a program that was there before the run starts, such as
        // an old loop with nobody above it, is that program's: only the system takes in what a session left
        const top = line.filter(isRecent).at(-1)!
        const above = all.get(top.ppid)
        const isAdopted = above === undefined || above.pid === 1 || (above.ppid === 1 && above.name === 'systemd')
        if (!isAdopted || oldGroups.has(top.group) || line.some(a => a.isTyped)) continue
        if (session !== 'other' && top.group !== top.pid && !all.has(top.group)) pids.add(p.pid)
        else {
            const dir = await leftoverSeams.folderOf(p.pid)
            if (dir !== undefined && (dir === real || dir.startsWith(real + sep))) pids.add(p.pid)
        }
    }
    return { pids, isUnsure }
}

type Watch = { vault: string; guard: DefinitionGuard }
const watches = new Set<Watch>()

/** Puts back what scripts that go on after their cron run changed in the definitions of `vault`. Returns whether there was
 *  anything. */
export function putBackLeftovers(vault: string): boolean {
    return [...watches].filter(w => w.vault === vault).map(w => w.guard.check()).includes(true)
}

/** What `read` gives of a definition of `vault`, with nothing such a script changed. Throws where one never stops. */
export function readPutBack<T>(vault: string, read: () => T): T {
    for (let i = 0; i < 5; i++) {
        putBackLeftovers(vault)
        const got = read()
        if (!putBackLeftovers(vault)) return got
    }
    throw new Error('a script that a cron run left behind changes it all the time')
}

/** After `run`, which began at `startedAt`, ended and `guard` put its changes right: has that guard go on for as long as a
 *  script of its session does, by what was there before the run, and ends it once none is left. Once the daemon stops, what
 *  it held is put right by the next one. `beforeChange` is that of `guard.restore`. Never throws. */
export async function guardLeftovers(run: GuardedRun, startedAt: number, guard: DefinitionGuard, beforeChange?: () => Promise<void>): Promise<void> {
    const endedAt = Date.now()
    const look = async (known?: ReadonlySet<number>): Promise<Leftovers> => {
        try {
            return await leftoversOf(run.vault, (Date.now() - startedAt) / 1000, known)
        } catch (e) {
            console.error(`${run.tag} the scripts it started could not be looked for: ${e instanceof Error ? e.message : String(e)}`)
            return { pids: new Set(known), isUnsure: true }
        }
    }
    let left = await look()
    const isOver = () => left.pids.size === 0 && !(left.isUnsure && Date.now() - endedAt < leftoverSeams.unsureMs)
    if (isOver()) return guard.restore(beforeChange)
    const say = () => console.warn(`${run.tag} a script it started goes on (pid ${[...left.pids].join(', ')}), so its definition and those of the processes are guarded until that ends`)
    if (left.pids.size > 0) say()
    const watch = { vault: run.vault, guard }
    watches.add(watch)
    let looks = 0
    const end = () => {
        clearInterval(timer)
        watches.delete(watch)
        return guard.restore()
    }
    let isAsking = false
    const timer = setInterval(() => {
        // the vault was moved or deleted
        if (!existsSync(join(run.vault, '.daemon'))) return void end()
        guard.check()
        if (isAsking || (++looks % SCAN_EVERY !== 0 && left.pids.size > 0)) return
        isAsking = true
        void look(left.pids).then(now => {
            const wasNone = left.pids.size === 0
            left = now
            isAsking = false
            if (isOver()) return end()
            if (wasNone && left.pids.size > 0) say()
        })
    }, leftoverSeams.lookMs)
    timer.unref?.()
}
