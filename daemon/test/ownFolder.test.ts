// What the daemon process itself writes in `<vault>/.daemon`: nothing in a folder that a link leads out of the vault,
// unless the person allowed writes there.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { allowAlways, outsideWritesFile, setFullAuto } from '../../core/src/outsideWriteStore'
import { processButtonTriggers } from '../src/daemon/buttons'
import { cronSeams, fireFileChangeCron, loadCronJobs, recoverInterruptedCrons } from '../src/daemon/cron'
import { beginRun } from '../src/daemon/runHooks'
import { reconcileSeeds } from '../src/daemon/seeds'
import { DREAM_V2_CONTENT } from './fixtures/oldSeedContent'
import { ensureVaultDirs } from '../src/daemon/vaultDirs'
import { processPageTriggers } from '../src/daemon/pages'
import { listProcesses, processProcessTriggers, reapOrphans, startProcesses, stopProcessesForVault } from '../src/daemon/process'
import { recordDaemonSessionId, sessionIdsFile } from '../src/daemon/sessionIds'
import { activityFileName, logActivity, retainActivityLogs } from '../src/lib/activityLog'
import { vaultPaths, type VaultContext } from '../src/lib/config'
import { archiveSessionTranscript } from '../src/lib/sessionArchive'
import { isOwnFolder, noticesSettled, ownFolderSeams, writeOwn } from '../src/lib/ownFolder'

const { notify } = ownFolderSeams
const { send, startRecorder, owner } = cronSeams
let top: string
let out: string
let ctx: VaultContext
let notices: string[]

beforeEach(() => {
    top = realpathSync(mkdtempSync(join(tmpdir(), 'bismuth-own-')))
    out = join(top, 'out')
    mkdirSync(out)
    mkdirSync(join(top, 'vault'))
    writeFileSync(join(top, 'vault/.settings'), 'daemon:\n  enabled: true\n  notifications: true\n')
    ctx = vaultPaths(join(top, 'vault'), 'Atlas')
    notices = []
    ownFolderSeams.notify = ((title: string, body: string) => void notices.push(`${title} ${body}`)) as never
    cronSeams.owner = async () => true
    cronSeams.startRecorder = (async () => {
        throw new Error('no recorder')
    }) as never
})

afterEach(async () => {
    // one that is still on its way would go to the real notifier
    await noticesSettled()
    ownFolderSeams.notify = notify
    Object.assign(cronSeams, { send, startRecorder, owner })
    rmSync(outsideWritesFile(), { force: true })
    rmSync(top, { recursive: true, force: true })
})

const lead = (dir: string, to = out) => {
    mkdirSync(join(dir, '..'), { recursive: true })
    rmSync(dir, { recursive: true, force: true })
    symlinkSync(to, dir)
}

const pagesOf = (c: VaultContext) => (existsSync(c.pagesDir) ? readdirSync(c.pagesDir).filter(f => f.endsWith('.md')).map(f => readFileSync(join(c.pagesDir, f), 'utf8')) : [])

async function fileCron() {
    mkdirSync(ctx.cronsDir, { recursive: true })
    writeFileSync(join(ctx.cronsDir, 'triage.md'), '---\nname: triage\non: file-change\nwatch: inbox.md\n---\n\ndo it\n')
    const [job] = await loadCronJobs(ctx)
    if (job?.on !== 'file-change') throw new Error('expected a file-change job')
    return job
}

