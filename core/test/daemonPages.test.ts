import { tempDir } from './helpers'
// core/test/daemonPages.test.ts
// Unit-tests core/src/daemonPages.ts against a mkdtemp'd vault. Each test writes a fake
// `.daemon/pages/<slug>.md` (+ optionally a `.state/<slug>.json` sidecar) directly to disk and
// asserts listDaemonPages/resolvePage/markPageFailed's contract.
import { test, expect, afterEach } from 'bun:test'
import {
    mkdirSync,
    writeFileSync,
    readFileSync,
    rmSync,
    existsSync,
    lstatSync,
    readdirSync,
    symlinkSync,
    realpathSync,
} from 'node:fs'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { createHere } from '../src/atomicWrite'
import { guardOutsideWrites, unguardOutsideWrites } from '../src/outsideWrite'
import { changeInKept, writeKept } from '../src/keptFolder'
import { deleteEntry, moveEntry } from '../src/files'
import { allowAlways } from '../src/outsideWriteStore'
import { standIn } from '../src/standIn'
import {
    vaultPagesDir,
    pageStateDir,
    pageTriggerDir,
    readPageState,
    listDaemonPages,
    resolvePage,
    markPageFailed,
    archivePage,
    createDaemonPage,
    replyToPage,
    readPageFile,
    writePageDraft,
} from '../src/daemonPages'

const created: string[] = []

function makeVault(): string {
    const vault = tempDir('bismuth-daemon-pages-')
    created.push(vault)
    return vault
}

/** Write a page's .md at .daemon/pages/<slug>.md. */
function writePage(
    vault: string,
    slug: string,
    frontmatter: string,
    body = 'body text',
): void {
    mkdirSync(vaultPagesDir(vault), { recursive: true })
    writeFileSync(
        join(vaultPagesDir(vault), `${slug}.md`),
        `---\n${frontmatter}\n---\n\n${body}\n`,
    )
}

/** Write a page's sidecar directly (bypassing writePageState, which is module-private). */
function writeState(
    vault: string,
    slug: string,
    state: Record<string, unknown>,
): void {
    mkdirSync(pageStateDir(vault), { recursive: true })
    writeFileSync(
        join(pageStateDir(vault), `${slug}.json`),
        JSON.stringify(state),
    )
}

afterEach(() => {
    for (const v of created.splice(0)) {
        try {
            rmSync(v, { recursive: true, force: true })
        } catch {
            /* */
        }
    }
})

test("listDaemonPages returns [] when the pages dir doesn't exist yet (never throws)", () => {
    const vault = makeVault()
    expect(listDaemonPages(vault, 7)).toEqual([])
})

test("listDaemonPages synthesizes 'pending' when there's no sidecar yet", () => {
    const vault = makeVault()
    writePage(
        vault,
        'reply-drafts',
        `type: daemon-page\ntitle: "Reply drafts"\ncreatedAt: 2026-07-06T08:00:00.000Z\nactions:\n  - id: send\n    label: Send\n    kind: primary\n    prompt: "Send the replies."`,
    )
    const pages = listDaemonPages(vault, 7)
    expect(pages).toHaveLength(1)
    expect(pages[0]).toMatchObject({
        path: '.daemon/pages/reply-drafts.md',
        slug: 'reply-drafts',
        title: 'Reply drafts',
        status: 'pending',
        body: '\nbody text\n', // blank line after the frontmatter fence survives verbatim
    })
    expect(pages[0].actions).toEqual([
        {
            id: 'send',
            label: 'Send',
            kind: 'primary',
            model: undefined,
            timeout: undefined,
            prompt: 'Send the replies.',
        },
    ])
})

test('listDaemonPages tolerates malformed/missing frontmatter fields — never throws', () => {
    const vault = makeVault()
    mkdirSync(vaultPagesDir(vault), { recursive: true })
    writeFileSync(
        join(vaultPagesDir(vault), 'broken.md'),
        'no frontmatter at all, just prose',
    )
    const pages = listDaemonPages(vault, 7)
    expect(pages).toHaveLength(1)
    expect(pages[0].title).toBe('broken') // falls back to the slug
    expect(pages[0].actions).toEqual([])
    expect(pages[0].createdAt).toBe('')
})

