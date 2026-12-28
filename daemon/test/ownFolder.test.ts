// What the daemon process itself writes in `<vault>/.daemon`: nothing in a folder that a link leads out of the vault,
// unless the person allowed writes there.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { allowAlways, outsideWritesFile } from '../../core/src/outsideWriteStore'
import { processButtonTriggers } from '../src/daemon/buttons'
import { cronSeams, fireFileChangeCron, loadCronJobs, recoverInterruptedCrons } from '../src/daemon/cron'
import { beginRun } from '../src/daemon/runHooks'
import { reconcileSeeds } from '../src/daemon/seeds'
import { processPageTriggers } from '../src/daemon/pages'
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

test('a pipe in place of the activity log is refused at once, and does not stop the daemon', async () => {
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
    // and a link to another folder of the vault
    rmSync(ctx.daemonDir)
    mkdirSync(join(ctx.root, 'Crons'))
    lead(ctx.cronsDir, join(ctx.root, 'Crons'))
    writeOwn(ctx, ctx.cronsDir, ctx.lastFiredFile, '{}')
    expect(readdirSync(join(ctx.root, 'Crons'))).toEqual(['.last-fired.json'])
    await noticesSettled()
    expect(notices).toEqual([])
})
