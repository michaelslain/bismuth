// `daemon changes`, `daemon undo` and the cron templates commands, through the real CLI process on
// temp vaults with a real git repo and runs recorded by the real recorder.
import { test, expect, afterAll } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { commitVault } from '../../core/src/backup'
import { startRunRecorder } from '../../core/src/daemonRuns/recorder'
import { readRun, writeBlob, writeRun } from '../../core/src/daemonRuns/store'
import type { RunFile, RunRecord } from '../../core/src/daemonRuns/types'
import { runCli } from '../../mcp/src/cli'
import { CRON_TEMPLATES } from '../../core/src/cronTemplates'

const CLI = join(import.meta.dir, '..', 'src', 'index.ts')
const ROOT = join(import.meta.dir, '..', '..')
const scratch: string[] = []
const temp = (p: string) => {
    const d = join(tmpdir(), `${p}${Math.random().toString(36).slice(2, 10)}`)
    mkdirSync(d, { recursive: true })
    scratch.push(d)
    return d
}
const gcal = temp('bismuth-cli-runs-gcal-')
const daemonHome = temp('bismuth-cli-runs-daemon-')
afterAll(() => {
    for (const d of scratch) rmSync(d, { recursive: true, force: true })
})

async function cli(
    args: string[],
    channel?: 'chat' | 'daemon',
    via: 'BISMUTH_AGENT_CHANNEL' | 'BISMUTH_MCP_CHANNEL' = 'BISMUTH_AGENT_CHANNEL',
) {
    const env: Record<string, string | undefined> = {
        ...process.env,
        BISMUTH_GCAL_DIR: gcal,
        BISMUTH_DAEMON_DIR: daemonHome,
    }
    delete env.BISMUTH_AGENT_CHANNEL
    delete env.BISMUTH_MCP_CHANNEL
    delete env.BISMUTH_VAULT
    if (channel) env[via] = channel
    const p = Bun.spawn(['bun', 'run', CLI, ...args], { cwd: ROOT, stdout: 'pipe', stderr: 'pipe', env })
    const [stdout, stderr, code] = await Promise.all([
        new Response(p.stdout).text(),
        new Response(p.stderr).text(),
        p.exited,
    ])
    return { stdout, stderr, code }
}

/** Add a vault to the ones this machine knows. */
function known(vault: string): void {
    const file = join(daemonHome, 'vaults.json')
    const list = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as string[]) : []
    writeFileSync(file, JSON.stringify([...list, vault]))
}

/** A vault holding public files and a hidden folder, one recorded run that changed both. */
async function recordedVault(): Promise<{ vault: string; id: string }> {
    const vault = temp('bismuth-cli-runs-')
    known(vault)
    mkdirSync(join(vault, 'Hidden'), { recursive: true })
    writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  Hidden: hidden\n')
    writeFileSync(join(vault, 'plan.md'), 'one\ntwo\nthree\n')
    writeFileSync(join(vault, 'Hidden', 'secret.md'), 'private\n')
    writeFileSync(join(vault, 'Hidden', 'gone.md'), 'old secret\n')
    await commitVault(vault, 'init')
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'test' })
    await run.toolStarted('t', {})
    writeFileSync(join(vault, 'plan.md'), 'one\nTWO\nthree\n')
    writeFileSync(join(vault, 'Hidden', 'secret.md'), 'private, edited\n')
    rmSync(join(vault, 'Hidden', 'gone.md'))
    await run.toolFinished('t')
    await run.finish()
    return { vault, id: run.id }
}

test('daemon changes prints the run view; an unknown run fails', async () => {
    const { vault, id } = await recordedVault()
    const r = await cli(['daemon', 'changes', id, '--vault', vault])
    expect(r.code).toBe(0)
    const view = JSON.parse(r.stdout)
    expect(view.id).toBe(id)
    expect(view.files.map((f: { path: string }) => f.path).sort()).toEqual([
        'Hidden/gone.md',
        'Hidden/secret.md',
        'plan.md',
    ])
    const missing = await cli(['daemon', 'changes', 'nope', '--vault', vault])
    expect(missing.code).toBe(1)
    expect((await cli(['daemon', 'changes', '--vault', vault])).code).toBe(1)
})

test('in an agent channel daemon changes drops hidden files, deleted ones too', async () => {
    const { vault, id } = await recordedVault()
    const r = await cli(['daemon', 'changes', id, '--vault', vault], 'daemon')
    expect(r.code).toBe(0)
    const view = JSON.parse(r.stdout)
    expect(view.files.map((f: { path: string }) => f.path)).toEqual(['plan.md'])
    expect(view.leftOut).toBe(2)
    expect(view.files[0].hunks).toHaveLength(1) // as in a vault that hides nothing
    expect(r.stdout).not.toContain('secret')
    expect(r.stdout).not.toContain('old secret')
})