test("listDaemonPages merges the sidecar's live status over the synthesized 'pending'", () => {
    const vault = makeVault()
    writePage(
        vault,
        'p1',
        `type: daemon-page\ntitle: P1\ncreatedAt: 2026-07-06T08:00:00.000Z`,
    )
    writeState(vault, 'p1', {
        status: 'working',
        pressedAction: 'send',
        pressedAt: '2026-07-06T09:00:00.000Z',
    })
    const [page] = listDaemonPages(vault, 7)
    expect(page.status).toBe('working')
    expect(page.pressedAction).toBe('send')
})

test('resolvePage: dismiss (no prompt) resolves entirely locally — no trigger dropped', () => {
    const vault = makeVault()
    writePage(
        vault,
        'p1',
        `type: daemon-page\ntitle: P1\ncreatedAt: 2026-07-06T08:00:00.000Z\nactions:\n  - id: discard\n    label: Discard\n    kind: danger`,
    )
    const result = resolvePage(vault, '.daemon/pages/p1.md', 'discard')
    expect(result).toEqual({ status: 'dismissed', alreadyResolved: false })
    expect(readPageState(vault, 'p1')?.status).toBe('dismissed')
    expect(existsSync(join(pageTriggerDir(vault), 'p1'))).toBe(false)
})

test("resolvePage: approve (has prompt) writes 'working' with the resolved prompt AND drops a trigger", () => {
    const vault = makeVault()
    writePage(
        vault,
        'p1',
        `type: daemon-page\ntitle: P1\ncreatedAt: 2026-07-06T08:00:00.000Z\nactions:\n  - id: send\n    label: Send\n    kind: primary\n    model: sonnet\n    timeout: 120\n    prompt: "Send it."`,
    )
    const result = resolvePage(vault, '.daemon/pages/p1.md', 'send')
    expect(result).toEqual({ status: 'working', alreadyResolved: false })
    const state = readPageState(vault, 'p1')
    expect(state).toMatchObject({
        status: 'working',
        pressedAction: 'send',
        prompt: 'Send it.',
        model: 'sonnet',
        timeoutSecs: 120,
    })
    // The trigger file the daemon's processPageTriggers polls (~5s), named by slug.
    expect(existsSync(join(pageTriggerDir(vault), 'p1'))).toBe(true)
})

test('resolvePage: approve with no explicit timeout defaults to 300s', () => {
    const vault = makeVault()
    writePage(
        vault,
        'p1',
        `type: daemon-page\ntitle: P1\ncreatedAt: 2026-07-06T08:00:00.000Z\nactions:\n  - id: send\n    label: Send\n    prompt: "go"`,
    )
    resolvePage(vault, '.daemon/pages/p1.md', 'send')
    expect(readPageState(vault, 'p1')?.timeoutSecs).toBe(300)
})

test('resolvePage: unknown action id throws (400)', () => {
    const vault = makeVault()
    writePage(
        vault,
        'p1',
        `type: daemon-page\ntitle: P1\ncreatedAt: 2026-07-06T08:00:00.000Z\nactions:\n  - id: send\n    label: Send`,
    )
    expect(() => resolvePage(vault, '.daemon/pages/p1.md', 'nope')).toThrow()
})

test('resolvePage: missing page throws (404)', () => {
    const vault = makeVault()
    expect(() => resolvePage(vault, '.daemon/pages/ghost.md', 'send')).toThrow()
})

test('resolvePage: rejects a path outside .daemon/pages/ (traversal guard)', () => {
    const vault = makeVault()
    expect(() => resolvePage(vault, '../outside.md', 'send')).toThrow()
    expect(() => resolvePage(vault, '.daemon/crons/dream.md', 'send')).toThrow()
})

