// A cron with `reactTo: tasks, events`: what starts it, what does not, and that no change is lost. The real cron, recorder
// and prints over scratch git vaults; the session is a fake `send` that writes the way a hooked tool call would.
import { test, expect, beforeEach, afterEach } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cronSeams, fireReactingCron, loadCronJobs, loadRunning, noteCronChanges } from '../src/daemon/cron'
import { startFileWatch, stopAllFileWatches } from '../src/daemon/fileWatch'
import { reactSeams, settleAfterRun, startReacting, stopReacting } from '../src/daemon/reactCron'
import { recorderHooks } from '../src/daemon/runHooks'
import type { SendOptions } from '../src/daemon/session'
import { activityFileName, parseActivityLines } from '../src/lib/activityLog'
import { vaultPaths, type VaultContext } from '../src/lib/config'
import { commitVault } from '../../core/src/backup'
import { noteDefinition } from '../../core/src/definitionNotes'

const made: string[] = []
const real = { cron: { ...cronSeams }, react: { ...reactSeams } }
const oldDaemonDir = process.env.BISMUTH_DAEMON_DIR
beforeEach(() => {
    process.env.BISMUTH_DAEMON_DIR = mkdtempSync(join(tmpdir(), 'bismuth-react-machine-'))
    made.push(process.env.BISMUTH_DAEMON_DIR)
    cronSeams.owner = async () => true
    reactSeams.owner = async () => true
    reactSeams.secondMs = 300
})
afterEach(async () => {
    stopAllFileWatches()
    stopReacting()
    Object.assign(cronSeams, real.cron)
    Object.assign(reactSeams, real.react)
    if (oldDaemonDir === undefined) delete process.env.BISMUTH_DAEMON_DIR
    else process.env.BISMUTH_DAEMON_DIR = oldDaemonDir
    for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true })
})

const NOTE = 'todo.md'
const CAL = 'cal.base.jsonl'
const cal = (...events: object[]) => [{ type: 'base', view: 'calendar' }, ...events].map(e => JSON.stringify(e)).join('\n') + '\n'
const LUNCH = { id: 'e1', title: 'Lunch', date: '2030-01-07', startTime: '12:00', endTime: '13:00' }
const put = (root: string, rel: string, text: string) => {
    mkdirSync(join(root, rel, '..'), { recursive: true })
    writeFileSync(join(root, rel), text)
}

async function setup(extra = '') {
    const root = mkdtempSync(join(tmpdir(), 'bismuth-react-'))
    made.push(root)
    put(root, NOTE, 'Prose.\n\n- [ ] Essay [due 2030-01-10]\n')
    put(root, CAL, cal(LUNCH))
    put(root, '.daemon/crons/plan.md', `---\nname: plan\nschedule: 0 7 * * *\nadded: ${new Date().toISOString()}\nreactTo: tasks, events\nsettle: 1\n${extra}---\n\nplan\n`)
    await commitVault(root, 'init')
    const ctx = vaultPaths(root)
    startReacting(ctx, file => fireReactingCron(ctx, file))
    await noteCronChanges(ctx)
    return ctx
}

