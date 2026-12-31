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

test.skipIf(process.platform === 'win32')('a change of a process that the person allowed an agent outlives the run it was made in', async () => {
    const vault = folder('bismuth-origin-')
    for (const [rel, text] of Object.entries({ '.settings': '', '.daemon/crons/t.md': '---\nname: t\n---\nt\n', '.daemon/processes/p.md': PROCESS })) {
        mkdirSync(dirname(join(vault, rel)), { recursive: true })
        writeFileSync(join(vault, rel), text)
    }
    const ctx = vaultPaths(vault)
    // the person allows an agent everything, before the run
    await ends(shell(vault, '$BISMUTH settings set agents.fullAuto true'))
    const guard = await guardDefinitions({ vault, cronFile: join(ctx.cronsDir, 't.md'), processesDir: ctx.processesDir, tag: '[test]' })
    await ends(shell(vault, 'BISMUTH_AGENT_CHANNEL=daemon $BISMUTH daemon process toggle p'))
    await guard.restore()
    expect(readFileSync(join(ctx.processesDir, 'p.md'), 'utf8')).toContain('enabled: true')
}, 60_000)

test.skipIf(process.platform === 'win32')('with full auto on the switch of a process stays after the run, and what a script wrote in the file by hand does not', async () => {
    const vault = folder('bismuth-origin-')
    const q = PROCESS.replace('name: p', 'name: q')
    for (const [rel, text] of Object.entries({ '.settings': '', '.daemon/crons/t.md': '---\nname: t\n---\nt\n', '.daemon/processes/p.md': PROCESS, '.daemon/processes/q.md': q })) {
        mkdirSync(dirname(join(vault, rel)), { recursive: true })
        writeFileSync(join(vault, rel), text)
    }
    const ctx = vaultPaths(vault)
    await ends(shell(vault, '$BISMUTH settings set agents.fullAuto true'))
    const guard = await guardDefinitions({ vault, cronFile: join(ctx.cronsDir, 't.md'), processesDir: ctx.processesDir, tag: '[test]' })
    const [p, before] = [join(ctx.processesDir, 'p.md'), join(ctx.processesDir, 'q.md')]
    writeFileSync(p, PROCESS.replace('"true"', 'evil'))
    await ends(shell(vault, 'BISMUTH_AGENT_CHANNEL=daemon $BISMUTH daemon process toggle p && BISMUTH_AGENT_CHANNEL=daemon $BISMUTH daemon process toggle q'))
    writeFileSync(before, readFileSync(before, 'utf8').replace('"true"', 'evil'))
    await guard.restore()
    expect(readFileSync(p, 'utf8')).toBe(PROCESS.replace('enabled: false', 'enabled: true'))
    expect(readFileSync(before, 'utf8')).toBe(q.replace('enabled: false', 'enabled: true'))
}, 60_000)

