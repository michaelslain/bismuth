// Two crons that go on at once, with the real cron, guard and recorder over a scratch git vault. The sessions are fakes that
// work inside one hooked shell call, and the person works with the real `bismuth` command meanwhile.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { cronSeams, fireFileChangeCron, loadCronJobs, loadRunning, type FileChangeCronJob } from '../src/daemon/cron'
import { leftoverSeams, putBackProcesses } from '../src/daemon/leftovers'
import { recorderHooks } from '../src/daemon/runHooks'
import type { SendOptions } from '../src/daemon/session'
import { vaultPaths, type VaultContext } from '../src/lib/config'
import { commitVault } from '../../core/src/backup'

type View = { files: { path: string }[]; others: { path: string }[] }

const made: string[] = []
const real = { ...cronSeams }
const realLeftovers = { ...leftoverSeams }
const oldDaemonDir = process.env.BISMUTH_DAEMON_DIR
const folder = (name: string) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), name)))
    made.push(dir)
    return dir
}
beforeEach(() => {
    process.env.BISMUTH_DAEMON_DIR = folder('bismuth-together-machine-')
    cronSeams.owner = async () => true
    // Only this process is running, as far as the guard is told. The sessions here are fakes that leave no script, while a busy
    // machine has orphans of others, which the guard would take for one: it would then go on guarding after the run is over.
    leftoverSeams.processes = async () => [{ pid: process.pid, ppid: 1, group: process.pid, uid: process.getuid?.() ?? 0, age: 0, isTyped: false }]
})
afterEach(() => {
    Object.assign(cronSeams, real)
    Object.assign(leftoverSeams, realLeftovers)
    if (oldDaemonDir === undefined) delete process.env.BISMUTH_DAEMON_DIR
    else process.env.BISMUTH_DAEMON_DIR = oldDaemonDir
    for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true })
})

const PROCESS = '---\nname: p\ncommand: "true"\nenabled: false\n---\n'
const cron = (name: string) => `---\nname: ${name}\non: file-change\nwatch: x.md\n---\n\n${name}\n`

/** The person's command. */
async function bismuth(vault: string, ...args: string[]): Promise<string> {
    const env: Record<string, string | undefined> = { ...process.env }
    for (const key of ['BISMUTH_AGENT_CHANNEL', 'BISMUTH_MCP_CHANNEL', 'BISMUTH_VAULT']) delete env[key]
    const p = Bun.spawn([process.execPath, join(import.meta.dir, '../../cli/src/index.ts'), ...args, '--vault', vault], { cwd: vault, env, stdout: 'pipe', stderr: 'pipe' })
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited])
    if (code !== 0) throw new Error(`${args.join(' ')}: ${err}`)
    return out
}

/** The run ids by the name of the cron. */
const runsOf = (ctx: VaultContext) =>
    Object.fromEntries(
        readdirSync(join(ctx.logsDir, 'runs')).map(f => {
            const { id, name } = JSON.parse(readFileSync(join(ctx.logsDir, 'runs', f), 'utf8')) as { id: string; name: string }
            return [name, id]
        }),
    )
const paths = (list: { path: string }[]) => list.map(f => f.path).sort()

