// What a script left behind cannot hide: that it ran under the session, and where the system says it comes from.
import { afterEach, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { leftoverSeams, leftoversOf, type Proc } from '../src/daemon/leftovers'
import { responsiblePid } from '../../core/src/commandWriter'
import { linuxOrigin, macOrigin } from '../src/daemon/processOrigin'
import { notedProcesses, noteNow, watchSession } from '../src/daemon/sessionWatch'

const seams = { ...leftoverSeams }
const made: string[] = []
afterEach(() => {
    Object.assign(leftoverSeams, seams)
    for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true })
})

const uid = process.getuid?.() ?? 0
const proc = (pid: number, ppid: number, group = pid, age = 5, isTyped = false): Proc => ({ pid, ppid, group, uid, age, isTyped })
const SELF = proc(process.pid, 1, process.pid, 9000)
const INIT: Proc = { ...proc(1, 0, 1, 9999), uid: 0 }
const list = (...all: Proc[]) => void (leftoverSeams.processes = async () => [INIT, SELF, ...all])

function setup() {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'bismuth-watch-')))
    made.push(root)
    mkdirSync(join(root, '.daemon'))
    return root
}

const until = async (is: () => boolean | Promise<boolean>) => {
    for (let i = 0; i < 300 && !(await is()); i++) await Bun.sleep(10)
    expect(await is()).toBe(true)
}

test('a script seen under the session is known once it is on its own, and a program seen elsewhere is left alone', async () => {
    leftoverSeams.sessionOf = async pid => (pid === 100 ? 'own' : pid === 300 ? 'other' : undefined)
    leftoverSeams.folderOf = async () => '/vault'
    leftoverSeams.originOf = () => undefined
    const noted = notedProcesses()
    // a session, a background process of the vault, a session of another one, and the person's terminal
    list(proc(100, process.pid), proc(101, 100), proc(200, process.pid, 200, 900), proc(201, 200), proc(300, process.pid), proc(301, 300), proc(400, 1, 400, 900), proc(401, 400), proc(500, 1, 500, 5, true))
    await noteNow('/vault', 60, noted)
    // all of them on their own, in the vault, without a terminal
    const left = [101, 201, 301, 401, 500].map(pid => proc(pid, 1))
    // what each has started since, and what the background process left in its group
    list(...left, proc(111, 101), proc(211, 201), proc(411, 401), proc(212, 1, 200))
    expect([...(await leftoversOf('/vault', 60, new Set(), noted)).pids].sort()).toEqual([101, 111])
    // another process has the number by now
    list(proc(101, 1, 101, 0), proc(401, 1, 401, 0))
    leftoverSeams.folderOf = async () => '/'
    const later = notedProcesses(() => Date.now() + 30_000)
    later.note(proc(101, 1), 'session')
    expect(later.kindOf(proc(101, 1, 101, 5))).toBe('session')
    expect(later.kindOf(proc(101, 1, 101, 40))).toBeUndefined()
})

test('a process that is only starting is not judged by the variables of the daemon', async () => {
    let session: 'own' | undefined
    leftoverSeams.sessionOf = async () => session
    const noted = notedProcesses()
    list(proc(100, process.pid, 100, 0), proc(101, 100, 101, 0))
    await noteNow('/vault', 60, noted)
    expect(noted.kindOf(proc(100, process.pid, 100, 0))).toBeUndefined()
    session = 'own'
    await noteNow('/vault', 60, noted)
    expect(noted.kindOf(proc(101, 1, 101, 0))).toBe('session')
    // a shell of the system, whose variables a Mac does not show, with the session behind it
    leftoverSeams.sessionOf = async pid => (pid === 701 ? 'own' : undefined)
    list(proc(700, process.pid), proc(701, 700), proc(702, 701))
    await noteNow('/vault', 60, noted)
    expect([700, 701, 702].map(pid => noted.kindOf(proc(pid, 1)))).toEqual(['session', 'session', 'session'])
})

test('where the system tells, a script is known however it hides, and a program of the person’s is not taken for one', async () => {
    leftoverSeams.sessionOf = async pid => (pid === 14 ? 'other' : undefined)
    leftoverSeams.folderOf = async () => '/vault'
    leftoverSeams.originOf = pid => (pid === 10 || pid === 12 || pid === 14 ? 'daemon' : pid === 13 ? undefined : 'other')
    // hidden in every way, with a terminal of its own, unknown and with no group left, and two of the person's
    list(proc(10, 1), proc(12, 1, 12, 5, true), proc(13, 1, 9), proc(20, 1, 9), proc(21, 1))
    expect([...(await leftoversOf('/vault', 60)).pids].sort()).toEqual([10, 12, 13])
    leftoverSeams.folderOf = async () => '/'
    list(proc(14, 1, 9))
    // its variables name another vault, which a script can do
    expect([...(await leftoversOf('/vault', 60)).pids]).toEqual([14])
    // nor does a terminal of its own hide one from the watch, and what it starts later is known too
    const noted = notedProcesses()
    list(proc(12, 1, 12, 5, true), proc(21, 1, 21, 5, true))
    await noteNow('/vault', 60, noted)
    expect([12, 21].map(pid => noted.kindOf(proc(pid, 1)))).toEqual([undefined, 'other'])
    expect([...(await leftoversOf('/vault', 60, new Set(), noted)).pids]).toEqual([12])
    expect(noted.isSessionPid(12)).toBe(true)
})