test('resolvePage: idempotent when already terminal (double-click / cross-window race guard)', () => {
    const vault = makeVault()
    writePage(
        vault,
        'p1',
        `type: daemon-page\ntitle: P1\ncreatedAt: 2026-07-06T08:00:00.000Z\nactions:\n  - id: send\n    label: Send\n    prompt: go`,
    )
    writeState(vault, 'p1', {
        status: 'done',
        daemonNote: 'Sent.',
        completedAt: '2026-07-06T09:00:00.000Z',
    })
    const result = resolvePage(vault, '.daemon/pages/p1.md', 'send')
    expect(result).toEqual({ status: 'done', alreadyResolved: true })
    // No trigger dropped — an already-resolved page never re-fires.
    expect(existsSync(join(pageTriggerDir(vault), 'p1'))).toBe(false)
})

test("markPageFailed marks a working page 'failed' with no daemon involvement", () => {
    const vault = makeVault()
    writePage(
        vault,
        'p1',
        `type: daemon-page\ntitle: P1\ncreatedAt: 2026-07-06T08:00:00.000Z`,
    )
    writeState(vault, 'p1', {
        status: 'working',
        pressedAction: 'send',
        pressedAt: '2026-07-06T08:05:00.000Z',
    })
    markPageFailed(vault, '.daemon/pages/p1.md')
    const state = readPageState(vault, 'p1')
    expect(state?.status).toBe('failed')
    expect(state?.daemonNote).toContain('Marked failed')
    expect(typeof state?.completedAt).toBe('string')
})

test('listDaemonPages GCs a terminal page past the retention window (page + sidecar deleted)', () => {
    const vault = makeVault()
    writePage(
        vault,
        'stale',
        `type: daemon-page\ntitle: Stale\ncreatedAt: 2026-01-01T00:00:00.000Z`,
    )
    const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString() // 8 days ago
    writeState(vault, 'stale', { status: 'done', completedAt: old })

    const pages = listDaemonPages(vault, 7) // 7-day retention
    expect(pages).toEqual([])
    expect(existsSync(join(vaultPagesDir(vault), 'stale.md'))).toBe(false)
    expect(existsSync(join(pageStateDir(vault), 'stale.json'))).toBe(false)
})

test('listDaemonPages keeps a terminal page still within the retention window', () => {
    const vault = makeVault()
    writePage(
        vault,
        'recent',
        `type: daemon-page\ntitle: Recent\ncreatedAt: 2026-01-01T00:00:00.000Z`,
    )
    const recent = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString() // 2 days ago
    writeState(vault, 'recent', { status: 'done', completedAt: recent })

    const pages = listDaemonPages(vault, 7)
    expect(pages).toHaveLength(1)
    expect(existsSync(join(vaultPagesDir(vault), 'recent.md'))).toBe(true)
})

test('listDaemonPages never GCs a pending/working page regardless of age', () => {
    const vault = makeVault()
    writePage(
        vault,
        'old-pending',
        `type: daemon-page\ntitle: Old\ncreatedAt: 2020-01-01T00:00:00.000Z`,
    )
    const pages = listDaemonPages(vault, 7)
    expect(pages).toHaveLength(1)
    expect(pages[0].status).toBe('pending')
})

test('resolvePage: a FAILED page is retryable — approve re-runs the full round-trip', () => {
    const vault = makeVault()
    writePage(
        vault,
        'p1',
        `type: daemon-page\ntitle: P1\ncreatedAt: 2026-07-06T08:00:00.000Z\nactions:\n  - id: send\n    label: Send\n    prompt: go`,
    )
    writeState(vault, 'p1', {
        status: 'failed',
        pressedAction: 'send',
        pressedAt: '2026-07-06T08:05:00.000Z',
        daemonNote: 'boom',
        completedAt: '2026-07-06T08:06:00.000Z',
    })
    const result = resolvePage(vault, '.daemon/pages/p1.md', 'send')
    expect(result).toEqual({ status: 'working', alreadyResolved: false })
    const state = readPageState(vault, 'p1')
    // A fresh working state — the stale failure note/completion don't linger into the retry.
    expect(state?.status).toBe('working')
    expect(state?.daemonNote).toBeUndefined()
    expect(state?.completedAt).toBeUndefined()
    expect(existsSync(join(pageTriggerDir(vault), 'p1'))).toBe(true) // trigger re-dropped
})

