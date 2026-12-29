// Which changes a daemon run may call its own, and what it says when it cannot tell: every spelling
// of a path, what a save in the app carries along, writes of the server outside a request, two runs
// at once, links, and the ways a snapshot can fail. A person's change claimed here is undone later.
import { afterEach, expect, test } from 'bun:test'
import {
    chmodSync,
    existsSync,
    mkdirSync,
    readFileSync,
    readdirSync,
    realpathSync,
    renameSync,
    rmSync,
    statSync,
    symlinkSync,
    unlinkSync,
    utimesSync,
    writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { tempDir } from './helpers'
import { personalGit, restoreGit } from './support/personalGit'
import { commitVault, openTreeSnapshots, snapshotTree } from '../src/backup'
import { companionPathFor, inkSidecarFor } from '../src/fileKinds'
import { archivePage, listDaemonPages } from '../src/daemonPages'
import { deleteEntry, moveEntry } from '../src/files'
import { describeImage, imageDescribeDeps } from '../src/imageDescribe'
import { createMutatingHandler } from '../src/server/mutatingHandler'
import { startRunRecorder } from '../src/daemonRuns/recorder'
import { gitRaw, readBlob, readRun } from '../src/daemonRuns/store'
import {
    beginLongUserWrite,
    beginUserWrite,
    notePutBack,
    noteToolWindow,
    noteUserWrite,
    openUserWrites,
    normalizeWritePath,
    othersWroteBetween,
    recordingActive,
    recordingEnded,
    recordingStarted,
    sidecarsOf,
    userWritesBetween,
    vaultSpellings,
    writtenCovers,
} from '../src/daemonRuns/userWrites'
import { tmpPath } from '../src/atomicWrite'
import { bismuthHome, vaultCacheKey } from '../src/bismuthHome'
import type { RunRecord } from '../src/daemonRuns/types'
import { useSpawnBudget } from './spawnBudget'

/** The files of notes in the state folder. */
const notesLeft = (vault: string) => {
    const dir = join(vault, '.daemon', 'state')
    return existsSync(dir) ? readdirSync(dir).filter(n => n.startsWith('user-writes')) : []
}

/** The marker of a run on this computer. */
const keptMarker = (vault: string, id: string) => bismuthHome('user-writes', vaultCacheKey(realpathSync(vault)), 'recording', id)

afterEach(restoreGit)

// Every test here runs real git: 2.4 s idle at most, slower when the Mac is shared, so Bun's 5 s
// default fails tests that work.
useSpawnBudget()

const NFC = 'café.md'
const NFD = 'café.md'
const dec = new TextDecoder()

function put(root: string, rel: string, data: string | Uint8Array): void {
    mkdirSync(join(root, rel, '..'), { recursive: true })
    writeFileSync(join(root, rel), data)
}

async function vaultWith(files: Record<string, string>): Promise<string> {
    const vault = tempDir('bismuth-claims-')
    for (const [rel, text] of Object.entries(files)) put(vault, rel, text)
    await commitVault(vault, 'init')
    return vault
}

const start = (vault: string, name = 'x', gitLimitMs?: number) =>
    startRunRecorder(vault, { kind: 'cron', name, gitLimitMs })

const names = (files: RunRecord['files']) => files.map(f => f.path.normalize('NFC')).sort()

async function recordOf(vault: string, id: string): Promise<RunRecord> {
    const r = await readRun(join(vault, '.daemon'), id)
    if (!r) throw new Error('no record')
    return r
}

/** Run `work` inside one open shell call and return the finished record. */
async function duringShell(vault: string, work: () => void | Promise<void>): Promise<RunRecord> {
    const run = await start(vault)
    await run.toolStarted('sh', {})
    await work()
    await run.toolFinished('sh')
    await run.finish()
    return recordOf(vault, run.id)
}

/** A save in the app: noted around the write. */
async function saved(vault: string, paths: string[], write: () => unknown): Promise<void> {
    const end = beginUserWrite(vault, paths)
    if (!end) throw new Error('nothing is recording')
    await write()
    end()
}

const probe = tempDir('bismuth-claims-')
put(probe, 'a', '')
/** The disk takes `A` and `a` for one file. */
const foldsCase = existsSync(join(probe, 'A'))
/** No mode shuts a file here: root reads every file, and Windows has no mode bits. */
const readsAll = process.getuid?.() === 0 || process.platform === 'win32'

// ── Every spelling of a path ─────────────────────────────────────────────────────────────────

test('C1: a save noted with a decomposed accent is the person s', async () => {
    const vault = await vaultWith({ [NFD]: 'old', 'd.md': 'd0' })
    for (const spelled of [NFD, NFC]) {
        const r = await duringShell(vault, async () => {
            put(vault, 'd.md', `shell ${spelled.length}`)
            await saved(vault, [spelled], () => put(vault, NFD, `MY WORDS ${spelled.length}`))
        })
        expect(names(r.files)).toEqual(['d.md'])
        expect(names(r.others)).toEqual([NFC])
    }
})

test.skipIf(!foldsCase)('C1: a save to a note renamed by case only is the person s', async () => {
    const vault = await vaultWith({ 'draft.md': 'old' })
    renameSync(join(vault, 'draft.md'), join(vault, 'Draft.md')) // git keeps `draft.md`
    const r = await duringShell(vault, () =>
        saved(vault, ['Draft.md'], () => put(vault, 'Draft.md', 'MY WORDS')),
    )
    expect(r.files).toEqual([])
    expect(names(r.others)).toEqual(['draft.md'])
})

test('C1: a file tool given another spelling still claims its own edit', async () => {
    const vault = await vaultWith({ [NFD]: 'old', 'draft.md': 'old', 'dir/in.md': 'old', 'b.md': 'b0' })
    symlinkSync('dir', join(vault, 'link'))
    await commitVault(vault, 'link')
    if (foldsCase) renameSync(join(vault, 'draft.md'), join(vault, 'Draft.md'))
    const run = await start(vault)
    const draft = foldsCase ? 'Draft.md' : 'draft.md'
    let n = 0
    for (const p of [NFD, draft, 'link/in.md']) {
        await run.toolStarted(`t${++n}`, { paths: [join(vault, p)] })
        put(vault, p, 'the daemon wrote this')
        put(vault, 'b.md', `b${n}`) // not this call's
        await run.toolFinished(`t${n}`)
    }
    await run.finish()
    const r = await recordOf(vault, run.id)
    expect(names(r.files)).toEqual([NFC, 'dir/in.md', 'draft.md'].sort())
    expect(names(r.others)).toEqual(['b.md'])
})

test('a save through a symlinked folder or note is the person s, and so is one spelled with ..', async () => {
    const vault = await vaultWith({ 'real/a.md': 'a0', 'real/b.md': 'b0', 'c.md': 'c0', 'x/y.md': 'y' })
    symlinkSync('real', join(vault, 'link'))
    symlinkSync('real/b.md', join(vault, 'alias.md'))
    symlinkSync('new.md', join(vault, 'dangling.md'))
    await commitVault(vault, 'links')
    const r = await duringShell(vault, async () => {
        await saved(vault, ['link/a.md'], () => put(vault, 'link/a.md', 'MY WORDS'))
        await saved(vault, ['alias.md'], () => put(vault, 'alias.md', 'MY WORDS'))
        await saved(vault, ['dangling.md'], () => put(vault, 'dangling.md', 'MY WORDS'))
        await saved(vault, ['x/../c.md'], () => put(vault, 'c.md', 'MY WORDS'))
    })
    expect(r.files).toEqual([])
    expect(names(r.others)).toEqual(['c.md', 'new.md', 'real/a.md', 'real/b.md'])
})

test('vaultSpellings: as given and resolved, relative to the vault, empty outside it', () => {
    const vault = tempDir('bismuth-claims-')
    const outside = tempDir('bismuth-claims-')
    put(vault, 'real/a.md', '')
    symlinkSync(join(vault, 'real'), join(vault, 'link'))
    expect(vaultSpellings(vault, join(vault, 'link/a.md')).sort()).toEqual(['link/a.md', 'real/a.md'])
    expect(vaultSpellings(vault, join(vault, 'link/new/b.md')).sort()).toEqual([
        'link/new/b.md',
        'real/new/b.md',
    ])
    expect(vaultSpellings(vault, join(realpathSync(vault), 'real/a.md'))).toEqual(['real/a.md'])
    expect(vaultSpellings(vault, vault)).toEqual([''])
    expect(vaultSpellings(vault, join(outside, 'a.md'))).toEqual([])
    // the memory folder may live somewhere else
    put(outside, 'm.md', '')
    mkdirSync(join(vault, '.daemon'))
    symlinkSync(outside, join(vault, '.daemon', 'memory'))
    expect(vaultSpellings(vault, join(outside, 'm.md'))).toEqual(['.daemon/memory/m.md'])
    expect(normalizeWritePath(`./x//${NFD}/`)).toBe(`x/${NFC}`)
    expect(normalizeWritePath('x/../a.md')).toBe('a.md')
})

test('writtenCovers: without case or accent form, and a half-written file counts as the file', () => {
    expect(writtenCovers(new Set(['Dir']), 'dir/a.md')).toBe(true)
    expect(writtenCovers(new Set([NFD]), NFC)).toBe(true)
    expect(writtenCovers(new Set(['ΟΔΟΣ.md']), 'οδος.md')).toBe(true)
    const half = tmpPath('dir/pic.png')
    expect(writtenCovers(new Set(['dir/pic.png']), half)).toBe(true)
    expect(writtenCovers(new Set(['Dir/PIC.png']), half)).toBe(true)
    expect(writtenCovers(new Set(['dir/other.png']), half)).toBe(false)
    expect(writtenCovers(new Set(['pic.png']), half)).toBe(false)
})

// ── What a save carries along, and writes outside a request ──────────────────────────────────

test('I1: moving and deleting in the app takes the sidecars and the trash with it', async () => {
    expect(sidecarsOf('n.pdf')).toEqual([inkSidecarFor('n.pdf'), companionPathFor('n.pdf')])
    const vault = await vaultWith({
        'n.pdf': 'pdf',
        'n.pdf.md': 'my tags',
        'n.pdf.draw': 'my ink',
        'd.md': 'mine',
        's.md': 's0',
    })
    const r = await duringShell(vault, async () => {
        await saved(vault, ['n.pdf', 'f/n.pdf'], () => moveEntry(vault, 'n.pdf', 'f/n.pdf'))
        await saved(vault, ['d.md'], () => deleteEntry(vault, 'd.md'))
        put(vault, 's.md', 's1')
    })
    expect(names(r.files)).toEqual(['s.md'])
    expect(names(r.others).map(p => p.replace(/\d{10,}/, 'N'))).toEqual(
        [
            '.trash/N-d.md',
            'd.md',
            'f/n.pdf',
            'f/n.pdf.draw',
            'f/n.pdf.md',
            'n.pdf',
            'n.pdf.draw',
            'n.pdf.md',
        ].sort(),
    )
})

test('a long write noted before any run recorded is seen by one that starts in the middle', async () => {
    const vault = await vaultWith({ 'cal.md': 'c0', 'note.md': 'n0' })
    const end = beginLongUserWrite(vault, ['cal.md'])
    expect(existsSync(join(vault, '.daemon', 'state'))).toBe(false) // nothing is listening yet
    for (const round of [1, 2]) {
        // the second run starts after the first one took the notes away with it
        const run = await start(vault)
        await Bun.sleep(600)
        await run.toolStarted('sh', {})
        put(vault, 'cal.md', `c${round}`)
        put(vault, 'note.md', `n${round}`)
        await run.toolFinished('sh')
        await run.finish()
        const r = await recordOf(vault, run.id)
        expect(names(r.files)).toEqual(['note.md'])
        expect(names(r.others)).toEqual(['cal.md'])
    }
    end()
    expect(notesLeft(vault)).toEqual([])
})

test('createMutatingHandler: a request still going when a run starts recording is noted', async () => {
    let recording = false
    let open = 0
    const handler = createMutatingHandler({
        markSelfWritten: () => {},
        rearmSelfWritten: () => {},
        unmarkSelfWritten: () => {},
        invalidate: async () => {},
        userWrite: () => {
            if (!recording) return undefined
            open++
            return () => {
                open--
            }
        },
    })(
        async () => {
            recording = true
            await Bun.sleep(600)
            expect(open).toBe(1)
            return new Response('ok')
        },
        b => b.path,
    )
    const req = new Request('http://x/y', { method: 'POST', body: JSON.stringify({ path: 'a.md' }) })
    expect((await handler(req, new URL('http://x/y'), {} as never)).status).toBe(200)
    expect(open).toBe(0)
})

test('a body whose paths are not paths is noted as anything, and does not throw', () => {
    const vault = tempDir('bismuth-claims-')
    recordingStarted(vault, 'r1')
    noteUserWrite(vault, ['a.md', undefined as never])
    expect(userWritesBetween(vault, 0, Date.now()).has('')).toBe(true)
    recordingEnded(vault, 'r1')
})

test('I2: a description the server writes is not the run s; one the run asked for by command is', async () => {
    const original = { ...imageDescribeDeps }
    const vault = await vaultWith({ 'a.md': 'a' })
    put(vault, 'board.png', Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'))
    await commitVault(vault, 'image')
    try {
        imageDescribeDeps.describe = async () => 'a whiteboard'
        imageDescribeDeps.marks = { mark: () => {}, rearm: () => {}, unmark: () => {} }
        const server = await duringShell(vault, async () => {
            await describeImage(vault, 'board.png')
        })
        expect(server.files).toEqual([])
        expect(names(server.others)).toEqual(['board.png.md'])
        imageDescribeDeps.marks = null
        imageDescribeDeps.describe = async () => 'another whiteboard'
        const command = await duringShell(vault, async () => {
            await describeImage(vault, 'board.png', { force: true })
        })
        expect(names(command.files)).toEqual(['board.png.md'])
    } finally {
        Object.assign(imageDescribeDeps, original)
    }
})

test('I2: sweeping finished pages and archiving one is not the run s doing', async () => {
    const page = '---\ntype: daemon-page\ntitle: t\n---\n\nbody\n'
    const vault = await vaultWith({ '.daemon/pages/old.md': page, '.daemon/pages/mine.md': page })
    put(
        vault,
        '.daemon/pages/.state/old.json',
        JSON.stringify({ status: 'done', completedAt: '2020-01-01T00:00:00.000Z' }),
    )
    const r = await duringShell(vault, () => {
        expect(listDaemonPages(vault, 7).map(p => p.slug)).toEqual(['mine'])
        archivePage(vault, '.daemon/pages/mine.md')
    })
    expect(r.files).toEqual([])
    expect(names(r.others)).toEqual(['.daemon/pages/mine.md', '.daemon/pages/old.md'])
})

// ── Two runs at once ─────────────────────────────────────────────────────────────────────────

test('two runs: a file tool beats the other run s shell call; what only the shell wrote stays its own', async () => {
    const vault = await vaultWith({ 'a.md': 'a0', 'b.md': 'b0', 'c.md': 'c0' })
    const shell = await start(vault, 'shell')
    const editor = await start(vault, 'editor')
    await shell.toolStarted('sh', {})
    await editor.toolStarted('e', { paths: [join(vault, 'a.md')] })
    put(vault, 'a.md', 'the editor run')
    put(vault, 'b.md', 'the shell run')
    await editor.toolFinished('e')
    put(vault, 'c.md', 'codex, seen only once done')
    await editor.toolFinished('late', { paths: ['c.md'] })
    await shell.toolFinished('sh')
    await Promise.all([shell.finish(), editor.finish()])
    const s = await recordOf(vault, shell.id)
    const e = await recordOf(vault, editor.id)
    expect(names(s.files)).toEqual(['b.md'])
    expect(names(s.others)).toEqual(['a.md', 'c.md'])
    expect(names(e.files)).toEqual(['a.md', 'c.md'])
    expect(names(e.others)).toEqual(['b.md'])
})

test('othersWroteBetween: not one s own window, nor one that has closed; a tool covers no sidecars', async () => {
    const vault = tempDir('bismuth-claims-')
    recordingStarted(vault, 'r1')
    recordingStarted(vault, 'r2')
    const end = noteToolWindow(vault, 'r1', ['n.pdf'])
    const now = () => Date.now()
    expect(othersWroteBetween(vault, 'r1', 0, now())('n.pdf')).toBe(false)
    expect(othersWroteBetween(vault, 'r2', 0, now())('n.pdf')).toBe(true)
    expect(othersWroteBetween(vault, 'r2', 0, now())('n.pdf.md')).toBe(false)
    expect(userWritesBetween(vault, 0, now()).size).toBe(0) // not a person's write
    end()
    await Bun.sleep(10)
    expect(othersWroteBetween(vault, 'r2', now(), now())('n.pdf')).toBe(false)
    recordingEnded(vault, 'r1')
    recordingEnded(vault, 'r2')
})

test('a marker counts while the process that wrote it lives, even past a night asleep', () => {
    const vault = tempDir('bismuth-claims-')
    recordingStarted(vault, 'r1')
    const marker = join(vault, '.daemon', 'state', 'recording', 'r1')
    const night = new Date(Date.now() - 14 * 3_600_000)
    utimesSync(marker, night, night)
    expect(recordingActive(vault, 'r1')).toBe(true)
    const gone = Bun.spawnSync(['true']).pid
    for (const at of [marker, keptMarker(vault, 'r1')]) writeFileSync(at, `${Date.now()} ${gone}`)
    expect(recordingActive(vault, 'r1')).toBe(false)
    expect(beginUserWrite(vault, ['a.md'])).toBeUndefined()
})

// ── Links ────────────────────────────────────────────────────────────────────────────────────

test('I6: a symlink deleted, made, or swapped with a file is never in files', async () => {
    const vault = await vaultWith({ 'real.md': 'r', 'file.md': 'text' })
    symlinkSync('real.md', join(vault, 'alias.md'))
    symlinkSync('real.md', join(vault, 'swap.md'))
    await commitVault(vault, 'links')
    const r = await duringShell(vault, () => {
        unlinkSync(join(vault, 'alias.md'))
        unlinkSync(join(vault, 'swap.md'))
        put(vault, 'swap.md', 'a file now')
        unlinkSync(join(vault, 'file.md'))
        symlinkSync('real.md', join(vault, 'file.md'))
        symlinkSync('real.md', join(vault, 'made.md'))
        put(vault, 'real.md', 'r1')
    })
    expect(names(r.files)).toEqual(['real.md'])
    expect(names(r.others)).toEqual(['alias.md', 'file.md', 'made.md', 'swap.md'])
})

// ── Snapshots that fail ──────────────────────────────────────────────────────────────────────

test('I7: autocrlf and safecrlf on the machine change nothing in a record', async () => {
    const vault = await vaultWith({ 'a.md': 'a0' })
    await gitRaw(vault, ['config', 'core.autocrlf', 'input'])
    await gitRaw(vault, ['config', 'core.safecrlf', 'true'])
    const r = await duringShell(vault, () => put(vault, 'win.md', 'one\r\ntwo\n'))
    expect(r.unrecorded).toBeUndefined()
    expect(names(r.files)).toEqual(['win.md'])
    expect(dec.decode(await readBlob(vault, 'vault', r.files[0]!.edits[0]!.after!))).toBe('one\r\ntwo\n')
})

test.skipIf(readsAll)('I8: an unreadable file and a nested repo with no commit do not stop the rest', async () => {
    const vault = await vaultWith({ 'a.md': 'a0' })
    put(vault, 'secret.md', 's')
    chmodSync(join(vault, 'secret.md'), 0)
    put(vault, 'nested/x.md', 'x')
    await gitRaw(join(vault, 'nested'), ['init', '-q'])
    const r = await duringShell(vault, () => put(vault, 'a.md', 'a1'))
    chmodSync(join(vault, 'secret.md'), 0o600)
    expect(names(r.files)).toEqual(['a.md'])
    expect(r.unrecorded).toBeUndefined() // they were like that before the run
})

test.skipIf(readsAll)('I8: a file the run left unreadable is said, beside what was recorded', async () => {
    const vault = await vaultWith({ 'a.md': 'a0' })
    const r = await duringShell(vault, () => {
        put(vault, 'a.md', 'a1')
        put(vault, 'locked.md', 'l')
        chmodSync(join(vault, 'locked.md'), 0)
    })
    chmodSync(join(vault, 'locked.md'), 0o600)
    expect(names(r.files)).toEqual(['a.md'])
    expect(r.unrecorded).toBe('failed')
})

test.skipIf(readsAll)('a one-shot snapshot is whole or nothing; a kept one names what it left out', async () => {
    const vault = await vaultWith({ 'a.md': 'a0' })
    put(vault, 'locked.md', 'l')
    chmodSync(join(vault, 'locked.md'), 0)
    const snaps = openTreeSnapshots(vault)
    const partial = await snaps.take()
    await snaps.close()
    expect(partial!.skipped.join('\n')).toContain('locked.md')
    expect(await snapshotTree(vault)).toBeNull()
    chmodSync(join(vault, 'locked.md'), 0o600)
    expect(await snapshotTree(vault)).not.toBeNull()
})

test('a required filter that cannot run does not stop the recording', async () => {
    const vault = await vaultWith({ 'a.md': 'a0', '.gitattributes': '*.pdf filter=gone\n' })
    await gitRaw(vault, ['config', 'filter.gone.clean', 'bismuth-no-such-command'])
    await gitRaw(vault, ['config', 'filter.gone.required', 'true'])
    const r = await duringShell(vault, () => {
        put(vault, 'n.pdf', 'pdf')
        put(vault, 'a.md', 'a1')
    })
    expect(r.unrecorded).toBeUndefined()
    expect(names(r.files)).toEqual(['a.md', 'n.pdf'])
})

test('I8: a repo git cannot read is failed, not no-repo; one that breaks mid-run keeps what it had', async () => {
    const broken = await vaultWith({ 'a.md': 'a0' })
    writeFileSync(join(broken, '.git', 'config'), '[core\nnonsense')
    const r = await duringShell(broken, () => put(broken, 'a.md', 'a1'))
    expect(r.unrecorded).toBe('failed')
    expect(r.files).toEqual([])
    expect(r.endedAt).toBeDefined()

    const vault = await vaultWith({ 'a.md': 'a0', 'b.md': 'b0' })
    const run = await start(vault)
    await run.toolStarted('1', {})
    put(vault, 'a.md', 'a1')
    await run.toolFinished('1')
    const config = readFileSync(join(vault, '.git', 'config'))
    await run.toolStarted('2', {})
    put(vault, 'b.md', 'b1')
    writeFileSync(join(vault, '.git', 'config'), '[core\nnonsense')
    await run.toolFinished('2') // one failed snapshot: the next covers for it
    writeFileSync(join(vault, '.git', 'config'), config)
    await run.finish()
    const healed = await recordOf(vault, run.id)
    expect(healed.unrecorded).toBeUndefined()
    expect(names(healed.files)).toEqual(['a.md', 'b.md'])

    const again = await start(vault)
    await again.toolStarted('1', {})
    put(vault, 'a.md', 'a2')
    await again.toolFinished('1')
    rmSync(join(vault, '.git', 'HEAD'))
    put(vault, 'b.md', 'b2')
    await again.finish()
    // the record is there with what it had, and says that something is missing
    const raw = JSON.parse(
        readFileSync(join(vault, '.daemon', 'logs', 'runs', `${again.id}.json`), 'utf8'),
    ) as RunRecord
    expect(names(raw.files)).toEqual(['a.md'])
    expect(raw.unrecorded).toBe('failed')
})

test('I9: a git that hangs holds a tool call no longer than the limit, twice, then never again', async () => {
    personalGit() // a filter runs when the person's own git config names it
    const vault = await vaultWith({ 'a.md': 'a0', '.gitattributes': '*.slow filter=slow\n' })
    await gitRaw(vault, ['config', '--global', 'filter.slow.clean', 'sleep 60; cat'])
    const run = await start(vault, 'x', 2500)
    await run.toolStarted('1', {})
    put(vault, 'a.md', 'a1')
    await run.toolFinished('1')
    put(vault, 'n.slow', 'x')
    const timed = async (work: () => Promise<unknown>) => {
        const t = performance.now()
        await work()
        return performance.now() - t
    }
    expect(await timed(() => run.toolStarted('2', {}))).toBeLessThan(10_000)
    expect(await timed(() => run.toolFinished('2'))).toBeLessThan(10_000)
    expect(await timed(() => run.toolStarted('3', {}))).toBeLessThan(1000) // given up
    await run.finish()
    const r = await recordOf(vault, run.id)
    expect(names(r.files)).toEqual(['a.md'])
    expect(r.unrecorded).toBe('failed')
}, 40_000)

// ── Cost ─────────────────────────────────────────────────────────────────────────────────────

test('M6: a file no backup holds yet is hashed once for the whole recording', async () => {
    personalGit() // a filter runs when the person's own git config names it
    const vault = await vaultWith({ 'a.md': 'a0', '.gitattributes': '*.big filter=count\n' })
    const log = join(tempDir('bismuth-claims-'), 'calls')
    await gitRaw(vault, ['config', '--global', 'filter.count.clean', `echo x >> '${log}'; cat`])
    put(vault, 'n.big', 'x')
    const old = new Date(Date.now() - 60_000)
    utimesSync(join(vault, 'n.big'), old, old)
    const run = await start(vault)
    for (let i = 0; i < 4; i++) {
        await run.toolStarted(`${i}`, { paths: ['a.md'] })
        put(vault, 'a.md', `a${i + 1}`)
        await run.toolFinished(`${i}`)
    }
    await run.finish()
    expect(readFileSync(log, 'utf8').trim().split('\n')).toHaveLength(1)
    expect(names((await recordOf(vault, run.id)).files)).toEqual(['a.md'])
})

// Git misses a pruned tree only some of the time, so several vaults go through it side by side.
test('openTreeSnapshots: survives its objects being pruned, and leaves nothing behind', async () => {
    const once = async () => {
        const vault = await vaultWith({ 'a.md': 'a0' })
        put(vault, 'new.md', 'never backed up')
        const snaps = openTreeSnapshots(vault)
        const first = await snaps.take()
        await gitRaw(vault, ['prune', '--expire=now'])
        const second = await snaps.take()
        expect(second).toEqual(first)
        expect((await gitRaw(vault, ['cat-file', '-e', `${second!.tree}:new.md`])).code).toBe(0)
        const index = statSync(join(vault, '.git', 'index')).mtimeMs
        await snaps.close()
        expect(statSync(join(vault, '.git', 'index')).mtimeMs).toBe(index)
        expect(readdirSync(join(vault, '.git')).filter(n => n.endsWith('.lock'))).toEqual([])
    }
    await Promise.all(Array.from({ length: 8 }, once))
}, 20_000)

test('a hook that comes after the run finished changes nothing and leaves nothing behind', async () => {
    const vault = await vaultWith({ 'a.md': 'a0' })
    const run = await start(vault)
    await run.toolStarted('1', {})
    put(vault, 'a.md', 'a1')
    await run.finish()
    const before = await recordOf(vault, run.id)
    put(vault, 'a.md', 'a2')
    await run.toolFinished('1')
    await run.toolStarted('2', { paths: ['a.md'] })
    await run.toolFinished('3', { paths: ['a.md'] })
    expect(await recordOf(vault, run.id)).toEqual(before)
    expect(notesLeft(vault)).toEqual([])
})

test('a save is also noted in the one file a daemon of an earlier version reads', () => {
    const vault = tempDir('bismuth-claims-')
    recordingStarted(vault, 'run')
    noteUserWrite(vault, ['a.md'])
    const lines = readFileSync(join(vault, '.daemon/state/user-writes.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l))
    expect(lines.flatMap(l => l.p ?? [])).toContain('a.md')
    // and a line lost there leaves no save open for ever
    writeFileSync(join(vault, '.daemon/state/user-writes.jsonl'), `${JSON.stringify(lines[0])}\n`)
    const later = Date.now() + 60_000
    expect([...userWritesBetween(vault, later, later)]).toEqual([])
    recordingEnded(vault, 'run')
    expect(notesLeft(vault)).toEqual([])
})

test('a long save is noted again when a daemon of an earlier version starts another run', () => {
    const vault = tempDir('bismuth-claims-')
    recordingStarted(vault, 'run')
    const end = beginUserWrite(vault, ['a.md'])!
    const shared = join(vault, '.daemon/state/user-writes.jsonl')
    unlinkSync(shared) // that daemon knows this file alone
    end()
    const lines = readFileSync(shared, 'utf8').trim().split('\n').map(l => JSON.parse(l))
    expect(lines.map(l => (l.p ? 'begins' : 'ends'))).toEqual(['begins', 'ends'])
    recordingEnded(vault, 'run')
})

test.skipIf(process.platform === 'win32')('notes that cannot be read may tell of any save', () => {
    const vault = tempDir('bismuth-claims-')
    recordingStarted(vault, 'run')
    const now = Date.now()
    expect([...userWritesBetween(vault, now, now)]).toEqual([])
    const name = 'user-writes-1-0123456789ab.jsonl'
    symlinkSync(name, join(vault, '.daemon/state', name)) // leads to itself, so reading it fails for root too
    expect([...userWritesBetween(vault, now, now)]).toEqual([''])
    recordingEnded(vault, 'run')
})

test('a save during a run stays the person\'s when the shared notes are deleted, cut off or shut', () => {
    const harms: Record<string, (file: string) => void> = {
        deleted: file => unlinkSync(file),
        'cut off': file => writeFileSync(file, readFileSync(file, 'utf8').slice(0, 20)),
        shut: file => chmodSync(file, 0o444),
    }
    for (const [how, harm] of Object.entries(harms)) {
        const vault = tempDir('bismuth-claims-')
        recordingStarted(vault, 'run')
        noteUserWrite(vault, ['a.md'])
        const shared = join(vault, '.daemon/state/user-writes.jsonl')
        harm(shared)
        expect(othersWroteBetween(vault, 'run', 0, Date.now())('a.md'), how).toBe(true)
        noteUserWrite(vault, ['b.md'])
        expect(othersWroteBetween(vault, 'run', 0, Date.now())('b.md'), how).toBe(true)
        recordingEnded(vault, 'run')
        expect(notesLeft(vault), how).toEqual([])
    }
})

test('with notes gone, shorter or without their run, any change may be the person\'s for the rest of the run', () => {
    const all = (vault: string) => readdirSync(join(vault, '.daemon/state')).filter(n => n.startsWith('user-writes')).map(n => join(vault, '.daemon/state', n))
    const harms: Record<string, (vault: string) => void> = {
        gone: vault => all(vault).forEach(f => unlinkSync(f)),
        'as long, with something else in them': vault => all(vault).forEach(f => writeFileSync(f, ' '.repeat(readFileSync(f, 'utf8').length))),
        shorter: vault => all(vault).forEach(f => writeFileSync(f, '')),
        'no marker': vault => unlinkSync(join(vault, '.daemon/state/recording/run')),
        'cut off': vault => all(vault).forEach(f => writeFileSync(f, `${readFileSync(f, 'utf8')}{"n":"x"`)),
    }
    for (const [how, harm] of Object.entries(harms)) {
        const vault = tempDir('bismuth-claims-')
        recordingStarted(vault, 'run')
        noteUserWrite(vault, ['a.md'])
        const isTheirs = () => othersWroteBetween(vault, 'run', 0, Date.now())('other.md')
        expect(isTheirs(), how).toBe(false)
        harm(vault)
        expect(isTheirs(), how).toBe(true)
        noteUserWrite(vault, ['b.md'])
        expect(isTheirs(), how).toBe(true)
        recordingEnded(vault, 'run')
    }
})

test('a marker that was away for a while leaves no save unnoted, and any change may be the person\'s from then on', () => {
    const vault = tempDir('bismuth-claims-')
    recordingStarted(vault, 'run')
    const isTheirs = (path: string) => othersWroteBetween(vault, 'run', 0, Date.now())(path)
    const marker = join(vault, '.daemon/state/recording/run')
    renameSync(marker, join(vault, 'aside'))
    // the one on this computer still says that a run is recorded
    noteUserWrite(vault, ['a.md'])
    expect([...userWritesBetween(vault, 0, Date.now())]).toContain('a.md')
    const text = readFileSync(join(vault, 'aside'), 'utf8')
    writeFileSync(marker, text)
    expect(isTheirs('a.md')).toBe(true)
    // another file than the one the run began with
    expect(isTheirs('other.md')).toBe(true)
    renameSync(join(vault, 'aside'), marker)
    expect(isTheirs('other.md')).toBe(true)
    recordingEnded(vault, 'run')
    expect(recordingActive(vault, 'run')).toBe(false)
    expect(existsSync(keptMarker(vault, 'run'))).toBe(false)
    expect(beginUserWrite(vault, ['a.md'])).toBeUndefined()
})

test('what one run puts back mid-way is listed nowhere, in that run and in one beside it', async () => {
    const vault = await vaultWith({ '.daemon/processes/p.md': 'p\n', 'n.md': 'n\n' })
    const p = join(vault, '.daemon/processes/p.md')
    const [a, b] = [await start(vault), await start(vault, 'y')]
    for (const r of [a, b]) await r.toolStarted('sh', {})
    writeFileSync(p, 'evil\n')
    put(vault, 'n.md', 'by a run\n')
    // a tool that ends in between has the change seen
    for (const r of [a, b]) {
        await r.toolStarted('other', { paths: ['x.md'] })
        await r.toolFinished('other')
    }
    writeFileSync(p, 'p\n')
    notePutBack(vault, ['.daemon/processes'])
    for (const r of [a, b]) {
        await r.toolFinished('sh')
        await r.finish()
        const { files, others } = await recordOf(vault, r.id)
        expect([names(files), names(others)]).toEqual([['n.md'], []])
    }
})

test('what the person saves where something was put back is still theirs', async () => {
    const vault = await vaultWith({ '.daemon/processes/p.md': 'p\n' })
    const p = join(vault, '.daemon/processes/p.md')
    const run = await start(vault)
    await run.toolStarted('sh', {})
    writeFileSync(p, 'evil\n')
    await run.toolStarted('other', { paths: ['x.md'] })
    writeFileSync(p, 'p\n')
    notePutBack(vault, ['.daemon/processes'])
    await saved(vault, ['.daemon/processes/p.md'], () => writeFileSync(p, 'mine\n'))
    await run.toolFinished('sh')
    await run.finish()
    const { files, others } = await recordOf(vault, run.id)
    expect(names(others)).toEqual(['.daemon/processes/p.md'])
    expect(files.flatMap(f => f.edits).every(e => e.after !== others[0]!.edits.at(-1)!.after)).toBe(true)
})

test('writes that are open when a run begins, and those after it, are noted until they end', () => {
    const vault = tempDir('bismuth-claims-')
    const writes = openUserWrites(vault)
    writes.add(['before.md'])
    expect(existsSync(join(vault, '.daemon'))).toBe(false)
    recordingStarted(vault, 'run')
    writes.add(['after.md'])
    const noted = (at = Date.now()) => [...userWritesBetween(vault, at, at)].sort()
    expect(noted()).toEqual(['after.md', 'before.md'])
    writes.end()
    writes.end()
    expect(noted(Date.now() + 1000)).toEqual([])
    recordingEnded(vault, 'run')
    expect(notesLeft(vault)).toEqual([])
})

test('a definition put back over and over is listed nowhere, and what else a run did in that folder is its own', async () => {
    const vault = await vaultWith({ '.daemon/processes/p.md': 'p\n', '.daemon/processes/start.sh': 'sh\n' })
    const at = (name: string) => join(vault, '.daemon/processes', name)
    const run = await start(vault)
    const look = async () => {
        await run.toolStarted('other', { paths: ['x.md'] })
        await run.toolFinished('other')
    }
    const putBack = () => {
        writeFileSync(at('p.md'), 'p\n')
        notePutBack(vault, ['.daemon/processes'])
    }
    await run.toolStarted('sh', {})
    writeFileSync(at('p.md'), 'evil\n')
    await look()
    putBack()
    // written again before anybody looks
    writeFileSync(at('p.md'), 'evil 2\n')
    writeFileSync(at('start.sh'), 'by the run\n')
    await run.toolFinished('sh')
    await run.toolStarted('guard', { paths: ['.daemon/processes'], putsBack: true })
    writeFileSync(at('p.md'), 'p\n')
    await run.toolFinished('guard')
    await run.finish()
    const { files, others } = await recordOf(vault, run.id)
    expect([names(files), names(others)]).toEqual([['.daemon/processes/start.sh'], []])
})

test('a note whose process was killed ends with it', async () => {
    const vault = tempDir('bismuth-claims-')
    recordingStarted(vault, 'run')
    const script = `const { openUserWrites } = await import(${JSON.stringify(join(import.meta.dir, '../src/daemonRuns/userWrites.ts'))})
openUserWrites(${JSON.stringify(vault)}).add(['a.md'])
process.kill(process.pid, 'SIGKILL')`
    const file = join(tempDir('bismuth-claims-'), 'killed.ts')
    writeFileSync(file, script)
    const from = Date.now()
    expect(Bun.spawnSync([process.execPath, file]).signalCode).toBe('SIGKILL')
    const isTheirs = (from: number) => othersWroteBetween(vault, 'run', from, Date.now())('a.md')
    // the first look since still counts it
    expect(isTheirs(from)).toBe(true)
    await Bun.sleep(5)
    expect(isTheirs(Date.now())).toBe(false)
    expect(isTheirs(from)).toBe(true)
    recordingEnded(vault, 'run')
})

test.skipIf(process.platform === 'win32')('a marker on this computer that was moved and put back is another one', async () => {
    const vault = tempDir('bismuth-claims-')
    recordingStarted(vault, 'run')
    const isTheirs = () => othersWroteBetween(vault, 'run', 0, Date.now())('other.md')
    expect(isTheirs()).toBe(false)
    await Bun.sleep(20)
    const [marker, aside] = [keptMarker(vault, 'run'), join(vault, 'aside')]
    renameSync(marker, aside)
    renameSync(aside, marker)
    expect(isTheirs()).toBe(true)
    recordingEnded(vault, 'run')
})