test('daemon undo puts the files back and --redo brings the changes back', async () => {
    const { vault, id } = await recordedVault()
    const undone = await cli(['daemon', 'undo', id, '--vault', vault])
    expect(undone.code).toBe(0)
    expect(JSON.parse(undone.stdout).left).toEqual([])
    expect(readFileSync(join(vault, 'plan.md'), 'utf8')).toBe('one\ntwo\nthree\n')
    expect(readFileSync(join(vault, 'Hidden', 'gone.md'), 'utf8')).toBe('old secret\n')
    expect((await cli(['daemon', 'undo', id, '--vault', vault])).code).toBe(1) // nothing to undo: 409

    const redone = await cli(['daemon', 'undo', '--redo', id, '--vault', vault])
    expect(redone.code).toBe(0)
    expect(readFileSync(join(vault, 'plan.md'), 'utf8')).toBe('one\nTWO\nthree\n')
    expect(existsSync(join(vault, 'Hidden', 'gone.md'))).toBe(false)
})

test('daemon undo exits 1 and names the file it left when the person edited the same lines', async () => {
    const { vault, id } = await recordedVault()
    writeFileSync(join(vault, 'plan.md'), 'one\nMINE\nthree\n')
    const r = await cli(['daemon', 'undo', id, '--vault', vault])
    expect(r.code).toBe(1)
    const result = JSON.parse(r.stdout)
    expect(result.left).toEqual([{ path: 'plan.md', reason: 'conflict' }])
    expect(readFileSync(join(vault, 'plan.md'), 'utf8')).toBe('one\nMINE\nthree\n')
})

test('in an agent channel daemon undo leaves the hidden files, naming only a count', async () => {
    const { vault, id } = await recordedVault()
    const r = await cli(['daemon', 'undo', id, '--vault', vault], 'chat')
    expect(r.code).toBe(1)
    expect(JSON.parse(r.stdout)).toMatchObject({ changed: ['plan.md'], already: [], left: [], withheld: 2 })
    expect(r.stdout).toContain('the person can put them back')
    expect(r.stdout + r.stderr).not.toContain('secret')
    expect(r.stdout + r.stderr).not.toContain('Hidden')
    expect(readFileSync(join(vault, 'plan.md'), 'utf8')).toBe('one\ntwo\nthree\n')
    expect(readFileSync(join(vault, 'Hidden', 'secret.md'), 'utf8')).toBe('private, edited\n')
    expect(existsSync(join(vault, 'Hidden', 'gone.md'))).toBe(false)
})

/** Words enough for a note to be known by, wherever they stand. */
const WORDS = 'the quiet falcon leaves the northern harbour before the second bell rings\n'

/** A vault with one hidden note and two visible ones, and a run that edited all three. */
async function threeNoteVault(): Promise<{ vault: string; id: string }> {
    const vault = temp('bismuth-cli-runs-')
    known(vault)
    writeFileSync(join(vault, 'a.md'), 'a1\n')
    writeFileSync(join(vault, 'b.md'), 'b1\n')
    writeFileSync(join(vault, 'zebra.md'), `---\nvisibility: hidden\n---\n${WORDS}`)
    await commitVault(vault, 'init')
    const run = await startRunRecorder(vault, { kind: 'cron', name: 't' })
    await run.toolStarted('t', {})
    writeFileSync(join(vault, 'a.md'), 'a2\n')
    writeFileSync(join(vault, 'b.md'), 'b2\n')
    writeFileSync(join(vault, 'zebra.md'), `---\nvisibility: hidden\n---\n${WORDS}and more\n`)
    await run.toolFinished('t')
    await run.finish()
    return { vault, id: run.id }
}

test('an agent puts back the two visible files, the person then the third, and redo restores all', async () => {
    const { vault, id } = await threeNoteVault()
    const read = () => ['a.md', 'b.md', 'zebra.md'].map(f => readFileSync(join(vault, f), 'utf8'))
    const ran = read()
    const agent = await cli(['daemon', 'undo', id, '--vault', vault], 'daemon')
    expect(JSON.parse(agent.stdout)).toMatchObject({ left: [], withheld: 1 })
    expect(JSON.parse(agent.stdout).changed.sort()).toEqual(['a.md', 'b.md'])
    expect(agent.stdout).not.toContain('zebra')
    expect(read()).toEqual(['a1\n', 'b1\n', ran[2]!])
    const view = JSON.parse((await cli(['daemon', 'changes', id, '--vault', vault])).stdout)
    expect(view.partial).toBe(true)
    expect(view.left).toBeUndefined()

    // --redo brings back just what was put back
    expect((await cli(['daemon', 'undo', '--redo', id, '--vault', vault], 'daemon')).code).toBe(0)
    expect(read()).toEqual(ran)
    expect((await cli(['daemon', 'undo', id, '--vault', vault], 'daemon')).code).toBe(1)

    const owner = await cli(['daemon', 'undo', id, '--vault', vault])
    expect(owner.code).toBe(0)
    expect(JSON.parse(owner.stdout).changed).toEqual(['zebra.md'])
    expect(read()).toEqual(['a1\n', 'b1\n', `---\nvisibility: hidden\n---\n${WORDS}`])
    expect((await cli(['daemon', 'undo', '--redo', id, '--vault', vault])).code).toBe(0)
    expect(read()).toEqual(ran)
}, 60_000)