/** Sessions so far. Each runs `work`, when there is one, as one hooked Bash call. */
let sent = 0
function fakeSession(work?: (n: number) => void | Promise<void>, during?: (n: number) => void | Promise<void>) {
    sent = 0
    cronSeams.send = (async (_m: string, _c: VaultContext, opts?: SendOptions) => {
        const n = ++sent
        if (work && opts?.recorder) {
            const h = recorderHooks(opts.recorder) as Record<string, { hooks: ((i: object) => Promise<unknown>)[] }[]>
            const call = { tool_name: 'Bash', tool_input: { command: 'sh' }, tool_use_id: `u${n}` }
            await h.PreToolUse![0]!.hooks[0]!({ hook_event_name: 'PreToolUse', ...call })
            await work(n)
            await h.PostToolUse![0]!.hooks[0]!({ hook_event_name: 'PostToolUse', ...call })
        }
        await during?.(n)
        return { result: '[CRON_RESULT:SUCCESS]', sessionId: 's' }
    }) as typeof cronSeams.send
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
async function idle(ctx: VaultContext) {
    while (Object.keys(await loadRunning(ctx)).length > 0) await sleep(20)
}
/** Wait until `n` sessions ran, then long enough that one more would have. */
async function settledAt(ctx: VaultContext, n: number) {
    for (let i = 0; i < 1200 && sent < n; i++) await sleep(25)
    await idle(ctx)
    await sleep(600)
    await idle(ctx)
    expect(sent).toBe(n)
}
const edit = async (ctx: VaultContext, rel: string, text: string) => {
    put(ctx.root, rel, text)
    await noteCronChanges(ctx, [rel])
}
const started = (ctx: VaultContext) =>
    readdirSync(ctx.logsDir)
        .filter(f => f === activityFileName(new Date()))
        .flatMap(f => parseActivityLines(readFileSync(join(ctx.logsDir, f), 'utf-8')))
        .filter(e => e.event === 'started')

test('frontmatter: kinds and seconds are read, and a cron without them reacts to nothing', async () => {
    const ctx = await setup()
    put(ctx.root, '.daemon/crons/plain.md', '---\nname: plain\nschedule: 0 7 * * *\n---\n\nx\n')
    put(ctx.root, '.daemon/crons/odd.md', '---\nname: odd\nschedule: 0 7 * * *\nreactTo: [events, moods]\nsettle: soon\n---\n\nx\n')
    const by = Object.fromEntries((await loadCronJobs(ctx)).map(j => [j.file, j]))
    expect(by.plan).toMatchObject({ on: 'schedule', reactTo: ['tasks', 'events'], settle: 1 })
    expect(by.odd).toMatchObject({ reactTo: ['events'], settle: 180 })
    expect('reactTo' in by.plain!).toBe(false)
})

test('a new cron notes how things stand and runs nothing', async () => {
    fakeSession()
    await settledAt(await setup(), 0)
}, 20_000)

test('a changed task and a changed event each start one run, however many edits made them', async () => {
    const ctx = await setup()
    fakeSession()
    for (const due of ['11', '12', '13']) {
        await edit(ctx, NOTE, `Prose.\n\n- [ ] Essay [due 2030-01-${due}]\n`)
        await sleep(80)
    }
    expect(sent).toBe(0) // still changing
    await settledAt(ctx, 1)
    expect(started(ctx)[0]!.detail).toContain('a task or an event changed')
    await edit(ctx, CAL, cal({ ...LUNCH, startTime: '12:30' }))
    await settledAt(ctx, 2)
}, 30_000)

test('an edit that leaves tasks and events as they were starts nothing, nor puts the wait off', async () => {
    const ctx = await setup()
    fakeSession()
    await edit(ctx, NOTE, '# New title\n\nOther prose.\n\n- [ ] Essay [due 2030-01-10]\n- [ ] no date\n')
    await edit(ctx, CAL, cal({ ...LUNCH, description: 'with Sam', category: 'fun', localUpdated: 'x' }))
    renameSync(join(ctx.root, NOTE), join(ctx.root, 'renamed.md'))
    await noteCronChanges(ctx, [NOTE, 'renamed.md'])
    await settledAt(ctx, 0)
    await edit(ctx, 'renamed.md', '- [ ] Essay [due 2030-01-12]\n')
    // Prose is still being typed when the wait ends; were it to put the wait off, no run would start before the last line.
    for (let i = 0; i < 80 && sent < 1; i++) {
        await sleep(60)
        await edit(ctx, 'renamed.md', `typing ${i}\n\n- [ ] Essay [due 2030-01-12]\n`)
    }
    expect(sent).toBe(1)
    await settledAt(ctx, 1)
}, 30_000)

test('a change that is taken back before the wait ends starts nothing', async () => {
    const ctx = await setup()
    fakeSession()
    await edit(ctx, NOTE, '- [ ] Essay [due 2030-01-12]\n')
    await edit(ctx, NOTE, '- [ ] Essay [due 2030-01-10]\n')
    await settledAt(ctx, 0)
}, 20_000)

test("the run's own edits of tasks and events start no other run", async () => {
    const ctx = await setup()
    fakeSession(async n => {
        await edit(ctx, NOTE, `- [ ] Essay [due 2030-01-12]\n- [ ] Added by run ${n} [due 2030-01-12]\n`)
        await edit(ctx, CAL, cal(LUNCH, { id: `r${n}`, title: 'By the run', date: '2030-01-08' }))
    })
    await edit(ctx, NOTE, '- [ ] Essay [due 2030-01-12]\n')
    await settledAt(ctx, 1)
}, 20_000)

test('a change made while it runs starts one more run once it has ended', async () => {
    const ctx = await setup()
    fakeSession(undefined, async n => {
        if (n > 1) return
        await sleep(30)
        await edit(ctx, CAL, cal({ ...LUNCH, date: '2030-01-09' }))
        await sleep(500) // the wait ends while the run still goes
    })
    await edit(ctx, NOTE, '- [ ] Essay [due 2030-01-12]\n')
    await settledAt(ctx, 2)
}, 30_000)

test('with no record of what a run wrote, one more run looks and then it rests', async () => {
    const ctx = await setup()
    rmSync(join(ctx.root, '.git'), { recursive: true, force: true })
    fakeSession(undefined, async n => {
        await edit(ctx, NOTE, `- [ ] By run ${n} [due 2030-01-12]\n`)
    })
    await edit(ctx, NOTE, '- [ ] Essay [due 2030-01-12]\n')
    await settledAt(ctx, 2)
}, 30_000)

test('a change made while the daemon was off is found when it starts, through the real watcher', async () => {
    const ctx = await setup()
    stopReacting()
    fakeSession()
    put(ctx.root, NOTE, '- [ ] Essay [due 2030-01-15]\n')
    startFileWatch(ctx, 50, () => {}, async () => {})
    await settledAt(ctx, 1)
    put(ctx.root, NOTE, 'More prose.\n\n- [ ] Essay [due 2030-01-15]\n')
    await settledAt(ctx, 1)
    put(ctx.root, NOTE, '- [x] Essay [due 2030-01-15]\n')
    await settledAt(ctx, 2)
}, 40_000)

test('a disabled cron, another device and a hidden note start nothing', async () => {
    const ctx = await setup()
    fakeSession()
    put(ctx.root, 'secret.md', '---\nvisibility: hidden\n---\n- [ ] Secret [due 2030-01-12]\n')
    await noteCronChanges(ctx, ['secret.md'])
    await settledAt(ctx, 0)
    expect(readFileSync(join(ctx.root, '.daemon/state/cron-seen.json'), 'utf-8')).not.toContain('secret')
    reactSeams.owner = async () => false
    await edit(ctx, NOTE, '- [ ] Essay [due 2030-01-15]\n')
    await settledAt(ctx, 0)
    reactSeams.owner = async () => true
    const file = join(ctx.cronsDir, 'plan.md')
    writeFileSync(file, readFileSync(file, 'utf-8').replace('settle: 1', 'settle: 1\nenabled: false'))
    await edit(ctx, NOTE, '- [ ] Essay [due 2030-01-16]\n')
    await settledAt(ctx, 0)
}, 30_000)

test('putting a run back leaves its tasks off, and does not bring the plan back', async () => {
    const ctx = await setup()
    const due = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10)
    // an agent's command writes only in a vault
    put(ctx.root, '.settings', '')
    // in the session it is an agent's, as the environment of a real one says
    let channel: string | undefined
    const bismuth = (...args: string[]) => {
        const p = Bun.spawnSync(['bun', 'run', join(import.meta.dir, '../../cli/src/index.ts'), ...args, '--vault', ctx.root], { env: { ...process.env, BISMUTH_VAULT: undefined, BISMUTH_AGENT_CHANNEL: channel } })
        if (p.exitCode !== 0) throw new Error(p.stderr.toString())
        return p.stdout.toString()
    }
    const cli = (...args: string[]) => JSON.parse(bismuth('calendar', 'plan', '--weekdays', 'mon-sun', ...args))
    const before = readFileSync(join(ctx.root, CAL), 'utf-8')
    // plans every task it is given, the way the template's run does
    fakeSession(() => {
        channel = 'daemon'
        const view = cli()
        const day = view.free.at(1)
        cli('--set', JSON.stringify(view.tasks.map((t: { task: string }) => ({ task: t.task, date: day.date, start: '09:00', end: '10:00' }))))
        channel = undefined
    })
    await edit(ctx, NOTE, `- [ ] Essay [due ${due}]\n`)
    await settledAt(ctx, 1)
    expect(cli().blocks).toHaveLength(1)
    const run = started(ctx)[0]!.run!
    bismuth('daemon', 'undo', run)
    expect(readFileSync(join(ctx.root, CAL), 'utf-8')).toBe(before)
    await noteCronChanges(ctx, [CAL])
    await settledAt(ctx, 2)
    expect(readFileSync(join(ctx.root, CAL), 'utf-8')).toBe(before)
    expect(cli().takenOff).toMatchObject([{ text: 'Essay' }])
}, 40_000)