test('resolvePage: a WORKING page rejects a second press (mid-flight double-click / two windows)', () => {
    const vault = makeVault()
    writePage(
        vault,
        'p1',
        `type: daemon-page\ntitle: P1\ncreatedAt: 2026-07-06T08:00:00.000Z\nactions:\n  - id: send\n    label: Send\n    prompt: go\n  - id: discard\n    label: Discard`,
    )
    writeState(vault, 'p1', {
        status: 'working',
        pressedAction: 'send',
        pressedAt: '2026-07-06T08:05:00.000Z',
        prompt: 'go',
        timeoutSecs: 300,
    })
    // Even a DIFFERENT action is rejected mid-flight — the in-flight run's parameters survive.
    const result = resolvePage(vault, '.daemon/pages/p1.md', 'discard')
    expect(result).toEqual({ status: 'working', alreadyResolved: true })
    expect(readPageState(vault, 'p1')?.pressedAction).toBe('send')
    expect(existsSync(join(pageTriggerDir(vault), 'p1'))).toBe(false) // no second trigger
})

test('markPageFailed never clobbers a settled outcome (compare-and-swap on the live sidecar)', () => {
    const vault = makeVault()
    writePage(
        vault,
        'p1',
        `type: daemon-page\ntitle: P1\ncreatedAt: 2026-07-06T08:00:00.000Z`,
    )
    // The daemon settled 'done' between the client's stale "stuck" render and the click.
    writeState(vault, 'p1', {
        status: 'done',
        pressedAction: 'send',
        pressedAt: '2026-07-06T08:05:00.000Z',
        daemonNote: 'Sent 3 replies.',
        completedAt: '2026-07-06T08:15:00.000Z',
    })
    markPageFailed(vault, '.daemon/pages/p1.md')
    const state = readPageState(vault, 'p1')
    expect(state?.status).toBe('done')
    expect(state?.daemonNote).toBe('Sent 3 replies.')
})

test('createDaemonPage writes validated frontmatter + actions, then reads back via listDaemonPages', () => {
    const vault = makeVault()
    const res = createDaemonPage(vault, {
        slug: 'reply-drafts',
        title: 'Reply drafts ready',
        body: '## Reply to Jane\nHi Jane',
        source: 'cron:answer-emails',
        actions: [
            {
                id: 'send',
                label: 'Send',
                kind: 'primary',
                prompt: 'send the replies',
            },
            { id: 'discard', label: 'Discard', kind: 'danger' },
        ],
    })
    expect(res).toEqual({
        path: '.daemon/pages/reply-drafts.md',
        slug: 'reply-drafts',
    })

    const raw = readFileSync(
        join(vaultPagesDir(vault), 'reply-drafts.md'),
        'utf8',
    )
    expect(raw).toContain('type: daemon-page')
    expect(raw).toContain('source: cron:answer-emails')
    expect(raw).toContain('## Reply to Jane')

    const pages = listDaemonPages(vault, 7)
    const page = pages.find(p => p.slug === 'reply-drafts')
    expect(page).toBeDefined()
    expect(page!.title).toBe('Reply drafts ready')
    expect(page!.status).toBe('pending')
    expect(page!.actions.map(a => a.id)).toEqual(['send', 'discard'])
    // The approve action's prompt round-trips, so resolvePage can later fire it.
    expect(page!.actions.find(a => a.id === 'send')!.prompt).toBe(
        'send the replies',
    )
})

test('createDaemonPage rejects a bad slug and refuses to clobber an existing page', () => {
    const vault = makeVault()
    expect(() => createDaemonPage(vault, { slug: 'a/b' })).toThrow()
    expect(() => createDaemonPage(vault, { slug: '.hidden' })).toThrow()
    createDaemonPage(vault, { slug: 'once' })
    expect(() => createDaemonPage(vault, { slug: 'once' })).toThrow(
        /already exists/,
    )
})

