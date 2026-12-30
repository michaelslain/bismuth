// A script that a cron's session leaves running cannot change a definition for long, and none the daemon goes by.
import { afterEach, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { guardDefinitions } from '../src/daemon/definitionGuard'
import { noteDefinitions } from '../../core/src/definitionNotes'
import { guardLeftovers, leftoverSeams, leftoversOf, putBackLeftovers, readPutBack, type Proc } from '../src/daemon/leftovers'
import { ageOf } from '../../core/src/commandWriter'
import { listProcesses, loadProcessDefs, processProcessTriggers } from '../src/daemon/process'
import { vaultPaths } from '../src/lib/config'

const seams = { ...leftoverSeams }
const made: string[] = []
afterEach(() => {
    Object.assign(leftoverSeams, seams)
    for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true })
})

const PROCESS = '---\nname: p\ncommand: sleep\nenabled: false\n---\nrun p\n'

function setup() {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'bismuth-leftover-')))
    made.push(root)
    for (const d of ['crons', 'processes']) mkdirSync(join(root, '.daemon', d), { recursive: true })
    writeFileSync(join(root, '.daemon/crons/t.md'), 'cron\n')
    const p = join(root, '.daemon/processes/p.md')
    writeFileSync(p, PROCESS)
    return { root, p, run: { vault: root, cronFile: join(root, '.daemon/crons/t.md'), processesDir: join(root, '.daemon/processes'), tag: '[test]' } }
}

const until = async (is: () => boolean) => {
    for (let i = 0; i < 300 && !is(); i++) await Bun.sleep(10)
    expect(is()).toBe(true)
}

test('the age of a process', () => {
    expect(['00:07', '01:02:03', '2-00:00:01'].map(ageOf)).toEqual([7, 3723, 172_801])
})

test('a process of the session is told from one the person opened', async () => {
    const uid = process.getuid?.() ?? 0
    const proc = (pid: number, ppid: number, group: number, age = 5, of = uid, isTyped = false): Proc => ({ pid, ppid, group, uid: of, age, isTyped })
    const marked = new Set([30, 50])
    const folders = new Map([
        [40, '/vault/notes'],
        [41, '/vault-other'],
        [42, '/vault'],
        [43, '/vault'],
        [45, '/vault'],
    ])
    leftoverSeams.sessionOf = async pid => (marked.has(pid) ? 'own' : pid === 44 || pid === 45 ? 'other' : undefined)
    leftoverSeams.folderOf = async pid => folders.get(pid)
    leftoverSeams.processes = async () => [
        proc(1, 0, 1, 9999, 0),
        proc(process.pid, 1, process.pid, 9000),
        // a script in the background, its shell gone, and what it starts
        proc(10, 1, 9),
        proc(11, 10, 9),
        // an app the person opened, and a command in their terminal
        proc(20, 1, 20),
        proc(21, 5000, 5000, 9000),
        proc(22, 21, 22),
        proc(23, 21, 22),
        // one in a group of its own, by its variables and by its folder
        proc(30, 1, 30),
        proc(40, 1, 40),
        proc(41, 1, 41),
        // a shell the person opened in the vault, and what they started there
        proc(42, 1, 42, 5, uid, true),
        proc(43, 42, 43),
        // a script of another vault's session, and one that stands in this vault
        proc(44, 1, 8),
        proc(45, 1, 8),
        // of a run that still goes on, or whose session is closing
        proc(50, process.pid, 50),
        proc(51, 50, 49),
        // older than the run, and of another user
        proc(60, 1, 59, 500),
        proc(61, 1, 59, 5, uid + 1),
    ]
    const found = await leftoversOf('/vault', 60)
    expect([...found.pids].sort()).toEqual([10, 11, 30, 40, 45])
    expect(found.isUnsure).toBe(true)
    // an old loop with nobody above it starts a program over and over: neither is the run's, whatever its group. The manager
    // of a Linux session takes in what is left as the system does
    leftoverSeams.processes = async () => [
        proc(1, 0, 1, 9999, 0),
        proc(80, 1, 79, 9000),
        proc(81, 80, 79, 0),
        // left by one that ended itself
        proc(82, 1, 79, 0),
        // in the daemon's own group, and in the vault
        proc(process.pid, 1, 78, 9000),
        proc(42, 1, 78),
        { ...proc(90, 1, 90, 9000), name: 'systemd' },
        proc(91, 90, 89),
    ]
    expect(await leftoversOf('/vault', 60)).toEqual({ pids: new Set([42, 91]), isUnsure: false })
    // a child counts by the one that was found
    leftoverSeams.processes = async () => [proc(1, 0, 1, 9999, 0), proc(20, 1, 20), proc(70, 20, 70)]
    const next = await leftoversOf('/vault', 60, new Set([20]))
    expect([...next.pids].sort()).toEqual([20, 70])
    expect(next.isUnsure).toBe(false)
    // not to know is not to know of none
    leftoverSeams.processes = async () => undefined
    expect(await leftoversOf('/vault', 60, new Set([20]))).toEqual({ pids: new Set([20]), isUnsure: true })
})

