// What a watch's sweep finds: every kind of change nobody reported, by its name, and none that was reported.
import { expect, test } from 'bun:test'
import { chmodSync, mkdirSync, renameSync, rmSync, symlinkSync, utimesSync, watch, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { watchLive } from '../src/liveWatch'
import { createLostFinder, listTree, stampNow, type Report } from '../src/watchSweep'
import { tempDir } from './tempDirs'

const NO_ROOT = process.platform === 'win32' || process.getuid?.() === 0

/** A folder with `files`, and `sweep()`: one listing compared with the last. `see` is the watcher's report. */
async function setUp(files: string[]) {
    const root = tempDir('watch-sweep-')
    const put = (rel: string, text = 'x') => {
        mkdirSync(dirname(join(root, rel)), { recursive: true })
        writeFileSync(join(root, rel), text)
    }
    for (const f of files) put(f)
    await Bun.sleep(5)
    const reports = new Map<string, Report>()
    let allSeen = 0
    const find = createLostFinder({
        reports,
        allSeenAt: () => allSeen,
        since: Date.now(),
        isListed: rel => !rel.startsWith('.git/'),
        stampNow: rel => stampNow(join(root, rel)),
    })
    /** `during` runs once the listing has begun, before it reads any file. */
    const sweep = async (during?: () => void) => {
        await Bun.sleep(5)
        const startedAt = Date.now()
        if (during) {
            await Bun.sleep(5)
            during()
        }
        const now = await listTree(root, () => false, rel => rel === '.git')
        return now ? find(now, startedAt) : null
    }
    expect(await sweep()).toEqual([])
    await Bun.sleep(5)
    return { root, at: (rel: string) => join(root, rel), put, sweep, see: (r: string) => reports.set(r, { at: Date.now() + 1, stamp: stampNow(join(root, r)) }), seeAll: () => (allSeen = Date.now() + 1) }
}

test('a lost edit, new note, delete, move and folder are each named, one sweep after they are found', async () => {
    const v = await setUp(['a.md', 'gone.md', 'old.md', 'dir/in.md', 'dir/deep/x.md', 'same.md'])
    v.put('a.md', 'longer')
    v.put('new/first.md')
    rmSync(v.at('gone.md'))
    renameSync(v.at('old.md'), v.at('moved.md'))
    rmSync(v.at('dir'), { recursive: true })
    expect(await v.sweep()).toEqual([])
    // the folder that went stands for all that went with it
    expect((await v.sweep())!.sort()).toEqual(['a.md', 'dir', 'gone.md', 'moved.md', 'new', 'new/first.md', 'old.md'])
    expect(await v.sweep()).toEqual([])
    expect(await v.sweep()).toEqual([])
})

test('a change the watcher reported is not told again, also when its report comes late', async () => {
    const v = await setUp(['a.md', 'late.md', 'gone.md'])
    v.put('a.md', 'longer')
    v.see('a.md')
    v.put('late.md', 'longer')
    rmSync(v.at('gone.md'))
    v.see('gone.md')
    expect(await v.sweep()).toEqual([])
    v.see('late.md')
    expect(await v.sweep()).toEqual([])
    expect(await v.sweep()).toEqual([])
})

test('a lost edit after a reported one is found', async () => {
    const v = await setUp(['a.md'])
    v.put('a.md', 'one')
    v.see('a.md')
    await Bun.sleep(20)
    v.put('a.md', 'two!')
    await v.sweep()
    expect(await v.sweep()).toEqual(['a.md'])
})

test('a lost delete or move after a reported edit is found, and a new note that went again', async () => {
    const v = await setUp(['a.md', 'b.md'])
    for (const f of ['a.md', 'b.md', 'brief.md', '.git/x']) {
        v.put(f, 'edited')
        v.see(f)
    }
    await Bun.sleep(20)
    rmSync(v.at('a.md'))
    renameSync(v.at('b.md'), v.at('c.md'))
    rmSync(v.at('brief.md'))
    expect(await v.sweep()).toEqual([])
    const lost = (await v.sweep())!
    expect(lost.sort()).toEqual(['a.md', 'b.md', 'brief.md', 'c.md'])
    lost.forEach(v.see) // the watch reports what it is given
    expect(await v.sweep()).toEqual([])
    expect(await v.sweep()).toEqual([])
})

test('a moved folder whose notes were reported before is not told note by note', async () => {
    const v = await setUp(['a.md'])
    v.put('proj/old.md')
    v.see('proj')
    v.see('proj/old.md')
    expect(await v.sweep()).toEqual([])
    renameSync(v.at('proj'), v.at('proj2'))
    v.see('proj')
    v.see('proj2')
    // made and moved before any listing
    v.put('tmp/new.md')
    v.see('tmp')
    v.see('tmp/new.md')
    await Bun.sleep(5)
    renameSync(v.at('tmp'), v.at('final'))
    v.see('tmp')
    v.see('final')
    v.see('final/new.md')
    for (let i = 0; i < 4; i++) expect(await v.sweep()).toEqual([])
})

test('a rename that changes only the letter case is not told again', async () => {
    const v = await setUp(['case.md', 'Dir/in.md'])
    renameSync(v.at('case.md'), v.at('CASE.md'))
    renameSync(v.at('Dir'), v.at('dir'))
    await Bun.sleep(5)
    for (const f of ['case.md', 'CASE.md', 'Dir', 'dir']) v.see(f)
    for (let i = 0; i < 3; i++) expect(await v.sweep()).toEqual([])
    rmSync(v.at('CASE.md'))
    v.see('CASE.md')
    for (let i = 0; i < 3; i++) expect(await v.sweep()).toEqual([])
})

test('a lost edit made while the files are being listed is found, also after a reported one', async () => {
    const v = await setUp(['a.md', 'b.md'])
    v.put('b.md', 'edited')
    v.see('b.md')
    await Bun.sleep(5)
    await v.sweep(() => {
        v.put('a.md', 'longer')
        v.put('b.md', 'edited again')
    })
    expect((await v.sweep())!.sort()).toEqual(['a.md', 'b.md'])
})

test('a report of an unknown extent covers what came before it', async () => {
    const v = await setUp(['a.md', 'b.md'])
    v.put('a.md', 'longer')
    await Bun.sleep(5)
    v.seeAll()
    await Bun.sleep(20)
    v.put('b.md', 'longer')
    await v.sweep()
    expect(await v.sweep()).toEqual(['b.md'])
})

test('a moved folder is reported as itself, so what is in it is not told', async () => {
    const v = await setUp(['dir/in.md', 'dir/deep/x.md'])
    renameSync(v.at('dir'), v.at('there'))
    v.see('dir')
    v.see('there')
    expect(await v.sweep()).toEqual([])
    expect(await v.sweep()).toEqual([])
})

test('a note written into a new folder is told when only the folder was reported', async () => {
    const v = await setUp(['a.md'])
    mkdirSync(v.at('new'))
    await Bun.sleep(20)
    v.put('new/in.md')
    v.see('new')
    await v.sweep()
    expect(await v.sweep()).toEqual(['new/in.md'])
})

test('a folder swapped for another of the same name is told', async () => {
    const v = await setUp(['dir/in.md', 'other/in.md'])
    renameSync(v.at('dir'), v.at('was'))
    renameSync(v.at('other'), v.at('dir'))
    v.see('was')
    v.see('other')
    await v.sweep()
    expect((await v.sweep())!).toContain('dir')
})

test('a file dated in the future is told once, not in every sweep', async () => {
    const v = await setUp(['a.md', 'b.md'])
    const later = new Date(Date.now() + 86_400_000)
    utimesSync(v.at('a.md'), later, later)
    utimesSync(v.at('b.md'), later, later)
    v.see('b.md')
    await v.sweep()
    expect(await v.sweep()).toEqual(['a.md'])
    expect(await v.sweep()).toEqual([])
})

test.skipIf(NO_ROOT)('what cannot be read is not taken for deleted', async () => {
    const v = await setUp(['dir/in.md', 'dir/deep/x.md', 'a.md'])
    chmodSync(v.at('dir'), 0o000)
    try {
        v.put('a.md', 'longer')
        await v.sweep()
        expect(await v.sweep()).toEqual(['a.md'])
    } finally {
        chmodSync(v.at('dir'), 0o755)
    }
    await v.sweep()
    expect(await v.sweep()).toEqual([])
    renameSync(v.root, v.root + '-away')
    expect(await v.sweep()).toBeNull()
    renameSync(v.root + '-away', v.root)
    await v.sweep()
    expect(await v.sweep()).toEqual([])
})

test.skipIf(process.platform === 'win32')('a link to a folder is not followed', async () => {
    const v = await setUp(['dir/in.md'])
    const outside = tempDir('watch-sweep-out-')
    symlinkSync(v.root, v.at('dir/loop'))
    symlinkSync(outside, v.at('linked'))
    v.see('dir/loop')
    v.see('linked')
    writeFileSync(join(outside, 'x.md'), 'x')
    expect(await v.sweep()).toEqual([])
    expect(await v.sweep()).toEqual([])
})

test('a live watch reports a note change whose event never came, once, and stops with the watch', async () => {
    const root = tempDir('watch-sweep-live-')
    writeFileSync(join(root, 'a.md'), 'x')
    writeFileSync(join(root, 'gone.md'), 'x')
    let emit: (event: string, name: string) => void = () => {}
    const watchFn = ((_root: string, _opts: unknown, cb: typeof emit) => {
        emit = cb
        return { close() {} }
    }) as unknown as typeof watch
    const got: (string | null)[] = []
    const w = watchLive(root, f => got.push(f), { watchFn, sweep: true, sweepMinMs: 40 })
    const { readdirSync } = await import('node:fs')
    emit('change', readdirSync(root).find(n => n.startsWith('.bismuth-watch-probe-'))!)
    await Bun.sleep(200)
    expect(got).toEqual([])
    writeFileSync(join(root, 'a.md'), 'longer')
    rmSync(join(root, 'gone.md'))
    for (const t = Date.now(); got.length < 2 && Date.now() - t < 5000; ) await Bun.sleep(10)
    await Bun.sleep(200)
    expect(got.sort()).toEqual(['a.md', 'gone.md'])
    w.close()
    writeFileSync(join(root, 'a.md'), 'longer still')
    await Bun.sleep(200)
    expect(got).toHaveLength(2)
})