test('archivePage deletes a pending page and its sidecar', () => {
    const vault = makeVault()
    writePage(vault, 'a1', `type: daemon-page\ntitle: A1\ncreatedAt: 2026-07-06T08:00:00.000Z`)
    writeState(vault, 'a1', { status: 'failed' })
    archivePage(vault, '.daemon/pages/a1.md')
    expect(existsSync(join(vaultPagesDir(vault), 'a1.md'))).toBe(false)
    expect(existsSync(join(pageStateDir(vault), 'a1.json'))).toBe(false)
})

test('archivePage deletes a page that has no sidecar yet', () => {
    const vault = makeVault()
    writePage(vault, 'a2', `type: daemon-page\ntitle: A2\ncreatedAt: 2026-07-06T08:00:00.000Z`)
    archivePage(vault, '.daemon/pages/a2.md')
    expect(existsSync(join(vaultPagesDir(vault), 'a2.md'))).toBe(false)
})

test('archivePage refuses a page the daemon is working on (409) and leaves it in place', () => {
    const vault = makeVault()
    writePage(vault, 'a3', `type: daemon-page\ntitle: A3\ncreatedAt: 2026-07-06T08:00:00.000Z`)
    writeState(vault, 'a3', { status: 'working' })
    expect(() => archivePage(vault, '.daemon/pages/a3.md')).toThrow(/being worked on/)
    expect(existsSync(join(vaultPagesDir(vault), 'a3.md'))).toBe(true)
})

test('archivePage rejects a path outside .daemon/pages and 404s an unknown page', () => {
    const vault = makeVault()
    expect(() => archivePage(vault, '.settings')).toThrow(/not a daemon page/)
    expect(() => archivePage(vault, '.daemon/pages/nope.md')).toThrow(/page not found/)
})

// A script an agent runs can leave a link where the sidecars are. The files it leads to are the person's.
const OLD = JSON.stringify({ status: 'done', completedAt: '2020-01-01T00:00:00.000Z' })
function vaultWithLinkedState(): { vault: string; theirs: string } {
    const vault = makeVault()
    const actions = 'actions:\n  - id: no\n    label: No\n  - id: go\n    label: Go\n    prompt: x'
    writePage(vault, 'a', `type: daemon-page\ntitle: A\n${actions}`)
    mkdirSync(join(vault, 'Private'))
    writeFileSync(join(vault, 'Private/a.json'), OLD)
    symlinkSync(join(vault, 'Private'), pageStateDir(vault))
    return { vault, theirs: join(vault, 'Private/a.json') }
}

test('the cleanup and archiving delete no file through a linked .state', () => {
    const { vault, theirs } = vaultWithLinkedState()
    expect(listDaemonPages(vault, 1).map(p => [p.slug, p.status])).toEqual([['a', 'pending']])
    archivePage(vault, '.daemon/pages/a.md')
    expect(existsSync(join(vaultPagesDir(vault), 'a.md'))).toBe(false)
    expect(readFileSync(theirs, 'utf8')).toBe(OLD)
})

test('a press, a reply and mark-failed put a folder in place of a linked .state', () => {
    const answers: [string, (vault: string) => unknown][] = [
        ['dismissed', v => resolvePage(v, '.daemon/pages/a.md', 'no')],
        ['working', v => resolvePage(v, '.daemon/pages/a.md', 'go')],
        ['working', v => replyToPage(v, '.daemon/pages/a.md', 'yes')],
        ['failed', v => markPageFailed(v, '.daemon/pages/a.md')],
    ]
    for (const [status, answer] of answers) {
        const { vault, theirs } = vaultWithLinkedState()
        answer(vault)
        expect(lstatSync(pageStateDir(vault)).isDirectory()).toBe(true)
        expect(readPageState(vault, 'a')?.status).toBe(status as 'working')
        expect(readFileSync(theirs, 'utf8')).toBe(OLD)
        expect(readdirSync(join(vault, 'Private'))).toEqual(['a.json'])
    }
})

test('a .state kept outside the vault is still read, written and cleaned up', () => {
    const vault = makeVault()
    const mine = makeVault()
    writePage(vault, 'a', 'type: daemon-page\ntitle: A')
    symlinkSync(mine, pageStateDir(vault))
    markPageFailed(vault, '.daemon/pages/a.md')
    expect(readdirSync(mine)).toEqual(['a.json'])
    writeFileSync(join(mine, 'a.json'), OLD)
    expect(listDaemonPages(vault, 1)).toEqual([])
    expect(readdirSync(mine)).toEqual([])
})