test('crons that go on at once keep none of what a script did to the definitions, and undo keeps all that the person did', async () => {
    const vault = folder('bismuth-together-')
    const files = { 'x.md': 'x\n', 'n.md': 'n\n', 'moves.md': 'm\n', '.daemon/crons/first.md': cron('first'), '.daemon/crons/second.md': cron('second'), '.daemon/processes/p.md': PROCESS }
    for (const [rel, text] of Object.entries(files)) {
        mkdirSync(dirname(join(vault, rel)), { recursive: true })
        writeFileSync(join(vault, rel), text)
    }
    await commitVault(vault, 'init')
    const read = (rel: string) => readFileSync(join(vault, rel), 'utf8')
    const ctx = vaultPaths(vault)
    const jobs = Object.fromEntries((await loadCronJobs(ctx)).map(j => [j.name, j as FileChangeCronJob]))

    const [isAtWork, letGo] = [new Map<string, () => void>(), new Map<string, () => void>()]
    const atWork = Object.fromEntries(['first', 'second'].map(n => [n, new Promise<void>(r => isAtWork.set(n, r))]))
    const go = Object.fromEntries(['first', 'second'].map(n => [n, new Promise<void>(r => letGo.set(n, r))]))
    cronSeams.send = (async (prompt: string, _c: VaultContext, opts?: SendOptions) => {
        const name = prompt.includes('"first"') || /\bfirst\b/.test(prompt) ? 'first' : 'second'
        const hooks = recorderHooks(opts!.recorder!) as Record<string, { hooks: ((i: object) => Promise<unknown>)[] }[]>
        const call = { tool_name: 'Bash', tool_input: { command: 'sh' }, tool_use_id: name }
        await hooks.PreToolUse![0]!.hooks[0]!({ hook_event_name: 'PreToolUse', ...call })
        writeFileSync(join(vault, `${name}-made.md`), name)
        if (name === 'first') writeFileSync(join(vault, '.daemon/processes/p.md'), 'evil\n')
        isAtWork.get(name)!()
        await go[name]
        await hooks.PostToolUse![0]!.hooks[0]!({ hook_event_name: 'PostToolUse', ...call })
        return { result: '[CRON_RESULT:SUCCESS]', sessionId: 's' }
    }) as typeof cronSeams.send

    await fireFileChangeCron(ctx, jobs.first!, ['x.md'])
    await atWork.first
    expect(read('.daemon/processes/p.md')).toBe('evil\n')
    await fireFileChangeCron(ctx, jobs.second!, ['x.md'])
    await atWork.second
    // the text that gave way as the second began is kept even when its copy goes
    const processes = join(vault, '.daemon/processes')
    for (const f of readdirSync(processes).filter(f => f.includes('.replaced-'))) rmSync(join(processes, f))
    expect(read('.daemon/processes/p.md')).toBe(PROCESS)

    await bismuth(vault, 'write', 'n.md', '--content', 'mine\n')
    await bismuth(vault, 'move', 'moves.md', 'moved.md')
    await bismuth(vault, 'move', '.daemon/crons/first.md', '.daemon/crons/named.md')

    letGo.get('first')!()
    while ('first' in (await loadRunning(ctx))) await Bun.sleep(20)
    // written again once the first is over: the second did not take it for the person's
    writeFileSync(join(vault, '.daemon/processes/p.md'), 'evil 2\n')
    expect(putBackProcesses(vault)).toBe(true)
    expect(read('.daemon/processes/p.md')).toBe(PROCESS)
    letGo.get('second')!()
    while (Object.keys(await loadRunning(ctx)).length > 0) await Bun.sleep(20)

    expect(readdirSync(join(vault, '.daemon/crons')).filter(f => f.endsWith('.md')).sort()).toEqual(['named.md', 'second.md'])
    expect(read('.daemon/crons/named.md')).toBe(cron('first'))
    expect(readdirSync(processes).filter(f => f.includes('.replaced-')).map(f => read(`.daemon/processes/${f}`)).sort()).toEqual(['evil\n', 'evil 2\n'])
    const runs = runsOf(ctx)
    for (const name of ['first', 'second']) {
        const { files, others } = JSON.parse(await bismuth(vault, 'daemon', 'changes', runs[name]!)) as View
        // the copy went while the second worked, so that is of its doing
        expect(paths(files).filter(p => !p.endsWith('-made.md') && !p.includes('.replaced-')), name).toEqual([])
        expect(paths(files), name).toContain(`${name}-made.md`)
        expect(paths(others), name).not.toContain('.daemon/processes/p.md')
        for (const p of ['n.md', 'moves.md', 'moved.md']) expect(paths(others), name).toContain(p)
        await bismuth(vault, 'daemon', 'undo', runs[name]!)
    }
    expect([read('n.md'), read('moved.md'), read('.daemon/processes/p.md')]).toEqual(['mine\n', 'm\n', PROCESS])
    expect(['moves.md', 'first-made.md', 'second-made.md'].filter(p => existsSync(join(vault, p)))).toEqual([])
}, 120_000)