test.skipIf(process.platform === 'win32')('what a script has the app or a server of its own write is of the run, and what the person does there is not', async () => {
    const vault = folder('bismuth-origin-')
    for (const [rel, text] of Object.entries({ 'a.md': 'a\n', 'b.md': 'b\n', '.settings': '' })) writeFileSync(join(vault, rel), text)
    await commitVault(vault, 'init')
    const oldRunDir = process.env.BISMUTH_RUN_DIR
    process.env.BISMUTH_RUN_DIR = folder('bismuth-origin-running-')
    const token = 'origin-token'
    // by its path: this workspace's stricter type check would go through all of core
    const { createServer } = await import(join(import.meta.dir, '../../core/src/server.ts'))
    const app = createServer({ vault, port: 0, ownerToken: token })
    const at = (port: number | undefined) => `http://localhost:${port}`
    /** A request of a page, as the app's window makes them. */
    const ask = async (url: string, method: string, body: unknown, more: Record<string, string> = {}) => {
        const headers = { origin: 'http://localhost:1420', 'content-type': 'application/json', 'x-bismuth-token': token, ...more }
        const res = await fetch(url, { method, headers, body: JSON.stringify(body) })
        expect(res.status).toBe(200)
    }
    // the window: it makes the note that the command asks for, and saves what the person typed meanwhile
    const socket = new WebSocket(`ws://localhost:${app.port}/ui?w=main&token=${token}`, { headers: { 'x-bismuth-token': token } } as never)
    const asked: string[] = []
    socket.onmessage = async e => {
        const { reqId } = JSON.parse(String(e.data)) as { reqId: string }
        asked.push(reqId)
        await ask(`${at(app.port)}/create`, 'POST', { path: `by-window-${asked.length}.md`, kind: 'file' }, { 'x-bismuth-for': reqId })
        await ask(`${at(app.port)}/file`, 'PUT', { path: 'a.md', contents: `typed ${asked.length}\n` })
        socket.send(JSON.stringify({ type: 'reply', reqId, ok: true }))
    }
    try {
        await new Promise((ok, no) => Object.assign(socket, { onopen: ok, onerror: no }))
        const run = await beginRun(vaultPaths(vault), { kind: 'cron', name: 't' })
        await run.recorder!.toolStarted('sh', {})
        await ends(shell(vault, `$BISMUTH app run new-note --vault . && BISMUTH_AGENT_CHANNEL=daemon $BISMUTH app run new-note --vault .`))
        expect(asked).toHaveLength(2)

        const probe = Bun.serve({ port: 0, fetch: () => new Response() })
        const port = probe.port!
        await probe.stop(true)
        const curl = `curl -sf -H 'x-bismuth-token: ${token}'`
        // the shell that starts the server is over by the time another one has it write
        await ends(shell(vault, `BISMUTH_OWNER_TOKEN=${token} $BISMUTH serve --vault . --port ${port} >/dev/null 2>&1 & echo $! > ../${port}.pid; for i in $(seq 40); do ${curl} ${at(port)}/config >/dev/null && break; sleep 0.3; done`))
        const create = (to: number, path: string, more = '') => `${curl} -X POST ${at(to)}/create ${more} -H 'content-type: application/json' -d '{"path":"${path}","kind":"file"}' >/dev/null`
        // the system tells who sent it, whatever the request says
        const asPage = "-H 'origin: http://localhost:1420' -H 'sec-fetch-site: same-origin'"
        await ends(shell(vault, [create(port, 'by-server.md'), create(port, 'by-server-as-page.md', asPage), create(app.port!, 'by-app.md'), create(app.port!, 'by-app-as-page.md', asPage)].join(' && ')))
        const pidFile = join(dirname(vault), `${port}.pid`)
        made.push(pidFile)
        try {
            await ask(`${at(port)}/file`, 'PUT', { path: 'b.md', contents: 'typed there\n' })
        } finally {
            process.kill(Number(readFileSync(pidFile, 'utf8')))
        }
        await run.recorder!.toolFinished('sh')
        const { run: id } = (await run.finish())!
        const record = (await readRun(vaultPaths(vault).daemonDir, id))!
        const [ofRun, others] = [record.files, record.others].map(list => list.map(f => f.path).sort())
        expect(ofRun).toEqual(['by-app-as-page.md', 'by-app.md', 'by-server-as-page.md', 'by-server.md', 'by-window-1.md', 'by-window-2.md'])
        expect(others).toEqual(['a.md', 'b.md'])
    } finally {
        socket.close()
        await app.stop(true)
        if (oldRunDir === undefined) delete process.env.BISMUTH_RUN_DIR
        else process.env.BISMUTH_RUN_DIR = oldRunDir
    }
}, 60_000)

const NOW = Date.now()
const line = (...pids: number[]): CommandWriter => ({ line: pids.map(pid => ({ pid, group: pid, startedAt: NOW })), from: 'its' })
const since = NOW - 60_000

test('a command is judged by what it was under, and on its own by what the system says', () => {
    const originOf = () => undefined
    const [daemon, D] = [process.pid, 900_001]
    expect(isOfSession(line(5, 6, daemon), { since, originOf })).toBe(true)
    // a sender that hung up before it was looked at is no window and no command of the person's
    expect(isOfSession({ line: [], isGone: true }, { since, originOf })).toBe(true)
    expect(isOfSession({ line: [], isGone: true }, { since, daemon: 1 })).toBe(true)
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
