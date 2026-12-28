// The boot pass over inbox pages and buttons a dead daemon left `working`.
import { test, expect, afterEach } from 'bun:test'
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    utimesSync,
    writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { recoverInterruptedButtons } from '../src/daemon/buttons'
import { cronSeams, fireFileChangeCron, loadCronJobs, loadLastFired, loadRunning, recoverInterruptedCrons, shouldFireOnTick } from '../src/daemon/cron'
import { recoverInterruptedPages } from '../src/daemon/pages'
import { vaultPaths, type VaultContext } from '../src/lib/config'

const made: string[] = []
afterEach(() => {
    for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true })
})

function setup(): VaultContext {
    const root = mkdtempSync(join(tmpdir(), 'bismuth-recover-'))
    made.push(root)
    const ctx = vaultPaths(root)
    for (const d of [ctx.pageStateDir, ctx.pageTriggerDir, ctx.buttonStateDir, ctx.buttonTriggerDir])
        mkdirSync(d, { recursive: true })
    return ctx
}
const put = (dir: string, key: string, state: unknown) =>
    writeFileSync(join(dir, `${key}.json`), JSON.stringify(state))
const read = (dir: string, key: string) =>
    JSON.parse(readFileSync(join(dir, `${key}.json`), 'utf-8'))
const owner = async () => true

const working = { status: 'working', prompt: 'send it', pressedAction: 'send' }

test('a page or button left working with no trigger is marked failed', async () => {
    const ctx = setup()
    put(ctx.pageStateDir, 'mail', working)
    put(ctx.buttonStateDir, 'k1', { ...working, label: 'go' })
    await recoverInterruptedPages(ctx, owner)
    await recoverInterruptedButtons(ctx, owner)

    const page = read(ctx.pageStateDir, 'mail')
    expect(page.status).toBe('failed')
    expect(page.daemonNote).toContain('stopped')
    expect(page.pressedAction).toBe('send')
    expect(page.completedAt).toBeTruthy()
    const button = read(ctx.buttonStateDir, 'k1')
    expect(button).toMatchObject({ status: 'failed', label: 'go' })
    expect(button.note).toContain('stopped')
})

test('a queued run, a finished one and a device that is not the owner are left alone', async () => {
    const ctx = setup()
    put(ctx.pageStateDir, 'queued', working)
    writeFileSync(join(ctx.pageTriggerDir, 'queued'), '')
    put(ctx.pageStateDir, 'done', { status: 'done' })
    await recoverInterruptedPages(ctx, owner)
    expect(read(ctx.pageStateDir, 'queued')).toEqual(working)
    expect(read(ctx.pageStateDir, 'done')).toEqual({ status: 'done' })

    put(ctx.buttonStateDir, 'other', working)
    await recoverInterruptedButtons(ctx, async () => false)
    expect(read(ctx.buttonStateDir, 'other')).toEqual(working)
})

test('a reply that was being read is queued to be read again', async () => {
    const ctx = setup()
    const replying = { status: 'working', reply: { text: 'yes', at: 'now', via: 'app' } }
    put(ctx.pageStateDir, 'asked', replying)
    await recoverInterruptedPages(ctx, owner)
    expect(read(ctx.pageStateDir, 'asked')).toEqual(replying)
    expect(existsSync(join(ctx.pageTriggerDir, 'asked'))).toBe(true)
})

test('on a vault enabled later, only what was working before this daemon booted is recovered', async () => {
    const ctx = setup()
    put(ctx.pageStateDir, 'old', working)
    const boot = Date.now() - 60_000
    utimesSync(join(ctx.pageStateDir, 'old.json'), new Date(boot - 1000), new Date(boot - 1000))
    put(ctx.pageStateDir, 'pressed', working) // its trigger is about to land
    await recoverInterruptedPages(ctx, owner, boot)
    expect(read(ctx.pageStateDir, 'old').status).toBe('failed')
    expect(read(ctx.pageStateDir, 'pressed').status).toBe('working')
})

test('on a vault enabled later, interrupted crons are cleared but not re-fired, and one started since is left', async () => {
    const ctx = setup()
    mkdirSync(ctx.cronsDir, { recursive: true })
    writeFileSync(
        join(ctx.cronsDir, 'mailer.md'),
        '---\nname: mailer\ncron: 0 8 * * *\nenabled: true\ncatchup: false\n---\nsend it',
    )
    const old = { startedAt: '2026-10-22T10:00:00.000Z' }
    const live = { startedAt: '2026-12-23T10:05:00.000Z' }
    writeFileSync(
        ctx.runningFile,
        JSON.stringify({ mailer: old, broken: null, live }),
    )
    await recoverInterruptedCrons(ctx, {
        before: Date.parse('2026-12-23T10:00:00.000Z'),
        refire: false,
    })
    expect(JSON.parse(readFileSync(ctx.runningFile, 'utf-8'))).toEqual({ live })
})