test('a deleted visible note is shown to an agent and put back, with a note hidden', async () => {
    const vault = temp('bismuth-cli-runs-')
    known(vault)
    writeFileSync(join(vault, 'open.md'), 'open words\n')
    writeFileSync(join(vault, 'zebra.md'), `---\nvisibility: hidden\n---\n${WORDS}`)
    await commitVault(vault, 'init')
    const run = await startRunRecorder(vault, { kind: 'cron', name: 't' })
    await run.toolStarted('t', {})
    rmSync(join(vault, 'open.md'))
    await run.toolFinished('t')
    await run.finish()
    const view = JSON.parse((await cli(['daemon', 'changes', run.id, '--vault', vault], 'chat')).stdout)
    expect(view.files).toMatchObject([{ path: 'open.md', change: 'deleted' }])
    expect(view.files[0].hunks[0].lines).toEqual([{ kind: 'del', text: 'open words' }])
    expect(view.leftOut).toBeUndefined()
    expect((await cli(['daemon', 'undo', run.id, '--vault', vault], 'chat')).code).toBe(0)
    expect(readFileSync(join(vault, 'open.md'), 'utf8')).toBe('open words\n')
}, 60_000)

test('a visible file whose old text quotes a hidden note keeps its name, loses its text and is not put back', async () => {
    const vault = temp('bismuth-cli-runs-')
    known(vault)
    writeFileSync(join(vault, 'open.md'), `I copied: ${WORDS}`)
    writeFileSync(join(vault, 'zebra.md'), `---\nvisibility: hidden\n---\n${WORDS}`)
    await commitVault(vault, 'init')
    const run = await startRunRecorder(vault, { kind: 'cron', name: 't' })
    await run.toolStarted('t', {})
    writeFileSync(join(vault, 'open.md'), 'cleaned\n')
    await run.toolFinished('t')
    await run.finish()
    const r = await cli(['daemon', 'changes', run.id, '--vault', vault], 'daemon')
    expect(JSON.parse(r.stdout).files).toMatchObject([{ path: 'open.md', added: 1, removed: 1, hunks: [], withheld: true }])
    expect(r.stdout).not.toContain('falcon')
    const undo = await cli(['daemon', 'undo', run.id, '--vault', vault], 'daemon')
    expect(undo.code).toBe(1)
    expect(JSON.parse(undo.stdout)).toMatchObject({ changed: [], withheld: 1 })
    expect(readFileSync(join(vault, 'open.md'), 'utf8')).toBe('cleaned\n')
}, 60_000)

test('in an agent channel daemon undo works on a run of visible files only', async () => {
    const vault = temp('bismuth-cli-runs-')
    known(vault)
    writeFileSync(join(vault, 'plan.md'), 'a\nb\n')
    await commitVault(vault, 'init')
    const run = await startRunRecorder(vault, { kind: 'cron', name: 't' })
    await run.toolStarted('t', {})
    writeFileSync(join(vault, 'plan.md'), 'a\nB\n')
    await run.toolFinished('t')
    await run.finish()
    const r = await cli(['daemon', 'undo', run.id, '--vault', vault], 'daemon')
    expect(r.code).toBe(0)
    expect(readFileSync(join(vault, 'plan.md'), 'utf8')).toBe('a\nb\n')
})

/** A vault with a run that has a tool call open, as while its script works, and what ends both. */
async function openRun() {
    const vault = temp('bismuth-cli-runs-')
    known(vault)
    for (const d of ['crons', 'processes', 'memory']) mkdirSync(join(vault, '.daemon', d), { recursive: true })
    const files = { '.settings': 'daemon:\n  enabled: true\n', 'a.md': '- [ ] a\n', 'b.md': 'b\n', 'c.md': 'c\n', 'd.md': 'see [[c]]\n', 'e.md': 'e\n', 'run.md': 'run\n', '.daemon/processes/p.md': 'p\n' }
    for (const [path, text] of Object.entries(files)) writeFileSync(join(vault, path), text)
    writeFileSync(join(vault, '.daemon', 'memory', 'old.md'), 'old\n')
    await commitVault(join(vault, '.daemon', 'memory'), 'init')
    await commitVault(vault, 'init')
    const run = await startRunRecorder(vault, { kind: 'cron', name: 't' })
    await run.toolStarted('sh', {})
    return {
        vault,
        end: async () => {
            await run.toolFinished('sh')
            await run.finish()
            const { files, others } = (await readRun(join(vault, '.daemon'), run.id))!
            return { id: run.id, files: files.map(f => f.path).sort(), others: others.map(f => f.path).sort() }
        },
    }
}