test('a cron starts nothing while its folder leads out of the vault, the person is told once, and a yes lets it run', async () => {
    const job = await fileCron()
    let sent = 0
    cronSeams.send = (async () => {
        sent++
        return { result: 'done\nCRON_RESULT: success' }
    }) as never
    renameSync(join(ctx.cronsDir, 'triage.md'), join(out, 'triage.md'))
    lead(ctx.cronsDir)
    await fireFileChangeCron(ctx, job, ['a.md'])
    await fireFileChangeCron(ctx, job, ['b.md'])
    expect(sent).toBe(0)
    expect(readdirSync(out)).toEqual(['triage.md'])
    // on a page of the inbox, whatever the setting for desktop notices is
    expect(pagesOf(ctx)).toEqual([expect.stringContaining('bismuth link-writes allow .daemon/crons')])
    await noticesSettled()
    expect(notices).toEqual([])

    allowAlways(ctx.root, out, true)
    await fireFileChangeCron(ctx, job, ['a.md'])
    for (let i = 0; i < 100 && !existsSync(join(out, '.last-fired.json')); i++) await Bun.sleep(20)
    expect(sent).toBe(1)
    expect(JSON.parse(readFileSync(join(out, '.last-fired.json'), 'utf8'))).toHaveProperty('triage')
})

test('a cron starts nothing from a .daemon that leads to the hidden one of another vault', async () => {
    const other = join(top, 'other')
    mkdirSync(join(other, '.daemon/crons'), { recursive: true })
    writeFileSync(join(other, '.settings'), 'folderVisibility:\n  .daemon: hidden\n')
    writeFileSync(join(other, '.daemon/crons/triage.md'), '---\nname: triage\non: file-change\nwatch: inbox.md\n---\n\nmine\n')
    const prior = process.env.BISMUTH_DAEMON_DIR
    process.env.BISMUTH_DAEMON_DIR = top
    try {
        lead(ctx.daemonDir, join(other, '.daemon'))
        // no list of vaults yet, so nothing hides it
        expect(isOwnFolder(ctx, ctx.cronsDir)).toBe(true)
        writeFileSync(join(top, 'vaults.json'), JSON.stringify([ctx.root, other]))
        expect(isOwnFolder(ctx, ctx.cronsDir)).toBe(false)
        const [job] = await loadCronJobs(ctx)
        if (job?.on !== 'file-change') throw new Error('expected a file-change job')
        let sent = 0
        cronSeams.send = (async () => {
            sent++
            return { result: 'done\nCRON_RESULT: success' }
        }) as never
        await fireFileChangeCron(ctx, job, ['a.md'])
        expect(sent).toBe(0)
        expect(readdirSync(join(other, '.daemon'))).toEqual(['crons'])
        expect(readdirSync(join(other, '.daemon/crons'))).toEqual(['triage.md'])
        // while the rules cannot be read, such as in half a save, the last answer holds
        const rules = (text: string) => writeFileSync(join(other, '.settings'), text)
        rules('folderVisibility: [')
        expect(isOwnFolder(ctx, ctx.cronsDir)).toBe(false)
        rules('')
        expect(isOwnFolder(ctx, ctx.cronsDir)).toBe(true)
        rules('folderVisibility: [')
        expect(isOwnFolder(ctx, ctx.cronsDir)).toBe(true)
        // and without one, nothing is written
        lead(ctx.daemonDir, out)
        expect(isOwnFolder(ctx, ctx.cronsDir)).toBe(false)
    } finally {
        if (prior === undefined) delete process.env.BISMUTH_DAEMON_DIR
        else process.env.BISMUTH_DAEMON_DIR = prior
    }
})

test('nothing is saved in a hidden folder of the vault itself that a link leads to, one put there meanwhile included', async () => {
    writeFileSync(join(ctx.root, '.settings'), 'folderVisibility:\n  Private: hidden\n')
    const own = join(ctx.root, 'Private')
    for (const [at, to] of [[ctx.cronsDir, join(own, 'crons')], [ctx.daemonDir, own]] as const) {
        mkdirSync(join(own, 'crons'), { recursive: true })
        rmSync(ctx.daemonDir, { recursive: true, force: true })
        lead(at, to)
        expect(() => writeOwn(ctx, ctx.cronsDir, join(ctx.cronsDir, '.last-fired.json'), '{}')).toThrow('leads out')
        expect(readdirSync(join(own, 'crons'))).toEqual([])
        // no yes covers a folder of the vault, so none is asked for
        if (at === ctx.cronsDir) expect(pagesOf(ctx)).toEqual([expect.stringContaining('Delete the link, or repair what cannot be read')])
    }
    rmSync(ctx.daemonDir)
    mkdirSync(ctx.daemonDir)
    const child = Bun.spawn([process.execPath, join(import.meta.dir, '../../core/test/support/linkSwapper.ts'), ctx.daemonDir, own], { stdout: 'pipe' })
    try {
        await child.stdout.getReader().read()
        let saved = 0
        for (const end = Date.now() + 1500; Date.now() < end; )
            try {
                writeOwn(ctx, ctx.cronsDir, join(ctx.cronsDir, '.last-fired.json'), '{}')
                saved++
            } catch {
                // refused while the link was there
            }
        expect(saved).toBeGreaterThan(0)
        expect(readdirSync(join(own, 'crons'))).toEqual([])
    } finally {
        child.kill('SIGKILL')
        await child.exited
    }
}, 15_000)