test('a run that failed leaves its change to be looked at, and is not repeated by itself', async () => {
    const ctx = await setup('catchup: false\n')
    fakeSession(undefined, n => {
        if (n === 1) throw new Error('Unable to connect to API')
    })
    await edit(ctx, NOTE, '- [ ] Essay [due 2030-01-12]\n')
    await settledAt(ctx, 1)
    await edit(ctx, NOTE, 'Prose.\n\n- [ ] Essay [due 2030-01-12]\n')
    await settledAt(ctx, 1)
    await noteCronChanges(ctx) // as when the daemon starts
    await settledAt(ctx, 2)
    await noteCronChanges(ctx)
    await settledAt(ctx, 2)
}, 40_000)

test('a failed run that wrote a task does not start itself again', async () => {
    const ctx = await setup('catchup: false\n')
    fakeSession(
        async n => {
            await edit(ctx, 'made.md', `- [ ] By run ${n} [due 2030-01-12]\n`)
        },
        () => {
            throw new Error('Unable to connect to API')
        },
    )
    await edit(ctx, NOTE, '- [ ] Essay [due 2030-01-12]\n')
    await settledAt(ctx, 1)
}, 60_000)

test('a wait that ends just as a failed run is looked at does not start it again', async () => {
    const ctx = await setup('catchup: false\n')
    const wait = (reactSeams.secondMs = 2500)
    let armed = 0
    let looked = false
    reactSeams.facts = async (...args) => {
        // the first look once the run has let go of its claim: it takes until the wait that the run's own edit started ends
        if (armed && !looked && Object.keys(await loadRunning(ctx)).length === 0) {
            looked = true
            await sleep(armed + wait + 200 - Date.now())
        }
        return real.react.facts(...args)
    }
    fakeSession(
        async n => {
            await edit(ctx, 'made.md', `- [ ] By run ${n} [due 2030-01-12]\n`)
            armed ||= Date.now()
        },
        () => {
            throw new Error('Unable to connect to API')
        },
    )
    await edit(ctx, NOTE, '- [ ] Essay [due 2030-01-12]\n')
    while (!looked) await sleep(20)
    await sleep(Math.max(0, armed + wait - Date.now()))
    await settledAt(ctx, 1)
}, 60_000)