test('what the person writes with a command while a tool of a run works is theirs, and stays when the run is put back', async () => {
    const { vault, end } = await openRun()
    const read = (path: string) => readFileSync(join(vault, path), 'utf8')
    writeFileSync(join(vault, 'run.md'), 'by the run\n')
    const mine = [
        ['write', 'new/n.md', '--content', 'mine'],
        ['task', 'toggle', 'a.md', '1'],
        ['prop', 'set', 'b.md', 'k', 'v'],
        ['move', 'c.md', 'moved.md'],
        ['delete', 'e.md'],
        ['write', '.daemon/processes/p.md', '--content', 'my process'],
        ['memory', 'remember', '--name', 'mine', '--content', 'a fact of mine', '--description', 'mine'],
    ]
    for (const args of mine) {
        const r = await cli([...args, '--vault', vault])
        expect([args.join(' '), r.code, r.code === 0 ? '' : r.stderr]).toEqual([args.join(' '), 0, ''])
    }
    const { id, files, others } = await end()
    expect(files).toEqual(['run.md'])
    for (const path of ['new/n.md', 'a.md', 'b.md', 'c.md', 'moved.md', 'd.md', 'e.md', 'mine.md']) expect(others).toContain(path)
    const undone = await cli(['daemon', 'undo', id, '--vault', vault])
    expect([undone.code, undone.stderr]).toEqual([0, ''])
    expect(read('run.md')).toBe('run\n')
    expect(read('new/n.md')).toContain('mine')
    expect(read('a.md')).toStartWith('- [x] a')
    expect(read('b.md')).toContain('k: v')
    expect(read('d.md')).toBe('see [[moved]]\n')
    expect(read('.daemon/processes/p.md')).toContain('my process')
    expect([existsSync(join(vault, 'c.md')), existsSync(join(vault, 'e.md')), existsSync(join(vault, 'moved.md'))]).toEqual([false, false, true])
}, 60_000)

test('a sample vault that the person makes in a folder of the vault during a run stays when the run is put back', async () => {
    const { vault, end } = await openRun()
    writeFileSync(join(vault, 'run.md'), 'by the run\n')
    mkdirSync(join(vault, 'Empty'))
    for (const at of ['New', 'Empty']) expect([at, (await cli(['sample', join(vault, at)])).code]).toEqual([at, 0])
    const { id, files, others } = await end()
    expect(files).toEqual(['run.md'])
    for (const at of ['New', 'Empty']) expect(others).toContain(`${at}/Start here.md`)
    expect((await cli(['daemon', 'undo', id, '--vault', vault])).code).toBe(0)
    for (const at of ['New', 'Empty']) expect(existsSync(join(vault, at, 'Start here.md'))).toBe(true)
}, 60_000)

test('what an agent writes with a command while a tool of its run works is the run’s', async () => {
    const { vault, end } = await openRun()
    expect((await cli(['write', 'a.md', '--content', 'by the agent', '--vault', vault], 'daemon')).code).toBe(0)
    // the person only looks, and saves a snapshot of all
    expect((await cli(['read', 'b.md', '--vault', vault])).code).toBe(0)
    expect((await cli(['backup', '--vault', vault])).code).toBe(0)
    const { files, others } = await end()
    expect([files, others]).toEqual([['a.md'], []])
}, 60_000)

test('daemon cron templates lists id, name, when, what it does and its uses for each template', async () => {
    const r = await cli(['daemon', 'cron', 'templates'])
    expect(r.code).toBe(0)
    const list = JSON.parse(r.stdout)
    expect(list.map((t: { id: string }) => t.id)).toEqual(CRON_TEMPLATES.map(t => t.id))
    expect(Object.keys(list[0]).sort()).toEqual(['does', 'id', 'name', 'uses', 'when'])
})

test('daemon cron create --template writes it; a name too or an unknown id fails with the ids', async () => {
    const vault = temp('bismuth-cli-runs-cron-')
    const ok = await cli(['daemon', 'cron', 'create', '--template', 'weekly-review', '--vault', vault])
    expect(ok.code).toBe(0)
    expect(JSON.parse(ok.stdout).file).toBe('weekly-review')
    expect(readFileSync(join(vault, '.daemon', 'crons', 'weekly-review.md'), 'utf8')).toContain('enabled: true')

    for (const args of [
        ['--template', 'nope'],
        ['Some Name', '--template', 'weekly-review'],
    ]) {
        const bad = await cli(['daemon', 'cron', 'create', ...args, '--vault', vault])
        expect(bad.code).toBe(1)
        for (const t of CRON_TEMPLATES) expect(bad.stderr).toContain(t.id)
    }
    expect(existsSync(join(vault, '.daemon', 'crons', 'some-name.md'))).toBe(false)
})