test('a cron cut off by a restart stays marked while its folder leads out, and nothing is fired again', async () => {
    await fileCron()
    const running = JSON.stringify({ triage: { startedAt: '2026-10-20T00:00:00.000Z' } })
    writeFileSync(join(out, '.running.json'), running)
    lead(ctx.cronsDir)
    cronSeams.send = (async () => {
        throw new Error('started')
    }) as never
    await recoverInterruptedCrons(ctx, new Date().toISOString() as never)
    expect(readFileSync(join(out, '.running.json'), 'utf8')).toBe(running)
    expect(readdirSync(out)).toEqual(['.running.json'])
})

test('the activity log and the session ids go through no link, of the folder or of the file', async () => {
    const event = { kind: 'cron', name: 'a', event: 'fired' } as const
    lead(ctx.logsDir)
    await logActivity(ctx, event)
    writeFileSync(join(out, 'activity-2020-01-01.jsonl'), 'old\n')
    await retainActivityLogs(ctx)
    expect(readdirSync(out)).toEqual(['activity-2020-01-01.jsonl'])

    rmSync(ctx.logsDir)
    mkdirSync(ctx.logsDir)
    writeFileSync(join(out, 'rc'), 'kept\n')
    symlinkSync(join(out, 'rc'), join(ctx.logsDir, activityFileName(new Date())))
    await logActivity(ctx, event)
    symlinkSync(join(out, 'rc'), sessionIdsFile(ctx))
    await recordDaemonSessionId(ctx, 'one').catch(() => {})
    await recordDaemonSessionId(ctx, 'two').catch(() => {})
    expect(readFileSync(join(out, 'rc'), 'utf8')).toBe('kept\n')

    rmSync(join(ctx.logsDir, activityFileName(new Date())))
    await logActivity(ctx, event)
    expect(readFileSync(join(ctx.logsDir, activityFileName(new Date())), 'utf8')).toContain('"fired"')
})

test('where the inbox leads out as well, a desktop notice says so', async () => {
    lead(ctx.pagesDir)
    expect(isOwnFolder(ctx, ctx.pagesDir)).toBe(false)
    expect(isOwnFolder(ctx, ctx.pagesDir)).toBe(false)
    await noticesSettled()
    expect(notices).toEqual([expect.stringContaining('bismuth link-writes allow .daemon/pages')])
    expect(readdirSync(out)).toEqual([])
})

test('no run is recorded, no cron is seeded and no transcript kept in a folder that leads out', async () => {
    lead(ctx.logsDir)
    lead(ctx.cronsDir)
    const run = await beginRun(ctx, { kind: 'cron', name: 'a' })
    expect(run.recorder).toBeUndefined()
    expect(await run.finish()).toBeUndefined()
    await reconcileSeeds(ctx)
    const projects = join(top, 'projects')
    mkdirSync(join(projects, 'p'), { recursive: true })
    writeFileSync(join(projects, 'p/abc.jsonl'), '{}')
    expect(await archiveSessionTranscript({ ...ctx, keepLogs: true }, 'abc', projects)).toBe(0)
    expect(readdirSync(out)).toEqual([])
    expect(existsSync(ctx.identityFile)).toBe(true)
})