test.each([
    { by: 'the person', fails: false, runs: 2 },
    { by: 'the person', fails: true, runs: 2 },
    { by: 'the run', fails: false, runs: 1 },
    { by: 'the run', fails: true, runs: 1 },
])('what the run saw cannot be saved: a change by $by, run failed $fails, makes $runs run(s)', async ({ by, fails, runs }) => {
    const ctx = await setup('catchup: false\n')
    const wait = (reactSeams.secondMs = 2500)
    const state = join(ctx.root, '.daemon/state')
    const seen = join(state, 'cron-seen.json')
    let changed = 0
    let looked = false
    reactSeams.facts = async (...args) => {
        const facts = await real.react.facts(...args)
        if (changed && !looked && Object.keys(await loadRunning(ctx)).length === 0) {
            looked = true
            // a folder in the file's place: nothing can be saved there until it is gone
            const kept = readFileSync(seen, 'utf-8')
            rmSync(seen)
            mkdirSync(join(seen, 'in the way'), { recursive: true })
            setTimeout(() => {
                rmSync(seen, { recursive: true })
                writeFileSync(seen, kept)
            }, 500)
        }
        return facts
    }
    const change = async (n: number) => {
        if (n > 1) return
        await edit(ctx, CAL, cal({ ...LUNCH, date: '2030-01-09' }))
        changed = Date.now()
    }
    fakeSession(by === 'the run' ? change : undefined, async n => {
        if (by === 'the person') await change(n)
        if (n === 1 && fails) throw new Error('Unable to connect to API')
    })
    await edit(ctx, NOTE, '- [ ] Essay [due 2030-01-12]\n')
    while (!looked) await sleep(20)
    // past the wait that the change started, and one that the look at the run starts
    await sleep(Math.max(0, changed + wait - Date.now()))
    if (runs === 1) await sleep(wait)
    await settledAt(ctx, runs)
}, 60_000)

