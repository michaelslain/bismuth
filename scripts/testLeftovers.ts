// scripts/testLeftovers.ts
//
// The processes a test run leaves behind. Each run has a temp folder of its own (fastTests.ts), which its tests and
// all they start find in BISMUTH_RUN_TMPDIR. What still runs with that when the run is over is a server or a watcher a
// test forgot, or one whose test was stopped midway: it would run on until the machine restarts.
//
// `guardRun` covers a run that is killed and so ends nothing itself: a small shell waits at the end of a pipe that only
// the run holds, and does this for it once the pipe closes.
//
//   bun scripts/testLeftovers.ts <the run's temp folder>
import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync, readlinkSync, realpathSync, rmSync } from 'node:fs'
import { sep } from 'node:path'

/** A process may start another between the look at it and its end, so it looks until it finds none. */
const ROUNDS = 5
const LIST_TIMEOUT_MS = 10_000

type Found = { pid: number; command: string }

const isIn = (path: string, folders: string[]) => folders.some(f => path === f || path.startsWith(f + sep))

function read(work: () => string): string {
    try {
        return work()
    } catch {
        return '' // gone, or another user's
    }
}

function onLinux(folders: string[]): Found[] {
    const marks = folders.map(f => `BISMUTH_RUN_TMPDIR=${f}`)
    return readdirSync('/proc').flatMap(name => {
        if (!/^\d+$/.test(name)) return []
        const of = (file: string) => read(() => readFileSync(`/proc/${name}/${file}`, 'utf8')).split('\0')
        const args = of('cmdline').filter(Boolean)
        const isLeft =
            of('environ').some(v => marks.includes(v)) ||
            isIn(read(() => readlinkSync(`/proc/${name}/cwd`)), folders) ||
            args.slice(0, 2).some(a => isIn(a, folders))
        // an ended one that its parent has not looked at yet has no command
        return isLeft && args.length > 0 ? [{ pid: Number(name), command: args.join(' ') }] : []
    })
}

const list = (cmd: string, args: string[]) =>
    spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 * 1024 ** 2, timeout: LIST_TIMEOUT_MS, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'ignore'] }).stdout ?? ''

const rowsOf = (text: string): Found[] =>
    text.split('\n').flatMap(l => {
        const m = /^\s*(\d+)\s+(.*)$/.exec(l)
        return m ? [{ pid: Number(m[1]), command: m[2]! }] : []
    })

function onMac(folders: string[]): Found[] {
    // `-E` puts the environment after the command, which the system does for the user's own processes
    const rows = rowsOf(list('ps', ['-Eww', '-xo', 'pid=,command=']))
    const isMarked = ({ command }: Found) =>
        folders.some(f => `${command} `.includes(` BISMUTH_RUN_TMPDIR=${f} `)) || command.split(' ', 2).some(a => isIn(a, folders))
    // the programs of the system do not show theirs, but most stand in the folder
    let pid = 0
    const standing = new Set<number>()
    for (const line of list('lsof', ['-w', '-a', '-u', String(process.getuid!()), '-d', 'cwd', '-Fpn']).split('\n')) {
        if (line.startsWith('p')) pid = Number(line.slice(1))
        else if (line.startsWith('n') && isIn(line.slice(1), folders)) standing.add(pid)
    }
    const pids = new Set(rows.filter(r => isMarked(r) || standing.has(r.pid)).map(r => r.pid))
    // named without their environment, which may hold keys and is printed
    return rowsOf(list('ps', ['-ww', '-xo', 'pid=,command='])).filter(r => pids.has(r.pid))
}

/** The processes that belong to the run whose temp folder is `runTmp`, this one excepted. None on Windows, which has no
 *  way to ask. */
export function leftIn(runTmp: string): Found[] {
    const folders = Array.from(new Set([runTmp, read(() => realpathSync(runTmp)) || runTmp]))
    const found = process.platform === 'linux' ? onLinux(folders) : process.platform === 'darwin' ? onMac(folders) : []
    return found.filter(p => p.pid !== process.pid)
}

/** Kills them, without waiting for anything else in this process, and returns them. */
export function stopLeftIn(runTmp: string): Found[] {
    const stopped = new Map<number, Found>()
    for (let round = 0; round < ROUNDS; round++) {
        const found = leftIn(runTmp)
        if (found.length === 0) break
        for (const p of found) {
            stopped.set(p.pid, p)
            try {
                process.kill(p.pid, 'SIGKILL')
            } catch {
                /* gone by itself */
            }
        }
    }
    return [...stopped.values()]
}

/** Stops what the run left and removes its folder. */
export function clearRun(runTmp: string): Found[] {
    const stopped = stopLeftIn(runTmp)
    try {
        rmSync(runTmp, { recursive: true, force: true })
    } catch {
        /* a child still writing; a leftover folder must not fail a green run */
    }
    return stopped
}

/** Has the run at `runTmp` cleared when this process ends without having done so. Call the returned function once it
 *  has. */
export function guardRun(runTmp: string): () => void {
    if (process.platform === 'win32') return () => {}
    // out of reach of what ends this process: a signal to its group, or a gate that kills its children
    // The waiting is done by a child of the shell: `bun test --parallel` kills the processes that a test file started
    // when the file ends, and then the child goes on to clear.
    const guard = Bun.spawn(['/bin/sh', '-c', 'exec 3<&0; (read -r _ <&3 || exec "$@") & exec 3<&-; wait', 'sh', process.execPath, import.meta.path, runTmp], {
        stdin: 'pipe',
        stdout: 'ignore',
        stderr: 'ignore',
        detached: true,
    })
    guard.unref()
    return () => {
        guard.stdin.write('done\n')
        void guard.stdin.end()
    }
}

if (import.meta.main) {
    const [runTmp] = process.argv.slice(2)
    if (!runTmp) throw new Error('pass the temp folder of a test run')
    clearRun(runTmp)
}