test('no note is deleted where .daemon/pages is a link to a folder of the vault', () => {
    const vault = makeVault()
    mkdirSync(join(vault, 'Notes/.state'), { recursive: true })
    writeFileSync(join(vault, 'Notes/a.md'), 'mine')
    writeFileSync(join(vault, 'Notes/.state/a.json'), OLD)
    mkdirSync(join(vault, '.daemon'))
    symlinkSync(join(vault, 'Notes'), vaultPagesDir(vault))
    expect(listDaemonPages(vault, 1)).toEqual([])
    expect(() => archivePage(vault, '.daemon/pages/a.md')).toThrow('is a link to another folder')
    expect(readFileSync(join(vault, 'Notes/a.md'), 'utf8')).toBe('mine')
})

/** A vault whose `.daemon/pages` leads to a folder a rule hides, in the vault or kept outside it. */
function vaultWithHiddenPages(where: 'inside' | 'outside'): { vault: string; hidden: string } {
    const vault = makeVault()
    const hidden = where === 'inside' ? join(vault, 'Private') : makeVault()
    mkdirSync(hidden, { recursive: true })
    if (where === 'outside') symlinkSync(hidden, join(vault, 'Private'))
    writeFileSync(join(hidden, 'diary.md'), '---\ntitle: Secret\nactions:\n  - id: go\n    label: Go\n    prompt: x\n---\nmine')
    writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  Private: hidden\n')
    mkdirSync(join(vault, '.daemon'))
    symlinkSync(hidden, vaultPagesDir(vault))
    return { vault, hidden }
}

test.each(['inside', 'outside'] as const)('notes of a hidden folder %s the vault are no pages: not listed, pressed, answered or added to', where => {
    const { vault, hidden } = vaultWithHiddenPages(where)
    const diary = '.daemon/pages/diary.md'
    expect(listDaemonPages(vault, 7)).toEqual([])
    expect(() => resolvePage(vault, diary, 'go')).toThrow('page not found')
    expect(() => replyToPage(vault, diary, 'go')).toThrow('page not found')
    expect(() => createDaemonPage(vault, { slug: 'new' })).toThrow('is a link to another folder')
    expect(readdirSync(hidden)).toEqual(['diary.md'])
})

test('pages kept in a folder of their own outside the vault are listed, made and pressed', () => {
    const vault = makeVault()
    const mine = makeVault()
    mkdirSync(join(vault, '.daemon'))
    symlinkSync(mine, vaultPagesDir(vault))
    createDaemonPage(vault, { slug: 'a', actions: [{ id: 'no', label: 'No', kind: 'default' }] })
    expect(readdirSync(mine)).toEqual(['a.md'])
    resolvePage(vault, '.daemon/pages/a.md', 'no')
    expect(listDaemonPages(vault, 7).map(p => [p.slug, p.status])).toEqual([['a', 'dismissed']])
})

test('createDaemonPage takes the place of a link to nothing, and never of a file', () => {
    const vault = makeVault()
    const elsewhere = join(vault, 'made.md')
    mkdirSync(vaultPagesDir(vault), { recursive: true })
    symlinkSync(elsewhere, join(vaultPagesDir(vault), 'a.md'))
    createDaemonPage(vault, { slug: 'a', body: 'first' })
    expect(existsSync(elsewhere)).toBe(false)
    expect(() => createDaemonPage(vault, { slug: 'a', body: 'second' })).toThrow('already exists')
    expect(readFileSync(join(vaultPagesDir(vault), 'a.md'), 'utf8')).toContain('first')
    expect(readdirSync(vaultPagesDir(vault))).toEqual(['a.md'])
    // another process made the file since the check
    expect(standIn(vaultPagesDir(vault), () => createHere('a.md', 'x'))).toBe(false)
})

