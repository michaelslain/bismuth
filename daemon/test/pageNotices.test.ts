// The inbox-page announcer: one desktop notice per page filed after the vault was seeded, whatever
// filed it, gated on settings.daemon.notifications at send time.
import { test, expect, afterEach } from 'bun:test'
import { mkdtempSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
    announceNewPages,
    forgetPageNotices,
    isPagesPath,
    notificationsEnabled,
    seedPageNotices,
} from '../src/daemon/pageNotices.ts'
import { cronNotifiesItself } from '../src/daemon/cron.ts'
import type { VaultContext } from '../src/lib/config.ts'

let root: string | null = null
let ctx: VaultContext | null = null

afterEach(() => {
    if (ctx) forgetPageNotices(ctx)
    if (root) rmSync(root, { recursive: true, force: true })
    root = null
    ctx = null
})

/** A temp vault with `.daemon/pages/` and the given `.settings` text. */
function vault(settings: string | null): {
    ctx: VaultContext
    pagesDir: string
} {
    root = mkdtempSync(join(tmpdir(), 'bismuth-pages-'))
    const pagesDir = join(root, '.daemon', 'pages')
    const cronsDir = join(root, '.daemon', 'crons')
    mkdirSync(pagesDir, { recursive: true })
    mkdirSync(cronsDir, { recursive: true })
    if (settings !== null) writeFileSync(join(root, '.settings'), settings)
    ctx = { root, name: 'm', pagesDir, cronsDir } as unknown as VaultContext
    return { ctx, pagesDir }
}

const ON = 'daemon:\n  notifications: true\n'

function recorder(): {
    calls: [string, string][]
    send: (t: string, b: string) => void
} {
    const calls: [string, string][] = []
    return { calls, send: (t, b) => void calls.push([t, b]) }
}

test('announceNewPages: one notice per page filed after seeding, titled from frontmatter else slug', async () => {
    const v = vault(ON)
    writeFileSync(join(v.pagesDir, 'old.md'), '---\ntitle: "Old"\n---\nx')
    await seedPageNotices(v.ctx)
    const r = recorder()

    expect(await announceNewPages(v.ctx, { send: r.send })).toEqual([])
    writeFileSync(join(v.pagesDir, 'foo.md'), '---\ntitle: "Bar"\n---\nbody')
    writeFileSync(join(v.pagesDir, 'untitled.md'), 'no frontmatter')
    writeFileSync(join(v.pagesDir, '.foo.md.1.0.tmp'), 'half written')
    expect(await announceNewPages(v.ctx, { send: r.send })).toEqual([
        'foo',
        'untitled',
    ])
    expect(r.calls).toEqual([
        ['m: Bar', 'New in your inbox'],
        ['m: untitled', 'New in your inbox'],
    ])
})

test('announceNewPages: racing checks announce a page once', async () => {
    const v = vault(ON)
    await seedPageNotices(v.ctx)
    const r = recorder()
    writeFileSync(join(v.pagesDir, 'once.md'), '---\ntitle: "Once"\n---\nx')
    await Promise.all([
        announceNewPages(v.ctx, { send: r.send }),
        announceNewPages(v.ctx, { send: r.send }),
        announceNewPages(v.ctx, { send: r.send }),
    ])
    expect(r.calls).toEqual([['m: Once', 'New in your inbox']])
})

test('announceNewPages: an unseeded vault is seeded silently on its first check', async () => {
    const v = vault(ON)
    writeFileSync(join(v.pagesDir, 'before.md'), 'x')
    const r = recorder()
    expect(await announceNewPages(v.ctx, { send: r.send })).toEqual([])
    writeFileSync(join(v.pagesDir, 'after.md'), 'x')
    expect(await announceNewPages(v.ctx, { send: r.send })).toEqual(['after'])
})

test('announceNewPages: off by default, and a page filed while off is never announced later', async () => {
    const v = vault(null)
    await seedPageNotices(v.ctx)
    const r = recorder()
    writeFileSync(join(v.pagesDir, 'quiet.md'), '---\ntitle: "Quiet"\n---\nx')
    expect(await announceNewPages(v.ctx, { send: r.send })).toEqual([])

    writeFileSync(join(root!, '.settings'), ON)
    expect(await announceNewPages(v.ctx, { send: r.send })).toEqual([])
    writeFileSync(join(v.pagesDir, 'loud.md'), 'x')
    expect(await announceNewPages(v.ctx, { send: r.send })).toEqual(['loud'])
    expect(r.calls).toEqual([['m: loud', 'New in your inbox']])
})