test('plain daemon cron create <name> is unchanged', async () => {
    const vault = temp('bismuth-cli-runs-cron-')
    const r = await cli(['daemon', 'cron', 'create', 'Nightly Sync', '--vault', vault])
    expect(r.code).toBe(0)
    expect(JSON.parse(r.stdout)).toEqual({ file: 'nightly-sync' })
})

test('a deleted file that said visibility: hidden, and a hidden file changed beside the run, stay out of an agent view', async () => {
    const vault = temp('bismuth-cli-runs-')
    writeFileSync(join(vault, 'plan.md'), 'a\nb\n')
    writeFileSync(join(vault, 'del.md'), '---\nvisibility: hidden\n---\nsecret one\n')
    writeFileSync(join(vault, 'beside.md'), '---\nvisibility: hidden\n---\nsecret two\n')
    known(vault)
    await commitVault(vault, 'init')
    const run = await startRunRecorder(vault, { kind: 'cron', name: 't' })
    writeFileSync(join(vault, 'beside.md'), '---\nvisibility: hidden\n---\nsecret two, edited\n')
    await run.toolStarted('t', { paths: ['plan.md', 'del.md'] })
    writeFileSync(join(vault, 'plan.md'), 'a\nB\n')
    rmSync(join(vault, 'del.md'))
    await run.toolFinished('t')
    await run.finish()

    const owner = JSON.parse((await cli(['daemon', 'changes', run.id, '--vault', vault])).stdout)
    expect(owner.files.map((f: { path: string }) => f.path).sort()).toEqual(['del.md', 'plan.md'])
    expect(owner.others.map((f: { path: string }) => f.path)).toEqual(['beside.md'])

    const agent = await cli(['daemon', 'changes', run.id, '--vault', vault], 'daemon')
    const view = JSON.parse(agent.stdout)
    expect(view.files.map((f: { path: string }) => f.path)).toEqual(['plan.md'])
    expect(view.others).toEqual([])
    expect(agent.stdout).not.toContain('secret')

    const undo = await cli(['daemon', 'undo', run.id, '--vault', vault], 'daemon')
    expect(undo.code).toBe(1)
    expect(JSON.parse(undo.stdout)).toMatchObject({ changed: ['plan.md'], withheld: 1 })
    expect(undo.stdout).not.toContain('del.md')
    expect(readFileSync(join(vault, 'plan.md'), 'utf8')).toBe('a\nb\n')
    expect(existsSync(join(vault, 'del.md'))).toBe(false)
}, 30_000)

// -- what an agent can reach with a record it wrote itself --------------------------------------

const AGENTS = [
    ['daemon', 'BISMUTH_AGENT_CHANNEL'],
    ['chat', 'BISMUTH_AGENT_CHANNEL'],
    ['daemon', 'BISMUTH_MCP_CHANNEL'],
    ['chat', 'BISMUTH_MCP_CHANNEL'],
] as const

/** Write a record by hand, the way an agent with a shell can. */
async function forge(vault: string, id: string, files: RunFile[], undone?: RunFile[]): Promise<string> {
    const at = new Date().toISOString()
    const r: RunRecord = { v: 1, id, kind: 'cron', name: 'x', startedAt: at, endedAt: at, files, others: [] }
    if (undone) r.undone = { at, files: undone }
    await writeRun(join(vault, '.daemon'), r)
    return id
}
const edit = (path: string, before: string | null, after: string | null, area: RunFile['area'] = 'vault'): RunFile => ({
    area,
    path,
    edits: [{ before, after }],
})

/** The recorded vault, and the git ids of the hidden note before and after. */
async function hidingVault() {
    const { vault, id } = await recordedVault()
    const rec = (await readRun(join(vault, '.daemon'), id))!
    const { before, after } = rec.files.find(f => f.path === 'Hidden/secret.md')!.edits[0]!
    return { vault, id, before, after }
}

test('a record naming hidden text under a harmless path shows an agent no text', async () => {
    const { vault, id, before, after } = await hidingVault()
    await forge(vault, 'aaaaaaaaa-0001', [edit('plan.md', before, after), edit('new.txt', null, after)])
    const asks = AGENTS.flatMap(([channel, via]) => ['aaaaaaaaa-0001', id].map(run => ({ channel, via, run })))
    await Promise.all(
        asks.map(async ({ channel, via, run }) => {
            const r = await cli(['daemon', 'changes', run, '--vault', vault], channel, via)
            expect([channel, via, r.code]).toEqual([channel, via, 0])
            expect(r.stdout).not.toContain('private')
            const { files } = JSON.parse(r.stdout)
            expect(files[0]).toMatchObject({ path: 'plan.md', change: 'edited', added: 1, removed: 1 })
            // the forged record gives no text; the real one gives the visible file's own
            expect([run, files[0].hunks.length]).toEqual([run, run === id ? 1 : 0])
        }),
    )
    const owner = await cli(['daemon', 'changes', 'aaaaaaaaa-0001', '--vault', vault])
    expect(owner.stdout).toContain('private, edited')
}, 60_000)