test.skipIf(process.platform === 'win32')('a pipe in place of the activity log is refused at once, and does not stop the daemon', async () => {
    mkdirSync(ctx.logsDir, { recursive: true })
    const file = join(ctx.logsDir, activityFileName(new Date()))
    expect(Bun.spawnSync(['mkfifo', file]).exitCode).toBe(0)
    await logActivity(ctx, { kind: 'cron', name: 'a', event: 'fired' })
    rmSync(file)
    await logActivity(ctx, { kind: 'cron', name: 'a', event: 'fired' })
    expect(readFileSync(file, 'utf8')).toContain('"fired"')
}, 3000)

test('a save that fails in the daemon\'s own folder is an error', () => {
    mkdirSync(ctx.lastFiredFile, { recursive: true })
    expect(() => writeOwn(ctx, ctx.cronsDir, ctx.lastFiredFile, '{}')).toThrow()
    expect(readdirSync(ctx.cronsDir)).toEqual(['.last-fired.json'])
})

test('approved pages and pressed buttons wait while their folder leads out of the vault', async () => {
    const started: string[] = []
    const deps = { owner: async () => true, send: (async (m: string) => void started.push(m)) as never }
    for (const [dir, state, run] of [
        [ctx.pagesDir, ctx.pageStateDir, processPageTriggers],
        [ctx.buttonsDir, ctx.buttonStateDir, processButtonTriggers],
    ] as const) {
        const away = join(out, dir === ctx.pagesDir ? 'pages' : 'buttons')
        mkdirSync(join(away, '.triggers'), { recursive: true })
        mkdirSync(join(away, '.state'))
        writeFileSync(join(away, '.triggers/k'), '')
        lead(dir, away)
        await run(ctx, deps)
        expect(readdirSync(join(away, '.triggers')), dir).toEqual(['k'])
        // a state folder that is a link of its own
        rmSync(dir)
        mkdirSync(join(dir, '.triggers'), { recursive: true })
        writeFileSync(join(dir, '.triggers/k'), '')
        lead(state, join(away, '.state'))
        await run(ctx, deps)
        expect(readdirSync(join(away, '.state')), state).toEqual([])
    }
    expect(started).toEqual([])
})

test('a vault whose whole .daemon is kept elsewhere, or that is reached by a link, is written as before', async () => {
    lead(ctx.daemonDir)
    writeOwn(ctx, ctx.cronsDir, ctx.lastFiredFile, '{}')
    expect(readFileSync(join(out, 'crons/.last-fired.json'), 'utf8')).toBe('{}')
    symlinkSync(ctx.root, join(top, 'alias'))
    const other = vaultPaths(join(top, 'alias'))
    expect(isOwnFolder(other, other.cronsDir)).toBe(true)
    // and so is one that leads to a folder of the vault as a whole
    rmSync(ctx.daemonDir)
    mkdirSync(join(ctx.root, 'Brain'))
    lead(ctx.daemonDir, join(ctx.root, 'Brain'))
    writeOwn(ctx, ctx.cronsDir, ctx.lastFiredFile, '{}')
    expect(readdirSync(join(ctx.root, 'Brain/crons'))).toEqual(['.last-fired.json'])
    await noticesSettled()
    expect(notices).toEqual([])
})

test('nothing is saved in another folder of the vault that a link leads to, until the person allows it', () => {
    const crons = join(ctx.root, 'Crons')
    mkdirSync(crons)
    lead(ctx.cronsDir, crons)
    const save = () => writeOwn(ctx, ctx.cronsDir, ctx.lastFiredFile, '{}')
    expect(save).toThrow('to its notes')
    expect(readdirSync(crons)).toEqual([])
    expect(pagesOf(ctx)).toEqual([expect.stringContaining('is a link to another folder of your vault')])
    expect(pagesOf(ctx)[0]).toContain('bismuth link-writes allow .daemon/crons')
    allowAlways(ctx.root, crons, true)
    save()
    expect(readdirSync(crons)).toEqual(['.last-fired.json'])
})