test.skipIf(process.platform === 'win32')('a real script that goes on in the background is found until it ends', async () => {
    const { root } = setup()
    const file = join(root, 'pid')
    // the shell ends at once, in a group of its own
    Bun.spawnSync(['sh', '-c', `sleep 30 >/dev/null 2>&1 & echo $! > "$0"`, file], { cwd: '/', detached: true } as never)
    const pid = Number(readFileSync(file, 'utf8'))
    try {
        expect([...(await leftoversOf(root, 20)).pids]).toContain(pid)
    } finally {
        process.kill(pid, 'SIGKILL')
    }
    await Bun.sleep(50)
    expect([...(await leftoversOf(root, 20)).pids]).not.toContain(pid)
})

test.skipIf(process.platform === 'win32')('a real script whose variables the system does not show is found by its group, or by its folder', async () => {
    const { root } = setup()
    leftoverSeams.sessionOf = async () => undefined
    const file = join(root, 'pid')
    // its shell ends at once; with `set -m` the script has a group of its own
    const start = (cwd: string, isOwnGroup: boolean) => {
        const script = `${isOwnGroup ? 'set -m; ' : ''}sleep 30 >/dev/null 2>&1 & echo $! > "$0"`
        Bun.spawnSync(['bash', '-c', script, file], { cwd, detached: true, stderr: 'ignore' } as never)
        return Number(readFileSync(file, 'utf8'))
    }
    const [byGroup, byFolder, byNeither] = [start('/', false), start(root, true), start('/', true)]
    try {
        const { pids } = await leftoversOf(root, 20)
        expect([byGroup, byFolder, byNeither].map(pid => pids.has(pid))).toEqual([true, true, false])
    } finally {
        for (const pid of [byGroup, byFolder, byNeither]) process.kill(pid, 'SIGKILL')
    }
})

test.skipIf(process.platform === 'win32')('a real loop from before the run is not taken for its script, nor what it starts', async () => {
    const { root } = setup()
    const file = join(root, 'pid')
    Bun.spawnSync(['sh', '-c', `(while :; do sleep 0.3; done) >/dev/null 2>&1 & echo $! > "$0"`, file], { cwd: '/', detached: true } as never)
    const pid = Number(readFileSync(file, 'utf8'))
    try {
        await Bun.sleep(3_500)
        const children = (await leftoverSeams.processes())!.filter(p => p.ppid === pid).map(p => p.pid)
        const { pids } = await leftoversOf(root, 1)
        expect([pid, ...children].filter(p => pids.has(p))).toEqual([])
    } finally {
        process.kill(pid, 'SIGKILL')
    }
})

test.skipIf(process.platform === 'win32')('the variables of a session count for its own vault alone', async () => {
    const [{ root }, { root: another }] = [setup(), setup()]
    const start = (vault: string) =>
        // no program that macOS ships, whose variables it does not show
        Bun.spawn([process.execPath, '-e', 'setTimeout(() => {}, 30_000)'], { cwd: '/', env: { ...process.env, BISMUTH_AGENT_CHANNEL: 'daemon', BISMUTH_VAULT: vault }, stdout: 'ignore', stderr: 'ignore' })
    const all = [root, another, '/nowhere', '', `${root}/`].map(start)
    try {
        await Bun.sleep(100)
        expect(await Promise.all(all.map(p => leftoverSeams.sessionOf(p.pid, root)))).toEqual(['own', 'other', undefined, undefined, 'own'])
    } finally {
        for (const p of all) p.kill('SIGKILL')
    }
})