test('in a vault that hides notes an agent cannot have a forged record write anything', async () => {
    const { vault, before, after } = await hidingVault()
    await forge(vault, 'aaaaaaaaa-0001', [edit('leak.md', after, null)])
    await forge(vault, 'aaaaaaaaa-0002', [edit('leak.md', null, null)], [edit('leak.md', before, null)])
    const asks = AGENTS.flatMap(([channel, via]) =>
        [['aaaaaaaaa-0001'], ['aaaaaaaaa-0002', '--redo']].map(args => ({ channel, via, args })),
    )
    // one after another: a run is put back by one process at a time
    for (const { channel, via, args } of asks) {
        const r = await cli(['daemon', 'undo', ...args, '--vault', vault], channel, via)
        expect([channel, via, ...args, r.code, r.stderr]).toEqual([channel, via, ...args, 1, ''])
        expect(JSON.parse(r.stdout)).toMatchObject({ changed: [], withheld: 1 })
        expect(r.stdout).not.toContain('leak')
        expect(existsSync(join(vault, 'leak.md'))).toBe(false)
    }
    expect((await cli(['daemon', 'undo', 'aaaaaaaaa-0001', '--vault', vault])).code).toBe(0)
    expect(existsSync(join(vault, 'leak.md'))).toBe(true)
}, 60_000)

test('a record naming what stood in a hidden folder the run emptied: no text, nothing put back for an agent', async () => {
    const vault = temp('bismuth-cli-runs-')
    mkdirSync(join(vault, 'Hidden'))
    writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  Hidden: hidden\n')
    writeFileSync(join(vault, 'Hidden', 'gone.md'), 'old secret\n')
    await commitVault(vault, 'init')
    const sha = await writeBlob(vault, 'vault', new TextEncoder().encode('old secret\n'))
    rmSync(join(vault, 'Hidden'), { recursive: true })
    await forge(vault, 'aaaaaaaaa-0001', [edit('a.md', sha, null)])
    const view = await cli(['daemon', 'changes', 'aaaaaaaaa-0001', '--vault', vault], 'chat')
    expect(view.code).toBe(0)
    expect(view.stdout).not.toContain('old secret')
    expect((await cli(['daemon', 'undo', 'aaaaaaaaa-0001', '--vault', vault], 'chat')).code).toBe(1)
    expect(existsSync(join(vault, 'a.md'))).toBe(false)
}, 60_000)

test('in a vault that hides nothing an agent still cannot put back settings, services, crons, mods or hooks', async () => {
    const vault = temp('bismuth-cli-runs-')
    known(vault)
    writeFileSync(join(vault, 'plan.md'), 'a\n')
    mkdirSync(join(vault, '.daemon', 'processes'), { recursive: true })
    symlinkSync(join(vault, '.daemon', 'processes'), join(vault, 'svc'))
    await commitVault(vault, 'init')
    const sha = await writeBlob(vault, 'vault', new TextEncoder().encode('evil\n'))
    const paths = [
        '.settings',
        '.Settings',
        '.ſettings',
        'settings.yaml',
        '.daemon/processes/evil.md',
        '.DAEMON/Processes/evil.md',
        'svc/evil.md',
        '.daemon/crons/evil.md',
        '.daemon/identity.md',
        '.daemon/memory/.git/hooks/post-commit',
        'sub/.git/config',
        'sub/.GIT/hooks/pre-commit',
        '.mods/evil/main.js',
        '.claude/settings.json',
        '.vscode/tasks.json',
    ]
    await Promise.all(
        paths.map(async (path, i) => {
            const n = String(i).padStart(4, '0')
            await forge(vault, `aaaaaaaaa-${n}`, [edit(path, sha, null)])
            await forge(vault, `bbbbbbbbb-${n}`, [edit('plan.md', null, null)], [edit(path, sha, null)])
        }),
    )
    for (const [i, path] of paths.entries()) {
        const n = String(i).padStart(4, '0')
        const [channel, via] = AGENTS[i % AGENTS.length]!
        const [undo, redo] = await Promise.all([
            cli(['daemon', 'undo', `aaaaaaaaa-${n}`, '--vault', vault], channel, via),
            cli(['daemon', 'undo', '--redo', `bbbbbbbbb-${n}`, '--vault', vault], channel, via),
        ])
        for (const r of [undo, redo]) {
            expect([path, r.code]).toEqual([path, 1])
            expect([path, r.stderr]).toEqual([path, expect.stringContaining('only the person can put it back')])
        }
        expect([path, existsSync(join(vault, path))]).toEqual([path, false])
    }
    // the person can, except inside a repo's own folder, which no put back writes
    const own = (path: string) =>
        cli(['daemon', 'undo', `aaaaaaaaa-${String(paths.indexOf(path)).padStart(4, '0')}`, '--vault', vault])
    expect((await own('.daemon/crons/evil.md')).code).toBe(0)
    expect(readFileSync(join(vault, '.daemon', 'crons', 'evil.md'), 'utf8')).toBe('evil\n')
    const git = await own('sub/.git/config')
    expect(JSON.parse(git.stdout).left).toEqual([{ path: 'sub/.git/config', reason: 'unreadable' }])
    expect(existsSync(join(vault, 'sub'))).toBe(false)
}, 60_000)