test('a note hidden during a run starts no other, and its name is not kept', async () => {
    const ctx = await setup()
    put(ctx.root, 'later.md', '- [ ] L [due 2030-01-12]\n')
    await noteCronChanges(ctx, ['later.md'])
    fakeSession(undefined, async () => {
        await edit(ctx, 'later.md', '---\nvisibility: hidden\n---\n\n- [ ] L [due 2030-01-12]\n')
    })
    await settledAt(ctx, 1)
    expect(readFileSync(join(ctx.root, '.daemon/state/cron-seen.json'), 'utf-8')).not.toContain('later')
}, 20_000)

test('a burst with a temp file in a folder reads only the note in it', async () => {
    const ctx = await setup()
    const asked: (string[] | undefined)[] = []
    reactSeams.facts = (root, kinds, deny, only) => {
        asked.push(only)
        return real.react.facts(root, kinds, deny, only)
    }
    await noteCronChanges(ctx, ['sub/.abc.tmp', NOTE])
    expect(asked).toEqual([[NOTE]])
}, 20_000)

test('a change is found when a cron is turned on again, and a cron added again starts afresh', async () => {
    const ctx = await setup()
    fakeSession()
    const file = join(ctx.cronsDir, 'plan.md')
    const on = readFileSync(file, 'utf-8')
    // each is the person's, so a run whose scripts seem to go on, as on a busy machine, does not put the cron back
    const save = (text: string | null) => {
        text === null ? rmSync(file) : writeFileSync(file, text)
        noteDefinition(ctx.root, '.daemon/crons/plan.md', text)
    }
    await edit(ctx, NOTE, '- [ ] Essay [due 2030-01-12]\n')
    save(on.replace('settle: 1', 'settle: 1\nenabled: false'))
    await settledAt(ctx, 0)
    save(on)
    await noteCronChanges(ctx)
    await settledAt(ctx, 1)
    save(null)
    await noteCronChanges(ctx)
    put(ctx.root, NOTE, '- [ ] Essay [due 2030-01-20]\n')
    save(on)
    await noteCronChanges(ctx)
    await settledAt(ctx, 1)
}, 40_000)

test('hiding a note starts nothing, and its name is not kept', async () => {
    const ctx = await setup()
    fakeSession()
    await edit(ctx, NOTE, '---\nvisibility: hidden\n---\n\n- [ ] Essay [due 2030-01-10]\n')
    await settledAt(ctx, 0)
    expect(readFileSync(join(ctx.root, '.daemon/state/cron-seen.json'), 'utf-8')).not.toContain('todo')
}, 20_000)

test('settleAfterRun: whose change it was', () => {
    const by = { own: new Set(['a', 'c']), others: new Set(['c']), planned: () => false, recorded: true, followUp: false }
    const start = { a: '1', b: '1', c: '1' }
    const end = { a: '2', b: '2', c: '2' }
    expect(settleAfterRun(start, end, by)).toEqual({ seen: { a: '2', b: '1', c: '1' }, followUp: false })
    // a calendar with planned blocks: left to one more run, taken over after that
    const planned = { ...by, planned: (p: string) => p === 'a' }
    expect(settleAfterRun(start, end, planned)).toEqual({ seen: start, followUp: true })
    expect(settleAfterRun(start, end, { ...planned, followUp: true }).seen.a).toBe('2')
    expect(settleAfterRun({ a: '1' }, {}, by).seen).toEqual({})
})