/** A cron that ran at 8:00 today, at 8:30, with its state file damaged by `damage`. */
async function atHalfPast(damage: (text: string) => string) {
    const ctx = setup()
    mkdirSync(ctx.cronsDir, { recursive: true })
    for (const [name, schedule] of [['daily', '0 8 * * *'], ['hourly', '0 * * * *'], ['never', '0 9 * * *']])
        writeFileSync(join(ctx.cronsDir, `${name}.md`), `---\nname: ${name}\nschedule: ${schedule}\n---\ngo`)
    const at = (h: number, m: number) => new Date(2026, 9, 20, h, m)
    const ran = { timestamp: at(8, 0).toISOString(), result: 'success' }
    writeFileSync(ctx.lastFiredFile, damage(JSON.stringify({ daily: ran, hourly: ran, never: ran })))
    utimesSync(ctx.lastFiredFile, at(8, 1), at(8, 1))
    const [jobs, lastFired] = [await loadCronJobs(ctx), await loadLastFired(ctx)]
    const due = (h: number, m: number) => jobs.filter(j => shouldFireOnTick(j, lastFired, at(h, m))).map(j => j.name).sort()
    return { ctx, due }
}

test('crons run on time, and none at once, with a damaged table of last runs', async () => {
    const damages: [string, (t: string) => string][] = [
        ['whole', t => t],
        ['a byte order mark', t => `\uFEFF${t}`],
        ['cut short', t => t.slice(0, 40)],
        ['empty', () => ''],
        ['null', () => 'null'],
        ['a list', () => '[]'],
    ]
    for (const [what, damage] of damages) {
        const { due } = await atHalfPast(damage)
        expect(due(8, 30), what).toEqual([])
        expect(due(9, 0), what).toEqual(['hourly', 'never'])
        // one that was missed is caught up
        expect(due(9, 30), what).toEqual(['hourly', 'never'])
    }
    // one that cannot be opened as a file
    const { ctx } = await atHalfPast(t => t)
    rmSync(ctx.lastFiredFile)
    mkdirSync(ctx.lastFiredFile)
    expect(Object.keys(await loadLastFired(ctx)).sort()).toEqual(['daily', 'hourly', 'never'])
})

test('a damaged table of running crons stops neither the recovery nor a run', async () => {
    const { send, startRecorder, owner: isOwner } = cronSeams
    let sent = 0
    Object.assign(cronSeams, {
        owner,
        startRecorder: async () => {
            throw new Error('no recorder')
        },
        send: async () => {
            sent++
            return { result: '[CRON_RESULT:SUCCESS]' }
        },
    })
    try {
        for (const text of ['null', '[]', '', '7', '{"a": null}']) {
            const ctx = setup()
            mkdirSync(ctx.cronsDir, { recursive: true })
            writeFileSync(join(ctx.cronsDir, 'triage.md'), '---\nname: triage\non: file-change\nwatch: inbox.md\n---\ngo')
            writeFileSync(ctx.runningFile, text)
            await recoverInterruptedCrons(ctx)
            const [job] = await loadCronJobs(ctx)
            if (job?.on !== 'file-change') throw new Error('expected a file-change job')
            sent = 0
            await fireFileChangeCron(ctx, job, ['inbox.md'])
            for (let i = 0; i < 100 && (await loadLastFired(ctx)).triage?.result !== 'success'; i++) await Bun.sleep(20)
            expect(sent, text).toBe(1)
            for (let i = 0; i < 100 && 'triage' in (await loadRunning(ctx)); i++) await Bun.sleep(20)
            expect(await loadRunning(ctx), text).toEqual({})
        }
        // what it says before the mark still counts
        const ctx = setup()
        mkdirSync(ctx.cronsDir, { recursive: true })
        writeFileSync(ctx.runningFile, `\uFEFF${JSON.stringify({ a: { startedAt: '2026-10-20T00:00:00.000Z' } })}`)
        expect(Object.keys(await loadRunning(ctx))).toEqual(['a'])
    } finally {
        Object.assign(cronSeams, { send, startRecorder, owner: isOwner })
    }
})