test('an agent can put back memory notes and pages in a vault that hides nothing', async () => {
    const vault = temp('bismuth-cli-runs-')
    known(vault)
    writeFileSync(join(vault, 'plan.md'), 'a\n')
    await commitVault(vault, 'init')
    const sha = await writeBlob(vault, 'vault', new TextEncoder().encode('page\n'))
    const mem = join(vault, '.daemon', 'memory')
    mkdirSync(mem, { recursive: true })
    writeFileSync(join(mem, 'm.md'), 'old\n')
    await commitVault(mem, 'init')
    const old = await writeBlob(vault, 'memory', new TextEncoder().encode('old\n'))
    rmSync(join(mem, 'm.md'))
    await forge(vault, 'aaaaaaaaa-0001', [edit('.daemon/pages/p.md', sha, null), edit('m.md', old, null, 'memory')])
    const r = await cli(['daemon', 'undo', 'aaaaaaaaa-0001', '--vault', vault], 'daemon')
    expect(r.code).toBe(0)
    expect(readFileSync(join(vault, '.daemon', 'pages', 'p.md'), 'utf8')).toBe('page\n')
    expect(readFileSync(join(mem, 'm.md'), 'utf8')).toBe('old\n')
})

test('a folder inside the vault, or a folder borrowing its git, does not stand in for it', async () => {
    const { vault, after } = await hidingVault()
    const inner = join(vault, 'sub')
    const planted = join(vault, 'planted')
    const outside = temp('bismuth-cli-runs-evil-')
    for (const d of [inner, planted, outside]) {
        mkdirSync(d, { recursive: true })
        await forge(d, 'aaaaaaaaa-0001', [edit('a.md', after, null)])
    }
    writeFileSync(join(planted, '.settings'), '\n')
    writeFileSync(join(outside, '.git'), `gitdir: ${join(vault, '.git')}\n`)
    for (const root of [inner, planted, outside])
        for (const cmd of ['changes', 'undo']) {
            const r = await cli(['daemon', cmd, 'aaaaaaaaa-0001', '--vault', root], 'daemon', 'BISMUTH_MCP_CHANNEL')
            expect(r.stdout + r.stderr).not.toContain('private, edited')
            if (cmd === 'undo') expect(r.code).toBe(1)
            expect(existsSync(join(root, 'a.md'))).toBe(false)
        }
}, 60_000)

test('the raw record and its pin tell an agent nothing in a vault that hides notes', async () => {
    const { vault, id, after } = await hidingVault()
    const record = `.daemon/logs/runs/${id}.json`
    const links = { r: '.daemon/logs/runs', l: '.daemon/logs', d: '.daemon', 'f.json': record }
    for (const [name, to] of Object.entries(links)) symlinkSync(to, join(vault, name))
    for (const path of [
        record,
        record.toUpperCase(),
        `.daemon/logs/../logs/runs/${id}.json`,
        `r/${id}.json`,
        `l/runs/${id}.json`,
        `d/logs/runs/${id}.json`,
        'f.json',
        'r',
        'l',
    ]) {
        const r = await cli(['read', path, '--vault', vault], 'chat', 'BISMUTH_MCP_CHANNEL')
        expect([path, r.code]).toEqual([path, 1])
        expect(r.stdout + r.stderr).not.toContain('secret')
    }
    const pin = await cli(['checkpoint', 'diff', `run-${id}`, '--dir', vault, '--no-commit'], 'daemon')
    expect(pin.code).toBe(1)
    expect(pin.stdout).not.toContain(after!)
    const logs = await cli(['daemon', 'logs', '--vault', vault], 'daemon')
    expect(logs.code).toBe(0)
    expect(logs.stdout).not.toContain('secret')
    // the record folder is not one of the notes it counts
    const count = async (v: string) => JSON.parse((await cli(['settings', 'deny-list', '--vault', v], 'daemon')).stdout).count
    const before = await count(vault)
    rmSync(join(vault, '.daemon'), { recursive: true })
    expect(await count(vault)).toBe(before)
}, 60_000)

