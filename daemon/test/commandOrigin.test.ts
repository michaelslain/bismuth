// A `bismuth` command that a script of a run starts without the mark of an agent is the run's, and the person's own is theirs.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { CommandWriter } from '../../core/src/commandWriter'
import { commitVault } from '../../core/src/backup'
import { readRun } from '../../core/src/daemonRuns/store'
import { backgroundNow, goByNoted, isOfSession, noteBackground } from '../src/daemon/commandOrigin'
import { guardDefinitions } from '../src/daemon/definitionGuard'
import { beginRun } from '../src/daemon/runHooks'
import { notedProcesses } from '../src/daemon/sessionWatch'
import { vaultPaths } from '../src/lib/config'

const made: string[] = []
const oldDaemonDir = process.env.BISMUTH_DAEMON_DIR
const folder = (name: string) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), name)))
    made.push(dir)
    return dir
}
beforeEach(() => void (process.env.BISMUTH_DAEMON_DIR = folder('bismuth-origin-machine-')))
afterEach(() => {
    if (oldDaemonDir === undefined) delete process.env.BISMUTH_DAEMON_DIR
    else process.env.BISMUTH_DAEMON_DIR = oldDaemonDir
    for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true })
})

const PROCESS = '---\nname: p\ncommand: "true"\nenabled: false\n---\n'
const CLI = join(import.meta.dir, '../../cli/src/index.ts')

/** `script`, by a shell that this process, which stands for the daemon, starts, with nothing that says an agent is at work. */
function shell(vault: string, script: string) {
    const env: Record<string, string | undefined> = { ...process.env, BISMUTH: `${process.execPath} ${CLI}` }
    for (const key of ['BISMUTH_AGENT_CHANNEL', 'BISMUTH_MCP_CHANNEL', 'BISMUTH_VAULT']) delete env[key]
    return Bun.spawn(['sh', '-c', `${script}; exit $?`], { cwd: vault, env, stdout: 'ignore', stderr: 'pipe' })
}
const ends = async (p: ReturnType<typeof shell>) => expect([await p.exited, await new Response(p.stderr).text()]).toEqual([0, ''])

test.skipIf(process.platform === 'win32')('what a script does with an unmarked command is undone with the run, and what a background process or the person does is not', async () => {
    const vault = folder('bismuth-origin-')
    const files = { 'a.md': 'a\n', 'b.md': 'b\n', 'c.md': 'c\n', '.settings': '', '.daemon/crons/t.md': '---\nname: t\n---\nt\n', '.daemon/processes/p.md': PROCESS, '.daemon/processes/q.md': PROCESS.replace('p', 'q') }
    for (const [rel, text] of Object.entries(files)) {
        mkdirSync(dirname(join(vault, rel)), { recursive: true })
        writeFileSync(join(vault, rel), text)
    }
    await commitVault(vault, 'init')
    const ctx = vaultPaths(vault)
    const guard = await guardDefinitions({ vault, cronFile: join(ctx.cronsDir, 't.md'), processesDir: ctx.processesDir, tag: '[test]' })
    const run = await beginRun(ctx, { kind: 'cron', name: 't' })
    await run.recorder!.toolStarted('sh', {})

    const process_ = shell(vault, 'sleep 0.5; $BISMUTH write b.md --content by-a-process')
    const isOver = noteBackground(process_.pid)
    const own = Bun.spawn([process.execPath, CLI, 'write', 'c.md', '--content', 'mine', '--vault', vault], { env: { ...process.env, BISMUTH_AGENT_CHANNEL: undefined, BISMUTH_MCP_CHANNEL: undefined }, stdout: 'ignore' })
    await Promise.all([ends(process_), own.exited])
    isOver()
    await ends(shell(vault, '$BISMUTH write a.md --content evil && PATH=/nowhere $BISMUTH write d.md --content evil && $BISMUTH daemon process toggle p'))
    expect(readFileSync(join(ctx.processesDir, 'p.md'), 'utf8')).toContain('enabled: true')

    await guard.restore()
    await run.recorder!.toolFinished('sh')
    const { run: id } = (await run.finish())!
    const record = (await readRun(ctx.daemonDir, id))!
    const [ofRun, others] = [record.files, record.others].map(list => list.map(f => f.path))
    expect(ofRun).toEqual(expect.arrayContaining(['a.md', 'd.md']))
    expect(ofRun).not.toContain('b.md')
    expect(others).toEqual(expect.arrayContaining(['b.md', 'c.md']))
    expect(others).not.toContain('a.md')
    expect(readFileSync(join(ctx.processesDir, 'p.md'), 'utf8')).toBe(PROCESS)
}, 60_000)