test('a start makes no folder and no file in a hidden folder that .daemon leads to, and all of them elsewhere', async () => {
    writeFileSync(join(ctx.root, '.settings'), 'folderVisibility:\n  Private: hidden\n')
    const own = join(ctx.root, 'Private')
    mkdirSync(own)
    lead(ctx.daemonDir, own)
    await ensureVaultDirs(ctx, () => {})
    expect(readdirSync(own)).toEqual([])
    for (const at of [undefined, out]) {
        rmSync(ctx.daemonDir, { recursive: true, force: true })
        if (at) lead(ctx.daemonDir, at)
        await ensureVaultDirs(ctx, () => {})
        expect(readdirSync(ctx.daemonDir)).toEqual(expect.arrayContaining(['crons', 'identity.md', 'logs', 'memory', 'pages', 'processes']))
    }
    // a memory folder of their own stays the link it is
    rmSync(ctx.memoryDir, { recursive: true })
    lead(ctx.memoryDir, join(top, 'vault'))
    await ensureVaultDirs(ctx, () => {})
    expect(existsSync(join(ctx.memoryDir, '.settings'))).toBe(true)
})

const service = (name = 'svc') => {
    mkdirSync(ctx.processesDir, { recursive: true })
    writeFileSync(join(ctx.processesDir, `${name}.md`), `---\nname: ${name}\ncommand: sh\nargs: ["-c", "echo hello; exec sleep 60"]\n---\n`)
}
const until = async (what: string, is: () => boolean | Promise<boolean>) => {
    for (let i = 0; i < 150; i++) {
        if (await is()) return
        await Bun.sleep(20)
    }
    throw new Error(`timed out: ${what}`)
}
const statusOf = async () => (await listProcesses(ctx)).processes.map(p => p.status)

test.skipIf(process.platform === 'win32')('a background process waits while the folder of its pid leads out, and starts by itself after a yes', async () => {
    for (const dir of [join(ctx.processesDir, '.pids'), ctx.processesDir]) {
        rmSync(ctx.processesDir, { recursive: true, force: true })
        service()
        // what an outside program keeps there under the same name
        writeFileSync(join(out, 'svc.pid'), '1')
        if (dir === ctx.processesDir) {
            renameSync(join(ctx.processesDir, 'svc.md'), join(out, 'svc.md'))
            mkdirSync(join(out, '.pids'))
            writeFileSync(join(out, '.pids/svc.pid'), '1')
        }
        lead(dir)
        try {
            await reapOrphans(ctx)
            await startProcesses(ctx)
            expect(await statusOf(), dir).toEqual(['failed'])
            await processProcessTriggers(ctx)
            expect(await statusOf()).toEqual(['failed'])
            expect(readFileSync(join(out, 'svc.pid'), 'utf8')).toBe('1')
            if (dir === ctx.processesDir) expect(readFileSync(join(out, '.pids/svc.pid'), 'utf8')).toBe('1')

            allowAlways(ctx.root, out, true)
            await processProcessTriggers(ctx)
            expect(await statusOf()).toEqual(['running'])
        } finally {
            await stopProcessesForVault(ctx)
        }
        rmSync(outsideWritesFile(), { force: true })
    }
    expect(pagesOf(ctx)).toContainEqual(expect.stringContaining('No background process of this vault starts.'))
})

test('a process turned off or deleted while it waits does not start after the yes', async () => {
    service('off')
    service('gone')
    lead(join(ctx.processesDir, '.pids'))
    try {
        await startProcesses(ctx)
        const off = join(ctx.processesDir, 'off.md')
        writeFileSync(off, readFileSync(off, 'utf8').replace('command:', 'enabled: false\ncommand:'))
        rmSync(join(ctx.processesDir, 'gone.md'))
        allowAlways(ctx.root, out, true)
        await processProcessTriggers(ctx)
        expect(readdirSync(out)).toEqual([])
    } finally {
        await stopProcessesForVault(ctx)
        rmSync(outsideWritesFile(), { force: true })
    }
})