test('no page lands in a hidden folder while a script swaps .daemon/pages for a link to it', async () => {
    const vault = makeVault()
    const hidden = join(vault, 'Private')
    mkdirSync(hidden)
    mkdirSync(vaultPagesDir(vault), { recursive: true })
    const swap = `const f=require('fs'),p=${JSON.stringify(vaultPagesDir(vault))},h=${JSON.stringify(hidden)};f.symlinkSync(h,p+'.l');console.log('on');const end=Date.now()+20000;while(Date.now()<end){try{f.renameSync(p,p+'.d');f.renameSync(p+'.l',p);f.renameSync(p,p+'.l');f.renameSync(p+'.d',p)}catch{try{f.lstatSync(p).isSymbolicLink()&&f.renameSync(p,p+'.l')}catch{}try{f.renameSync(p+'.d',p)}catch{}}}`
    const script = spawn(process.execPath, ['-e', swap], { stdio: ['ignore', 'pipe', 'ignore'] })
    try {
        await new Promise(r => script.stdout!.once('data', r))
        let made = 0
        for (let i = 0; i < 6000; i++) {
            try {
                createDaemonPage(vault, { slug: `p${i}` })
                made++
            } catch {
                // refused while the link was there
            }
        }
        expect(made).toBeGreaterThan(0)
        expect(readdirSync(hidden).filter(n => n.endsWith('.md'))).toEqual([])
    } finally {
        script.kill('SIGKILL')
    }
}, 30_000)

test('a write for an agent is judged by the folder it stands in, not only by the path', () => {
    const vault = makeVault()
    const outside = makeVault()
    mkdirSync(join(vault, '.daemon'))
    symlinkSync(outside, vaultPagesDir(vault))
    try {
        guardOutsideWrites({ vaults: [vault] })
        expect(() => changeInKept(vault, '.daemon/pages', 'a.md', () => createHere('a.md', 'x'))).toThrow('outside the vault')
        expect(readdirSync(outside)).toEqual([])
    } finally {
        unguardOutsideWrites()
    }
})

test('a press never writes over a file of the person in a linked .state', () => {
    const theirs = ['{"name":"mine","version":"1.0.0"}', '{"status":"done","total":3}', 'not json', '[]']
    for (const text of theirs) {
        const vault = makeVault()
        const mine = makeVault()
        const actions = 'actions:\n  - id: no\n    label: No\n  - id: go\n    label: Go\n    prompt: x'
        writePage(vault, 'package', `type: daemon-page\n${actions}`)
        writeFileSync(join(mine, 'package.json'), text)
        symlinkSync(mine, pageStateDir(vault))
        const page = '.daemon/pages/package.md'
        const answers = [() => resolvePage(vault, page, 'no'), () => resolvePage(vault, page, 'go'), () => replyToPage(vault, page, 'yes'), () => markPageFailed(vault, page)]
        for (const answer of answers) {
            try {
                answer()
            } catch (e) {
                expect(String(e)).toContain('package.json')
            }
            expect(readFileSync(join(mine, 'package.json'), 'utf8')).toBe(text)
        }
        expect(existsSync(pageTriggerDir(vault))).toBe(false)
        archivePage(vault, page)
        expect(readdirSync(mine)).toEqual(['package.json'])
        expect(readFileSync(join(mine, 'package.json'), 'utf8')).toBe(text)
    }
})

test('half a state in the own .state folder is written anew', () => {
    const vault = makeVault()
    writePage(vault, 'a', 'type: daemon-page\nactions:\n  - id: no\n    label: No')
    mkdirSync(pageStateDir(vault), { recursive: true })
    writeFileSync(join(pageStateDir(vault), 'a.json'), '{"sta')
    expect(resolvePage(vault, '.daemon/pages/a.md', 'no').status).toBe('dismissed')
    expect(readPageState(vault, 'a')?.status).toBe('dismissed')
    writeKept(vault, '.daemon/pages/.state', 'a.json', '{}', () => false)
    expect(readFileSync(join(pageStateDir(vault), 'a.json'), 'utf8')).toBe('{}')
})