test('while a script goes on, its changes are put back and the person’s stay; then nothing is guarded', async () => {
    const { root, p, run } = setup()
    let left = [77]
    leftoverSeams.lookMs = 10
    leftoverSeams.sessionOf = async () => 'own'
    leftoverSeams.processes = async () => left.map(pid => ({ pid, ppid: 1, group: pid, uid: process.getuid?.() ?? 0, age: 1, isTyped: false }))
    const guard = await guardDefinitions(run)
    writeFileSync(p, 'evil\n')
    await guard.putRight()
    // the script writes again before anybody looked for it, which is no text of the person's
    writeFileSync(p, 'evil\n')
    await guardLeftovers(run, Date.now(), guard)
    putBackLeftovers(root)
    expect(readFileSync(p, 'utf8')).toBe(PROCESS)
    writeFileSync(p, 'evil\n')
    writeFileSync(join(root, '.daemon/processes/evil.md'), PROCESS)
    // the daemon goes by nothing of it
    expect((await loadProcessDefs(vaultPaths(root))).map(d => d.file)).toEqual(['p'])
    expect(readFileSync(p, 'utf8')).toBe(PROCESS)

    writeFileSync(p, 'evil\n')
    await until(() => readFileSync(p, 'utf8') === PROCESS)
    writeFileSync(join(root, '.daemon/processes/mine.md'), PROCESS)
    noteDefinitions(root, ['.daemon/processes/mine.md'])
    await Bun.sleep(40)
    expect(existsSync(join(root, '.daemon/processes/mine.md'))).toBe(true)
    expect(() =>
        readPutBack(root, () => {
            writeFileSync(p, 'evil\n')
            return 'evil'
        }),
    ).toThrow('all the time')

    left = []
    await Bun.sleep(200)
    writeFileSync(p, 'the person\n')
    await Bun.sleep(60)
    expect(readFileSync(p, 'utf8')).toBe('the person\n')
    expect(readdirSync(join(root, '.daemon/processes')).filter(f => f.endsWith('.md')).sort()).toEqual(['mine.md', 'p.md'])
})

test('what a script wrote right before the next run began is not left in place when that run writes the same', async () => {
    const { root, p, run } = setup()
    let left = [77]
    leftoverSeams.lookMs = 10_000
    leftoverSeams.sessionOf = async () => 'own'
    leftoverSeams.processes = async () => left.map(pid => ({ pid, ppid: 1, group: pid, uid: process.getuid?.() ?? 0, age: 1, isTyped: false }))
    const evil = join(root, '.daemon/processes/evil.md')
    const writes = () => [p, evil].forEach(f => writeFileSync(f, 'evil\n'))
    await guardLeftovers(run, Date.now(), await guardDefinitions(run))
    writes()
    const next = await guardDefinitions(run)
    left = []
    writes()
    await next.putRight()
    expect(readFileSync(p, 'utf8')).toBe(PROCESS)
    expect(existsSync(evil)).toBe(false)
    await next.restore()
})

test('a script under a session that is still closing is found once it is on its own, and nothing waits for one that never is', async () => {
    const { p, run } = setup()
    const proc = (ppid: number): Proc => ({ pid: 77, ppid, group: 77, uid: process.getuid?.() ?? 0, age: 1, isTyped: false })
    const self: Proc = { ...proc(1), pid: process.pid, group: process.pid, age: 9000 }
    let all = [self, proc(process.pid)]
    leftoverSeams.lookMs = 10
    leftoverSeams.unsureMs = 60
    leftoverSeams.sessionOf = async pid => (pid === 77 ? 'own' : undefined)
    leftoverSeams.processes = async () => all
    await guardLeftovers(run, Date.now(), await guardDefinitions(run))
    await Bun.sleep(20)
    all = [self, proc(1)]
    await Bun.sleep(150)
    writeFileSync(p, 'evil\n')
    await until(() => readFileSync(p, 'utf8') === PROCESS)
    all = [self, proc(process.pid)]
    await Bun.sleep(150)
    writeFileSync(p, 'the person\n')
    await Bun.sleep(60)
    expect(readFileSync(p, 'utf8')).toBe('the person\n')
})

test('no process starts by what a run that goes on has changed, and one the person saved does', async () => {
    const { root, p, run } = setup()
    const other = setup()
    const ctx = vaultPaths(root)
    const guard = await guardDefinitions(run)
    const defs = async () => (await loadProcessDefs(ctx)).map(d => [d.file, d.command, d.enabled])
    const evil = PROCESS.replace('sleep', 'evil').replace('false', 'true')
    writeFileSync(p, evil)
    writeFileSync(join(root, '.daemon/processes/new.md'), evil)
    writeFileSync(other.p, evil)
    // the session drops a trigger, before the run ends
    mkdirSync(ctx.processTriggerDir, { recursive: true })
    for (const name of ['p', 'new']) writeFileSync(join(ctx.processTriggerDir, name), '')
    await processProcessTriggers(ctx)
    expect((await listProcesses(ctx)).processes).toEqual([])
    expect(await defs()).toEqual([['p', 'sleep', false]])
    // another vault is no matter of this run
    expect((await loadProcessDefs(vaultPaths(other.root))).map(d => d.command)).toEqual(['evil'])
    writeFileSync(p, PROCESS.replace('sleep', 'theirs'))
    noteDefinitions(root, ['.daemon/processes/p.md'])
    expect(await defs()).toEqual([['p', 'theirs', false]])
    await guard.restore()
    // the run is over: an edit in another editor counts
    writeFileSync(p, evil)
    expect(await defs()).toEqual([['p', 'evil', true]])
})