test('announceNewPages: a page from a notify:true cron is left to that cron', async () => {
    const v = vault(ON)
    writeFileSync(
        join(root!, '.daemon', 'crons', 'loud.md'),
        '---\nname: loud\nschedule: "0 9 * * *"\nnotify: true\n---\nx',
    )
    writeFileSync(
        join(root!, '.daemon', 'crons', 'dream.md'),
        '---\nname: dream\nschedule: "0 3 * * *"\n---\nx',
    )
    expect(await cronNotifiesItself(v.ctx, 'loud')).toBe(true)
    expect(await cronNotifiesItself(v.ctx, 'dream')).toBe(false)

    await seedPageNotices(v.ctx)
    const r = recorder()
    writeFileSync(join(v.pagesDir, 'a.md'), '---\ntitle: "A"\nsource: cron:loud\n---\nx')
    writeFileSync(join(v.pagesDir, 'b.md'), '---\ntitle: "B"\nsource: cron:dream\n---\nx')
    writeFileSync(join(v.pagesDir, 'c.md'), '---\ntitle: "C"\nsource: email\n---\nx')
    await announceNewPages(v.ctx, {
        send: r.send,
        selfNotifyingCron: file => cronNotifiesItself(v.ctx, file),
    })
    expect(r.calls.map(c => c[0])).toEqual(['m: B', 'm: C'])
})

test('isPagesPath: true only under .daemon/pages', () => {
    expect(isPagesPath('.daemon/pages')).toBe(true)
    expect(isPagesPath('.daemon/pages/x.md')).toBe(true)
    expect(isPagesPath('.daemon/pages-old/x.md')).toBe(false)
    expect(isPagesPath('.daemon/crons/x.md')).toBe(false)
})

test('announceNewPages: nothing of a linked page or a folder of notes, and pages kept there before are not new after', async () => {
    const { ctx: c, pagesDir } = vault(`${ON}folderVisibility:\n  Private: hidden\n`)
    const secret = '---\ntitle: Secret\n---\n'
    mkdirSync(join(c.root, 'Private'))
    writeFileSync(join(c.root, 'Private/diary.md'), secret)
    writeFileSync(join(pagesDir, 'old.md'), 'x')
    await seedPageNotices(c)
    const r = recorder()
    symlinkSync(join(c.root, 'Private/diary.md'), join(pagesDir, 'linked.md'))
    writeFileSync(join(pagesDir, '.dot.md'), secret)
    expect(await announceNewPages(c, { send: r.send })).toEqual([])
    renameSync(pagesDir, `${pagesDir}.kept`)
    symlinkSync(join(c.root, 'Private'), pagesDir)
    expect(await announceNewPages(c, { send: r.send })).toEqual([])
    // a daemon that starts meanwhile takes none of them for the pages of the vault
    forgetPageNotices(c)
    await seedPageNotices(c)
    rmSync(pagesDir)
    renameSync(`${pagesDir}.kept`, pagesDir)
    expect(await announceNewPages(c, { send: r.send })).toEqual([])
    writeFileSync(join(pagesDir, 'new.md'), 'x')
    expect(await announceNewPages(c, { send: r.send })).toEqual(['new'])
    expect(r.calls).toEqual([['m: new', 'New in your inbox']])
})

test('notificationsEnabled: on only for an explicit daemon.notifications: true', async () => {
    root = mkdtempSync(join(tmpdir(), 'bismuth-notify-'))
    expect(await notificationsEnabled(root)).toBe(false) // no .settings file
    writeFileSync(join(root, '.settings'), 'daemon:\n  other: 1\n')
    expect(await notificationsEnabled(root)).toBe(false) // absent key
    writeFileSync(join(root, '.settings'), 'daemon: [unclosed\n  : : {')
    expect(await notificationsEnabled(root)).toBe(false) // malformed
    writeFileSync(join(root, '.settings'), 'daemon:\n  notifications: false\n')
    expect(await notificationsEnabled(root)).toBe(false)
    writeFileSync(join(root, '.settings'), ON)
    expect(await notificationsEnabled(root)).toBe(true)
})