test('a note that hides itself is no page in a folder kept outside, and is not deleted either', () => {
    const vault = makeVault()
    const outside = makeVault()
    mkdirSync(join(vault, '.daemon'))
    symlinkSync(outside, vaultPagesDir(vault))
    const old = JSON.stringify({ status: 'done', completedAt: '2020-01-01T00:00:00Z' })
    writePage(vault, 'open', 'title: Open')
    const closed = { own: '---\nvisibility: hidden\n---\nmine', chat: '---\nvisibility: chat-only\n---\nmine', broken: '---\nvisibility: hidden\n: [\n---\nmine', base: '{"type":"base","visibility":"hidden"}' }
    for (const [slug, text] of Object.entries(closed)) {
        writeFileSync(join(outside, `${slug}.md`), text)
        writeState(vault, slug, JSON.parse(old))
    }
    expect(listDaemonPages(vault, 1).map(p => p.slug)).toEqual(['open'])
    for (const [slug, text] of Object.entries(closed)) {
        expect(readPageFile(vault, slug)).toBeNull()
        expect(writePageDraft(vault, slug, () => 'x')).toBe(false)
        expect(() => archivePage(vault, `.daemon/pages/${slug}.md`)).toThrow('not found')
        expect(readFileSync(join(outside, `${slug}.md`), 'utf8')).toBe(text)
    }
})

test('clearing away an old page never deletes a note of its name when a link takes the folder’s place', async () => {
    const vault = makeVault()
    const outside = makeVault()
    writePage(vault, 'diary', 'title: Page')
    writeState(vault, 'diary', { status: 'done', completedAt: '2020-01-01T00:00:00Z' })
    writeFileSync(join(outside, 'diary.md'), 'mine')
    const script = spawn(process.execPath, [join(import.meta.dir, 'support/linkSwapper.ts'), vaultPagesDir(vault), outside])
    try {
        await new Promise(r => script.stdout.once('data', r))
        for (let i = 0; i < 6000; i++) {
            listDaemonPages(vault, 1)
            expect(existsSync(join(outside, 'diary.md'))).toBe(true)
        }
    } finally {
        script.kill('SIGKILL')
    }
}, 30_000)

test('an empty state, as a power cut leaves, is written anew in a linked .state', () => {
    const vault = makeVault()
    const outside = makeVault()
    writePage(vault, 'a', 'type: daemon-page\nactions:\n  - id: no\n    label: No')
    symlinkSync(outside, pageStateDir(vault))
    writeFileSync(join(outside, 'a.json'), '\0\0')
    expect(resolvePage(vault, '.daemon/pages/a.md', 'no').status).toBe('dismissed')
})

test('moving or deleting a page leaves a file of the person in a linked .state', () => {
    const vault = makeVault()
    const mine = makeVault()
    writeFileSync(join(mine, 'package.json'), '{"name":"mine"}')
    writePage(vault, 'a', 'title: A')
    writePage(vault, 'b', 'title: B')
    symlinkSync(mine, pageStateDir(vault))
    writeState(vault, 'a', { status: 'pending' })
    moveEntry(vault, '.daemon/pages/a.md', '.daemon/pages/package.md')
    expect(readFileSync(join(mine, 'package.json'), 'utf8')).toBe('{"name":"mine"}')
    deleteEntry(vault, '.daemon/pages/package.md')
    expect(readFileSync(join(mine, 'package.json'), 'utf8')).toBe('{"name":"mine"}')
    writeState(vault, 'b', { status: 'pending' })
    moveEntry(vault, '.daemon/pages/b.md', '.daemon/pages/c.md')
    expect(readdirSync(mine).sort()).toEqual(['a.json', 'c.json', 'package.json'])
})

test('a page in a second vault’s folder outside is judged by what that vault’s person allowed', () => {
    const [a, b, outside] = [makeVault(), makeVault(), makeVault()]
    mkdirSync(join(b, '.daemon'))
    symlinkSync(outside, vaultPagesDir(b))
    allowAlways(b, realpathSync(outside), true)
    try {
        guardOutsideWrites({ vaults: [a, b] })
        expect(createDaemonPage(b, { slug: 'x' }).slug).toBe('x')
        expect(existsSync(join(outside, 'x.md'))).toBe(true)
    } finally {
        unguardOutsideWrites()
    }
})