const NOW = Date.now()
const line = (...pids: number[]): CommandWriter => ({ line: pids.map(pid => ({ pid, group: pid, startedAt: NOW })), from: 'its' })
const since = NOW - 60_000

test('a command is judged by what it was under, and on its own by what the system says', () => {
    const originOf = () => undefined
    const [daemon, D] = [process.pid, 900_001]
    expect(isOfSession(line(5, 6, daemon), { since, originOf })).toBe(true)
    // the daemon's own command
    expect(isOfSession(line(5, daemon), { since, originOf })).toBe(false)
    // a daemon before this one ran it
    expect(isOfSession(line(5, 6, D), { since, originOf })).toBe(false)
    const old = { since: NOW, originOf, daemon: D }
    expect(isOfSession(line(5, 6, D), { ...old, background: [] })).toBe(true)
    expect(isOfSession(line(5, 6, D), { ...old, background: [{ pid: 6 }] })).toBe(false)
    // a daemon of an earlier version said nothing of its background processes
    expect(isOfSession(line(5, 6, D), old)).toBe(false)
    // its pid is another process's by now
    expect(isOfSession(line(5, 6, D), { ...old, since: NOW - 60_000, background: [] })).toBe(false)
    const isOver = noteBackground(6)
    // whatever the clock said as it started
    expect(isOfSession({ ...line(5, 6, daemon), line: line(5, 6, daemon).line.map(p => ({ ...p, startedAt: NOW - 9_000_000 })) }, { since, originOf })).toBe(false)
    expect(backgroundNow().at(-1)).toEqual({ pid: 6 })
    // what it left running
    const left: CommandWriter = { line: [{ pid: 5, group: 6, startedAt: NOW }], from: 'its' }
    expect(isOfSession(left, { since, originOf: () => 'daemon' })).toBe(false)
    isOver()
    expect(isOfSession(left, { since, originOf: () => 'daemon' })).toBe(false)
    // another process has its pid now
    expect(isOfSession({ ...left, line: line(5, 6, daemon).line.map(p => ({ ...p, startedAt: NOW + 60_000 })) }, { since, originOf })).toBe(true)

    const byDaemon = () => 'daemon' as const
    expect(isOfSession(line(5, 7), { since, originOf })).toBe(false)
    expect(isOfSession(line(5, 7), { since, originOf: byDaemon })).toBe(true)
    // it was there before the run
    expect(isOfSession(line(5, 7), { since: NOW + 60_000, originOf: byDaemon })).toBe(false)

    // the system took it in, and a program from before the run did not start it
    const above = (isSystem: boolean): CommandWriter => ({ line: [...line(5, 7).line, { pid: 900, group: 900, startedAt: NOW - 9_000_000, ...(isSystem && { isSystem }) }] })
    expect(isOfSession(above(true), { since, originOf: byDaemon })).toBe(true)
    expect(isOfSession(above(false), { since, originOf: byDaemon })).toBe(false)

    const noted = notedProcesses(() => NOW + 1000)
    noted.note({ pid: 7, ppid: 1, group: 7, uid: 0, age: 1, isTyped: false }, 'session')
    noted.note({ pid: 8, ppid: 1, group: 8, uid: 0, age: 1, isTyped: false }, 'other')
    const isDone = goByNoted(noted)
    expect(isOfSession(line(5, 7), { since, originOf })).toBe(true)
    expect(isOfSession(line(5, 8), { since, originOf: byDaemon })).toBe(false)
    // its run is put right and recorded after that
    isDone()
    expect(isOfSession(line(5, 7), { since, originOf })).toBe(true)
    // another process has the pid now
    expect(isOfSession({ line: line(5, 7).line.map(p => ({ ...p, startedAt: NOW + 60_000 })) }, { since, originOf })).toBe(false)
})