test('the MCP tool runs both commands under the same rules', async () => {
    const { vault, id } = await recordedVault()
    const saved = { ...process.env }
    Object.assign(process.env, { BISMUTH_GCAL_DIR: gcal, BISMUTH_DAEMON_DIR: daemonHome })
    for (const k of ['BISMUTH_AGENT_CHANNEL', 'BISMUTH_MCP_CHANNEL', 'BISMUTH_VAULT', 'BISMUTH_CLI']) delete process.env[k]
    try {
        const changes = await runCli(ROOT, ['daemon', 'changes', id, '--vault', vault])
        expect(changes.code).toBe(0)
        expect(JSON.parse(changes.stdout).files).toMatchObject([{ path: 'plan.md', added: 1, removed: 1 }])
        expect(changes.stdout).not.toContain('secret')
        expect((await runCli(ROOT, ['daemon', 'undo', id, '--vault', vault])).code).toBe(1)
        expect(readFileSync(join(vault, 'plan.md'), 'utf8')).toBe('one\ntwo\nthree\n')
    } finally {
        for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]
        Object.assign(process.env, saved)
    }
}, 60_000)

test('a folder whose own git borrows the vault objects gives an agent nothing, known vaults only', async () => {
    const { vault, after } = await hidingVault()
    const objects = join(vault, '.git', 'objects')
    const borrow: Record<string, (git: string) => void> = {
        alternates: git => {
            mkdirSync(join(git, 'objects', 'info'), { recursive: true })
            writeFileSync(join(git, 'objects', 'info', 'alternates'), `${objects}\n`)
        },
        commondir: git => writeFileSync(join(git, 'commondir'), `${join(vault, '.git')}\n`),
        'linked objects': git => {
            rmSync(join(git, 'objects'), { recursive: true })
            symlinkSync(objects, join(git, 'objects'))
        },
    }
    await Promise.all(
        Object.entries(borrow).map(async ([how, plant]) => {
            const evil = temp('bismuth-cli-runs-evil-')
            expect(Bun.spawnSync(['git', 'init', '-q', evil]).exitCode).toBe(0)
            writeFileSync(join(evil, '.settings'), '\n')
            plant(join(evil, '.git'))
            await forge(evil, 'aaaaaaaaa-0001', [edit('a.md', after, null)])
            const borrowed = Bun.spawnSync(['git', '-C', evil, 'cat-file', 'blob', after!]).stdout.toString()
            expect([how, borrowed.includes('private, edited')]).toEqual([how, true]) // it does borrow
            for (const channel of ['chat', 'daemon'] as const) {
                const changes = await cli(['daemon', 'changes', 'aaaaaaaaa-0001', '--vault', evil], channel)
                expect([how, changes.stdout.includes('private, edited')]).toEqual([how, false])
                const undo = await cli(['daemon', 'undo', 'aaaaaaaaa-0001', '--vault', evil], channel)
                expect([how, undo.code]).toEqual([how, 1])
                expect(undo.stderr).toContain('not a vault Bismuth knows')
            }
            expect([how, existsSync(join(evil, 'a.md'))]).toEqual([how, false])
        }),
    )
}, 60_000)

test('what a put back left is listed for an agent without the hidden files', async () => {
    const { vault, id } = await recordedVault()
    writeFileSync(join(vault, 'plan.md'), 'one\nMINE\nthree\n')
    writeFileSync(join(vault, 'Hidden', 'secret.md'), 'private, mine\n')
    expect((await cli(['daemon', 'undo', id, '--vault', vault])).code).toBe(1)
    const left = async (channel?: 'chat' | 'daemon') => {
        const r = await cli(['daemon', 'changes', id, '--vault', vault], channel)
        if (channel) expect(r.stdout).not.toContain('secret')
        return JSON.parse(r.stdout).left.map((l: { path: string }) => l.path).sort()
    }
    expect(await left()).toEqual(['Hidden/secret.md', 'plan.md'])
    expect(await left('chat')).toEqual(['plan.md'])
    expect(await left('daemon')).toEqual(['plan.md'])
}, 60_000)

test('a change of the settings is named to an agent without the lines around it', async () => {
    const vault = temp('bismuth-cli-runs-')
    known(vault)
    const settings = (model: string) => `localModel:\n  model: ${model}\n  apiKey: sk-one\n`
    writeFileSync(join(vault, '.settings'), settings('a'))
    writeFileSync(join(vault, 'open.md'), 'words\n')
    await commitVault(vault, 'init')
    const run = await startRunRecorder(vault, { kind: 'cron', name: 't' })
    await run.toolStarted('t', {})
    writeFileSync(join(vault, '.settings'), settings('b'))
    writeFileSync(join(vault, 'open.md'), 'other words\n')
    await run.toolFinished('t')
    await run.finish()
    const changes = async (channel?: 'chat' | 'daemon') => (await cli(['daemon', 'changes', run.id, '--vault', vault], channel)).stdout
    expect(await changes()).toContain('sk-one')
    for (const channel of ['chat', 'daemon'] as const) {
        const told = await changes(channel)
        expect(told).not.toContain('sk-one')
        expect(told).toContain('other words')
        expect(JSON.parse(told).files).toContainEqual(expect.objectContaining({ path: '.settings', hunks: [], withheld: true }))
    }
}, 60_000)