test.skipIf(process.platform === 'win32')('a pipe in place of a pid file is passed over', async () => {
    service()
    mkdirSync(join(ctx.processesDir, '.pids'))
    expect(Bun.spawnSync(['mkfifo', join(ctx.processesDir, '.pids/svc.pid')]).exitCode).toBe(0)
    await reapOrphans(ctx)
    expect(readdirSync(join(ctx.processesDir, '.pids'))).toEqual([])
})

test.skipIf(process.platform === 'win32')('a background process runs without its output being kept where the logs lead out, or one of them is a link', async () => {
    writeFileSync(join(out, 'rc'), 'kept\n')
    service()
    lead(ctx.logsDir)
    try {
        await startProcesses(ctx)
        expect(await statusOf()).toEqual(['running'])
        await until('the pid file', () => existsSync(join(ctx.processesDir, '.pids/svc.pid')))
        expect(readdirSync(out)).toEqual(['rc'])
        await stopProcessesForVault(ctx)
        expect(readdirSync(join(ctx.processesDir, '.pids'))).toEqual([])

        rmSync(ctx.logsDir)
        mkdirSync(ctx.logsDir)
        symlinkSync(join(out, 'rc'), join(ctx.logsDir, 'svc.stderr.log'))
        await startProcesses(ctx)
        await until('the output', () => existsSync(join(ctx.logsDir, 'svc.stdout.log')) && readFileSync(join(ctx.logsDir, 'svc.stdout.log'), 'utf8') === 'hello\n')
        expect(readFileSync(join(out, 'rc'), 'utf8')).toBe('kept\n')
    } finally {
        await stopProcessesForVault(ctx)
    }
})

test('a run is not recorded while the notes of what the person saves lead out', async () => {
    for (const rel of ['state', 'state/recording']) {
        rmSync(join(ctx.daemonDir, 'state'), { recursive: true, force: true })
        lead(join(ctx.daemonDir, rel))
        const run = await beginRun(ctx, { kind: 'cron', name: 'a' })
        expect(run.recorder, rel).toBeUndefined()
    }
    expect(readdirSync(out)).toEqual([])
    expect(pagesOf(ctx)).toContainEqual(expect.stringContaining('cannot be undone'))
})

test('the pages in another folder of the vault take no yes, and are said to', () => {
    mkdirSync(join(ctx.root, 'Notes'))
    lead(join(ctx.pagesDir, '.state'), join(ctx.root, 'Notes'))
    expect(() => writeOwn(ctx, join(ctx.pagesDir, '.state'), join(ctx.pagesDir, '.state/a.json'), '{}')).toThrow('to its notes')
    expect(pagesOf(ctx)).toEqual([expect.stringContaining('Delete the link')])
    expect(pagesOf(ctx)[0]).not.toContain('link-writes allow')
})

test('the upgrade of a cron goes through no link that takes its place', async () => {
    const stock = DREAM_V2_CONTENT
    mkdirSync(join(ctx.root, 'Private'))
    const note = join(ctx.root, 'Private/note.md')
    writeFileSync(note, stock)
    writeFileSync(join(ctx.root, '.settings'), 'folderVisibility:\n  Private: hidden\n')
    mkdirSync(ctx.cronsDir, { recursive: true })
    symlinkSync(note, join(ctx.cronsDir, 'dream.md'))
    await reconcileSeeds(ctx)
    expect(readFileSync(note, 'utf8')).toBe(stock)
    // and in place of a file of its own it is made, also where full auto lets the daemon keep its crons
    writeFileSync(join(ctx.root, '.settings'), 'agents:\n  fullAuto: true\n')
    setFullAuto(ctx.root, true)
    mkdirSync(join(ctx.root, 'Crons'))
    lead(ctx.cronsDir, join(ctx.root, 'Crons'))
    writeFileSync(join(ctx.cronsDir, 'dream.md'), stock)
    expect((await reconcileSeeds(ctx)).refreshed).toEqual([join(ctx.cronsDir, 'dream.md')])
})