test('what macOS and Linux say', () => {
    const of = (table: Record<number, number>) => (pid: number) => table[pid]
    const mac = (table: Record<number, number>) => macOrigin(5, 1, of(table), { isSession: pid => pid === 3, isFromBefore: pid => pid === 9 })
    // by the daemon, by a session that answers for itself, by an app, by nobody else, by one that is as new as the run, untold, and a daemon in a terminal
    expect([mac({ 1: 1, 5: 1 }), mac({ 1: 1, 5: 3 }), mac({ 1: 1, 5: 9 }), mac({ 1: 1, 5: 5 }), mac({ 1: 1, 5: 7 }), mac({ 1: 1 }), mac({ 1: 9, 5: 9 })]).toEqual(['daemon', 'daemon', 'other', undefined, undefined, undefined, undefined])
    const slice = '/user.slice/user-1000.slice/user@1000.service/app.slice'
    const service = `0::${slice}/bismuth-daemon.service\n`
    expect(linuxOrigin(service, service)).toBe('daemon')
    expect(linuxOrigin(`0::${slice}/bismuth-daemon.service/x\n`, service)).toBe('daemon')
    expect(linuxOrigin(`0::${slice}/app-code.scope\n`, service)).toBe('other')
    expect(linuxOrigin(`4:memory:/a\n1:name=systemd:${slice}/app-code.scope\n0::/\n`, `4:memory:/b\n1:name=systemd:${slice}/bismuth-daemon.service\n0::/\n`)).toBe('other')
    // what a script can have the system start
    for (const at of ['run-u1.service', 'run-r1.scope', 'x.service']) expect(linuxOrigin(`0::${slice}/${at}\n`, service)).toBeUndefined()
    // not run as the service, or not told
    for (const [its, own] of [[service, `0::${slice}/term.scope\n`], [undefined, service], [service, undefined], ['0::/\n', '0::/\n']] as const) expect(linuxOrigin(its, own)).toBeUndefined()
})

/** A session of the daemon in `root` that starts `sleep`, which hides in every way, and goes on until it is told. */
function sessionIn(root: string) {
    const [pidFile, end] = [join(root, 'pid'), join(root, 'end')]
    const code = `
        const p = Bun.spawn(['/bin/sleep', '30'], { cwd: '/', env: {}, detached: true, stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })
        require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(p.pid))
        setInterval(() => require('node:fs').existsSync(${JSON.stringify(end)}) && process.exit(0), 10)
        setTimeout(() => process.exit(0), 20_000)`
    const session = Bun.spawn([process.execPath, '-e', code], { cwd: root, env: { ...process.env, BISMUTH_AGENT_CHANNEL: 'daemon', BISMUTH_VAULT: root }, stdout: 'ignore', stderr: 'ignore' })
    return { session, end, pid: async () => (await until(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8') !== ''), Number(readFileSync(pidFile, 'utf8'))) }
}

test.skipIf(process.platform === 'win32')('a real script that hides in every way is found by what was noted while the session went on', async () => {
    const root = setup()
    const watch = watchSession(root, 20)
    const s = sessionIn(root)
    let pid = 0
    try {
        pid = await s.pid()
        await until(() => watch.noted.isSessionPid(pid))
        watch.stop()
        await Bun.write(s.end, 'x')
        await s.session.exited
        expect((await leftoversOf(root, 20, new Set(), watch.noted)).pids.has(pid)).toBe(true)
        leftoverSeams.originOf = () => undefined
        expect((await leftoversOf(root, 20)).pids.has(pid)).toBe(false)
    } finally {
        watch.stop()
        s.session.kill('SIGKILL')
        if (pid) process.kill(pid, 'SIGKILL')
    }
})

test.skipIf(process.platform !== 'darwin')('macOS names the same responsible process for a real script that hides in every way', async () => {
    const s = sessionIn(setup())
    let pid = 0
    try {
        pid = await s.pid()
        await Bun.write(s.end, 'x')
        await s.session.exited
        const own = responsiblePid(process.pid)
        expect(own).toBeNumber()
        expect(responsiblePid(pid)).toBe(own)
    } finally {
        s.session.kill('SIGKILL')
        if (pid) process.kill(pid, 'SIGKILL')
    }
})

test.skipIf(process.platform !== 'linux' || !Bun.which('python3'))('a script goes on where only its first thread is over', async () => {
    const code = 'import threading,time,ctypes\nthreading.Thread(target=lambda: time.sleep(20)).start()\nctypes.CDLL(None).pthread_exit(None)'
    const p = Bun.spawn(['python3', '-c', code], { stdout: 'ignore', stderr: 'ignore' })
    try {
        const state = () => readFileSync(`/proc/${p.pid}/stat`, 'utf8').split(') ')[1]![0]
        await until(() => state() === 'Z')
        expect((await leftoverSeams.processes())!.some(l => l.pid === p.pid)).toBe(true)
    } finally {
        p.kill('SIGKILL')
    }
})
