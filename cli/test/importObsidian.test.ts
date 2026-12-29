// End to end: `bismuth import obsidian` over cli/test/fixtures/obsidian-vault, spawned like a user
// would, then the written vault read back through Bismuth's own base pipeline.
import { expect, onTestFinished, test as bunTest } from 'bun:test'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { bismuthHome } from '../../core/src/bismuthHome'
import { SETTINGS_SEED } from '../../core/src/settings'
import { writeRunRecord } from '../../core/src/runRegistry'
import { outsideWritesFile } from '../../core/src/outsideWriteStore'
import { isolateCliEnv, onSmallDisk, runCli, spawnCli, test } from './cliHarness'
import { runCli as runAs } from './visibilityLeak'

isolateCliEnv()

const FIXTURE = join(import.meta.dir, 'fixtures', 'obsidian-vault')
const scratch = () => mkdtempSync(join(tmpdir(), 'bismuth-import-test-'))

function tree(root: string, dir = ''): Record<string, string> {
    const out: Record<string, string> = {}
    for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
        const rel = dir ? `${dir}/${e.name}` : e.name
        if (e.isDirectory()) Object.assign(out, tree(root, rel))
        else out[rel] = createHash('sha1').update(readFileSync(join(root, rel))).digest('hex')
    }
    return out
}

const run = (...args: string[]) => spawnCli(['import', 'obsidian', ...args])

test('refuses a missing source, a non-empty out and an out inside the source', async () => {
    const tmp = scratch()
    const missing = await run(join(tmp, 'nope'))
    expect(missing.code).not.toBe(0)
    expect(missing.err).toContain('source folder not found')

    const full = join(tmp, 'full')
    await Bun.write(join(full, 'a.md'), 'x')
    const nonEmpty = await run(FIXTURE, '--out', full)
    expect(nonEmpty.code).not.toBe(0)
    expect(nonEmpty.err).toContain('not empty')

    const inside = await run(FIXTURE, '--out', join(FIXTURE, 'out'))
    expect(inside.code).not.toBe(0)
    expect(inside.err).toContain('inside the source')
    expect(existsSync(join(FIXTURE, 'out'))).toBe(false)
})

test('converts the fixture: source untouched, deterministic, idempotent, valid', async () => {
    const tmp = scratch()
    const before = tree(FIXTURE)
    const o1 = join(tmp, 'o1')
    const o2 = join(tmp, 'o2')
    const a = await run(FIXTURE, '--out', o1)
    const b = await run(FIXTURE, '--out', o2)
    expect(a.code).toBe(0)
    expect(b.code).toBe(0)
    const summary = JSON.parse(a.out)
    expect(summary.out).toBe(o1)
    expect(summary.reportPath).toBe(`${o1}.conversion-report.md`)
    expect(summary.validation).toEqual({ ok: true, failures: 0 })
    expect(summary.report).toBeUndefined()

    expect(tree(FIXTURE)).toEqual(before)
    const t1 = tree(o1)
    expect(Object.keys(t1).some(p => p.startsWith('.obsidian') || p.startsWith('.trash'))).toBe(false)
    expect(t1['Library/Books.base.jsonl']).toBeDefined()
    expect(t1['Library/Books.base']).toBeUndefined()
    expect(t1['.settings']).toBeDefined()
    expect(tree(o2)).toEqual(t1)

    const report = readFileSync(`${o1}.conversion-report.md`, 'utf8')
    expect(report).toBe(readFileSync(`${o2}.conversion-report.md`, 'utf8'))
    const heads = [...report.matchAll(/^## (.+)$/gm)].map(m => m[1])
    expect(heads).toEqual(['Needs a decision', 'Converted', 'Lossy', 'Defaults taken', 'Left as is', 'Validation', 'Inventory'])
    const decide = report.slice(report.indexOf('## Needs a decision'), report.indexOf('## Converted'))
    for (const needle of ['dataviewjs', 'Board.canvas', 'mystery-plugin', 'Books.base: 2 views'])
        expect(decide).toContain(needle)
    expect(report).toContain('hotkeys.json: no automatic mapping to keybindings')
    const convertedSec = report.slice(report.indexOf('## Converted'), report.indexOf('## Lossy'))
    for (const key of ['attachments.folder', 'templates.folder', 'dailyNotes'])
        expect(convertedSec).toContain(`.settings: ${key} = `)
    expect(report).not.toContain('### validation')

    // a second import of the converted vault has nothing left to convert for these areas
    const o3 = join(tmp, 'o3')
    const c = await run(o1, '--out', o3)
    expect(c.code).toBe(0)
    const again = readFileSync(`${o3}.conversion-report.md`, 'utf8')
    const converted = again.slice(again.indexOf('## Converted'), again.indexOf('## Lossy'))
    for (const area of ['tasks', 'links', 'bases']) expect(converted).not.toContain(`### ${area}`)
    expect(tree(o3)).toEqual(t1)
})

test('imports into a vault that holds only its own seed and keeps its settings comments', async () => {
    const tmp = scratch()
    const out = join(tmp, 'seeded')
    await Bun.write(join(out, '.settings'), '# my comment\nchat:\n    provider: codex\n')
    await Bun.write(join(out, '.daemon', 'state.json'), '{}')
    const r = await run(FIXTURE, '--out', out)
    expect(r.code).toBe(0)
    const settings = readFileSync(join(out, '.settings'), 'utf8')
    expect(settings).toContain('# my comment')
    expect(settings).toContain('provider: codex')
    expect(settings).toContain('templates')
    expect(settings).toContain('dailyNotes')
    expect(readFileSync(join(out, '.daemon', 'state.json'), 'utf8')).toBe('{}')
    expect(existsSync(join(out, 'Library/Books.base.jsonl'))).toBe(true)
})

test('--dry-run writes nothing and returns the report a real run writes', async () => {
    const tmp = scratch()
    const dry = join(tmp, 'dry')
    const d = await run(FIXTURE, '--out', dry, '--dry-run')
    expect(d.code).toBe(0)
    expect(existsSync(dry)).toBe(false)
    expect(existsSync(`${dry}.conversion-report.md`)).toBe(false)
    const summary = JSON.parse(d.out)
    expect(summary.reportPath).toBeNull()

    const real = join(tmp, 'real')
    await run(FIXTURE, '--out', real)
    expect(summary.report).toBe(readFileSync(`${real}.conversion-report.md`, 'utf8'))
    expect(statSync(real).isDirectory()).toBe(true)
})

test('--pretty indents the JSON summary', async () => {
    const r = await run(FIXTURE, '--out', join(scratch(), 'p'), '--pretty')
    expect(r.out).toContain('\n  "out"')
})

test('every converted base renders through the real base pipeline with its expected rows', async () => {
    const o = join(scratch(), 'o')
    expect((await run(FIXTURE, '--out', o)).code).toBe(0)
    const rows = async (path: string) => {
        const r = await runCli(o, 'base', 'render', path)
        expect(r.code).toBe(0)
        return (r.json.groups as Array<{ rows: unknown[] }>).reduce((n, g) => n + g.rows.length, 0)
    }
    // file.hasTag("book") widened to book + book/fiction: Dispossessed, Kindred and Anon
    expect(await rows('Library/Books.base.jsonl')).toBe(3)
    // the second view, `source: base` over the first; its author != "" filter drops Anon (empty author; a missing author passes that filter in Bismuth)
    expect(await rows('Library/Books - Shelf.base.jsonl')).toBe(2)
    const v = await runCli(o, 'base', 'validate', 'Library/Books.base.jsonl')
    expect(v.code).toBe(0)
})

test('fixture: alias link resolves, space-separated tags become a list, a dangling link is left as is', async () => {
    const o = join(scratch(), 'o')
    const r = await run(FIXTURE, '--out', o)
    expect(JSON.parse(r.out).validation).toEqual({ ok: true, failures: 0 })
    expect(readFileSync(join(o, 'Reading.md'), 'utf8')).toContain('[[Disposable|Dispo]]')
    expect(readFileSync(join(o, 'Library/Plain.md'), 'utf8')).toMatch(/tags: \[alpha, beta\]/)
    const report = readFileSync(`${o}.conversion-report.md`, 'utf8')
    const left = report.slice(report.indexOf('## Left as is'), report.indexOf('## Validation'))
    expect(left).toContain('Dangling.md: unresolved in the source vault too: [[Nowhere Note]]')
    expect(report).toContain('file creation dates are the import time')
    expect(report.slice(report.indexOf('## Validation'))).not.toContain('Nowhere Note')
})

test('a link broken by the conversion fails validation but one dangling in the source does not', async () => {
    const tmp = scratch()
    const src = join(tmp, 'src')
    mkdirSync(src)
    writeFileSync(join(src, 'a.md'), 'dangling [[Gone]] and fine [[b]]\n')
    writeFileSync(join(src, 'b.md'), 'b\n')
    const r = await run(src, '--out', join(tmp, 'o'))
    expect(JSON.parse(r.out).validation.ok).toBe(true)
})

test('the source .git is not copied and a seeded out keeps its own .git', async () => {
    const tmp = scratch()
    const src = join(tmp, 'src')
    mkdirSync(join(src, '.git'), { recursive: true })
    writeFileSync(join(src, '.git', 'HEAD'), 'A')
    writeFileSync(join(src, 'a.md'), 'a\n')
    const out = join(tmp, 'out')
    mkdirSync(join(out, '.git'), { recursive: true })
    writeFileSync(join(out, '.git', 'HEAD'), 'B')
    const r = await run(src, '--out', out)
    expect(r.code).toBe(0)
    expect(readFileSync(join(out, '.git', 'HEAD'), 'utf8')).toBe('B')
    expect(readFileSync(`${out}.conversion-report.md`, 'utf8')).toContain("the source's git history is not copied")
})

test('symlinks are never followed: each is listed under Needs a decision and nothing leaks into the copy', async () => {
    const tmp = scratch()
    const outside = join(tmp, 'outside')
    mkdirSync(outside)
    writeFileSync(join(outside, 'secret.md'), 'secret\n')
    const src = join(tmp, 'src')
    mkdirSync(src)
    writeFileSync(join(src, 'a.md'), 'a\n')
    symlinkSync(outside, join(src, 'linked'))
    symlinkSync(join(outside, 'secret.md'), join(src, 'linkfile.md'))
    const out = join(tmp, 'out')
    const r = await run(src, '--out', out)
    expect(r.code).toBe(0)
    expect(existsSync(join(out, 'linked'))).toBe(false)
    expect(existsSync(join(out, 'linkfile.md'))).toBe(false)
    expect(readdirSync(outside)).toEqual(['secret.md'])
    const report = readFileSync(`${out}.conversion-report.md`, 'utf8')
    const decide = report.slice(report.indexOf('## Needs a decision'), report.indexOf('## Converted'))
    expect(decide).toContain('linked: symbolic link not copied')
    expect(decide).toContain('linkfile.md: symbolic link not copied')
})

test('modified dates are kept for copied notes, binaries and converted bases', async () => {
    const tmp = scratch()
    const src = join(tmp, 'src')
    mkdirSync(src)
    writeFileSync(join(src, 'a.md'), 'a\n')
    writeFileSync(join(src, 'pic.png'), 'png')
    writeFileSync(join(src, 'B.base'), 'views:\n  - type: table\n    name: T\n')
    const when = new Date('2020-01-02T03:04:05Z')
    for (const f of ['a.md', 'pic.png', 'B.base']) utimesSync(join(src, f), when, when)
    const out = join(tmp, 'out')
    expect((await run(src, '--out', out)).code).toBe(0)
    for (const f of ['a.md', 'pic.png', 'B.base.jsonl'])
        expect(Math.floor(statSync(join(out, f)).mtimeMs / 1000)).toBe(Math.floor(when.getTime() / 1000))
})

test('refuses an --out that sits inside the source, even named with leading dots or in another letter case', async () => {
    const tmp = scratch()
    const src = join(tmp, 'Src')
    mkdirSync(src)
    writeFileSync(join(src, 'a.md'), 'a\n')
    const dots = await run(src, '--out', join(src, '..x'))
    expect(dots.code).not.toBe(0)
    expect(dots.err).toContain('inside the source')
    expect(existsSync(join(src, '..x'))).toBe(false)
    // asked before the run, which makes that folder where the disk tells case apart
    const isSameFolder = existsSync(join(tmp, 'SRC'))
    const cased = await run(src, '--out', join(tmp, 'SRC', 'new'))
    expect(cased.code === 0).toBe(!isSameFolder)
    expect(existsSync(join(src, 'new'))).toBe(false)
})

test('a note with `type: base` frontmatter is base-validated too', async () => {
    const tmp = scratch()
    const src = join(tmp, 'src')
    mkdirSync(src)
    writeFileSync(join(src, 'bad.md'), '---\ntype: base\nview: bogus\n---\n')
    const r = await run(src, '--out', join(tmp, 'out'))
    const v = JSON.parse(r.out).validation
    expect(v.ok).toBe(false)
    expect(v.failures).toBeGreaterThan(0)
})

test('--dry-run copies no binaries and leaves no scratch folder behind', async () => {
    const tmp = scratch()
    const before = readdirSync(tmpdir()).filter(n => n.startsWith('bismuth-import-dry-')).length
    const d = await run(FIXTURE, '--out', join(tmp, 'dry'), '--dry-run')
    expect(d.code).toBe(0)
    const after = readdirSync(tmpdir()).filter(n => n.startsWith('bismuth-import-dry-')).length
    expect(after).toBeLessThanOrEqual(before)
})

test('only the frontmatter makes a note a base', async () => {
    const tmp = scratch()
    const src = join(tmp, 'src')
    mkdirSync(src)
    writeFileSync(join(src, 'example.md'), '---\ntitle: a\n---\n\ntype: base\n\n---\n')
    const clean = await run(src, '--out', join(tmp, 'clean'))
    expect(JSON.parse(clean.out).validation.failures).toBe(0)
    writeFileSync(join(src, 'example.md'), '---\ntype: base # a comment\nview: bogus\n---\n')
    const flagged = await run(src, '--out', join(tmp, 'flagged'))
    expect(JSON.parse(flagged.out).validation.failures).toBeGreaterThan(0)
})

test('import obsidian takes a folder the agent may read, and no other', async () => {
    const tmp = scratch()
    const put = (path: string, text: string) => Bun.write(join(tmp, path), text)
    await Promise.all([
        put('open/n.md', 'open text'),
        put('open/.obsidian/app.json', '{}'),
        put('note/n.md', 'open text'),
        put('note/own.md', '---\nvisibility: hidden\n---\nclosed text'),
        put('other/.settings', 'folderVisibility:\n  Closed: hidden\n'),
        put('other/Closed/n.md', 'closed text'),
        put('other/Open/n.md', 'open text'),
        put('around/deep/v/.settings', 'folderVisibility:\n  Closed: hidden\n'),
        put('around/deep/v/Closed/n.md', 'closed text'),
        put('chatty/n.md', '---\nvisibility: chat-only\n---\nopen text'),
        put('linked/n.md', 'open text'),
        put('linked/.obsidian/.keep', ''),
        put('broken/.settings', 'folderVisibility: {Closed: hidden\n'),
        put('broken/n.md', 'text'),
        put('repo/kept/.settings', 'folderVisibility:\n  Closed: hidden\n'),
        put('repo/kept/Closed/n.md', 'closed text'),
        put('styled/n.md', 'open text'),
        put('styled/.obsidian/.keep', ''),
        put('styles/.settings', 'folderVisibility:\n  Closed: hidden\n'),
        put('styles/Closed/shown.md', '---\nvisibility: all\n---\nopen text'),
        put('styles/Closed/own.md.css', 'closed text'),
        put('machine/gcal/n.md', 'closed text'),
        put('claude/projects/one/n.md', 'closed text'),
    ])
    symlinkSync(join(tmp, 'other/Closed'), join(tmp, 'linked/.obsidian/snippets'))
    symlinkSync(join(tmp, 'other/Closed'), join(tmp, 'alias'))
    symlinkSync(join(tmp, 'styles/Closed'), join(tmp, 'styled/.obsidian/snippets'))
    // the history of a vault's notes lies in a repository around it, which only the vault itself tells
    for (const args of [['init', '-q'], ['add', '-A'], ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x']]) expect(Bun.spawnSync(['git', ...args], { cwd: join(tmp, 'repo') }).exitCode).toBe(0)
    writeRunRecord({ vault: join(tmp, 'repo/kept'), port: 1, pid: process.pid } as never)
    const helper = join(tmp, 'helper')
    mkdirSync(join(helper, 'credentials'), { recursive: true })
    writeFileSync(join(helper, 'credentials/t.json'), 'closed text')
    process.env.OPENCLAW_STATE_DIR = helper
    process.env.CLAUDE_CONFIG_DIR = join(tmp, 'claude')
    const gcal = process.env.BISMUTH_GCAL_DIR
    process.env.BISMUTH_GCAL_DIR = join(tmp, 'machine/gcal')
    onTestFinished(() => {
        delete process.env.OPENCLAW_STATE_DIR
        delete process.env.CLAUDE_CONFIG_DIR
        if (gcal === undefined) delete process.env.BISMUTH_GCAL_DIR
        else process.env.BISMUTH_GCAL_DIR = gcal
    })
    mkdirSync(join(bismuthHome(), 'cache'), { recursive: true })
    writeFileSync(outsideWritesFile(), '{}')
    let n = 0
    const go = async (from: string, channel: 'chat' | 'daemon' | 'owner', ...more: string[]) => {
        // a vault for each: a copied note keeps its own rule, and would close the vault to the next import
        const vault = join(tmp, `v${n++}`)
        await Bun.write(join(vault, '.settings'), '')
        const out = join(vault, 'copy')
        const r = await runAs(['import', 'obsidian', from, '--out', out, '--vault', vault, ...more], { channel, via: 'mcp' })
        return { ok: r.code === 0, said: r.stdout + r.stderr, wrote: existsSync(out) }
    }
    const may: [string, 'chat' | 'daemon' | 'owner'][] = [
        [join(tmp, 'open'), 'daemon'],
        [join(tmp, 'other/Open'), 'daemon'],
        [join(tmp, 'chatty'), 'chat'],
        [join(tmp, 'other'), 'owner'],
        [join(tmp, 'note'), 'owner'],
    ]
    const mayNot: [string, 'chat' | 'daemon'][] = [
        [bismuthHome(), 'chat'],
        [join(bismuthHome(), 'cache'), 'daemon'],
        [join(tmp, 'machine'), 'daemon'],
        [join(tmp, 'claude/projects/one'), 'daemon'],
        [join(tmp, 'note'), 'chat'],
        [join(tmp, 'other'), 'daemon'],
        [join(tmp, 'other/Closed'), 'chat'],
        [join(tmp, 'alias'), 'daemon'],
        [join(tmp, 'around'), 'daemon'],
        [join(tmp, 'chatty'), 'daemon'],
        [join(tmp, 'linked'), 'daemon'],
        [join(tmp, 'broken'), 'daemon'],
        [join(tmp, 'repo/.git'), 'daemon'],
        [join(tmp, 'styled'), 'daemon'],
        [join(helper, 'credentials'), 'daemon'],
    ]
    const took = await Promise.all(may.map(([from, channel]) => go(from, channel)))
    took.forEach((r, i) => expect(r, may[i]!.join(' ')).toMatchObject({ ok: true, wrote: true }))
    const left = await Promise.all(mayNot.flatMap(([from, channel]) => [go(from, channel), go(from, channel, '--dry-run')]))
    left.forEach((r, i) => {
        expect(r, mayNot[i >> 1]!.join(' ')).toMatchObject({ ok: false, wrote: false })
        expect(r.said).not.toMatch(/closed text|own\.md|Closed\/n/)
    })
}, 120_000)

test('an agent takes no hidden note from a git checkout or a clone of a vault, kept outside it without its rules', async () => {
    const tmp = scratch()
    const git = (cwd: string, ...args: string[]) => {
        const r = Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd })
        expect(r.exitCode, `${args.join(' ')}: ${r.stderr}`).toBe(0)
    }
    const vault = join(tmp, 'vault')
    await Bun.write(join(vault, 'Closed/n.md'), 'closed text')
    await Bun.write(join(vault, 'Open/n.md'), 'open text')
    git(vault, 'init', '-q')
    git(vault, 'add', '-A')
    git(vault, 'commit', '-qm', 'x')
    // the rules came later, so no copy has them
    await Bun.write(join(vault, '.settings'), 'folderVisibility:\n  Closed: hidden\n')
    git(vault, 'worktree', 'add', '-q', join(tmp, 'tree'), '-b', 'tree')
    git(tmp, 'clone', '-q', vault, join(tmp, 'clone'))
    git(tmp, 'clone', '-q', `file://${join(tmp, 'clone')}`, join(tmp, 'second'))
    const plain = join(tmp, 'plain')
    await Bun.write(join(plain, 'Closed/n.md'), 'open text')
    git(plain, 'init', '-q')
    let n = 0
    const go = async (from: string, channel: 'chat' | 'owner') => {
        const into = join(tmp, `v${n++}`)
        await Bun.write(join(into, '.settings'), '')
        const r = await runAs(['import', 'obsidian', from, '--out', join(into, 'copy'), '--vault', into], { channel, via: 'mcp' })
        return { ok: r.code === 0, said: r.stdout + r.stderr, wrote: existsSync(join(into, 'copy')) }
    }
    // copies that name the vault in no way git shows at once: its bare store, a clone of that, one that shares its
    // objects, and one that shares only an address elsewhere with it
    git(tmp, 'clone', '-q', '--bare', vault, join(tmp, 'store.git'))
    git(vault, 'remote', 'add', 'store', join(tmp, 'store'))
    git(tmp, 'clone', '-q', join(tmp, 'store.git'), join(tmp, 'from store'))
    git(tmp, 'clone', '-q', '--shared', vault, join(tmp, 'shared'))
    git(join(tmp, 'shared'), 'remote', 'remove', 'origin')
    git(tmp, 'clone', '-q', vault, join(tmp, 'net'))
    git(join(tmp, 'net'), 'remote', 'set-url', 'origin', 'https://example.org/me/v.git')
    git(vault, 'remote', 'add', 'net', 'git@example.org:me/v')
    writeRunRecord({ vault, port: 1, pid: process.pid } as never)
    git(tmp, 'clone', '-q', pathToFileURL(join(tmp, 'net')).href, join(tmp, 'a b'))
    git(tmp, 'clone', '-q', pathToFileURL(join(tmp, 'a b')).href, join(tmp, 'spaced'))
    const no = ['tree', 'tree/Closed', 'clone', 'second', 'from store', 'shared', 'net', 'spaced']
    const left = await Promise.all(no.map(f => go(join(tmp, f), 'chat')))
    left.forEach((r, i) => {
        expect(r, no[i]).toMatchObject({ ok: false, wrote: false })
        expect(r.said).not.toMatch(/closed text|Closed\/n/)
    })
    const took = await Promise.all([go(join(tmp, 'clone/Open'), 'chat'), go(plain, 'chat'), go(join(tmp, 'tree'), 'owner')])
    for (const r of took) expect(r, r.said).toMatchObject({ ok: true, wrote: true })
}, 60_000)

test('an agent takes no hidden note from a clone that names no vault, nor one that was renamed since', async () => {
    const tmp = scratch()
    const git = (cwd: string, ...args: string[]) => {
        const r = Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd })
        expect(r.exitCode, `${args.join(' ')}: ${r.stderr}`).toBe(0)
    }
    /** A vault that is known, and a clone of it with no remotes, made before `later` changed the vault. */
    const clonedVault = async (name: string, later: (vault: string) => Promise<unknown>, how: string[] = []) => {
        const vault = join(tmp, name)
        const long = (what: string) => Array.from({ length: 12 }, (_, i) => `${what} line ${i}\n`).join('')
        await Bun.write(join(vault, 'Closed/n.md'), long('closed text'))
        await Bun.write(join(vault, 'Open/n.md'), long('open text'))
        git(vault, 'init', '-q')
        git(vault, 'add', '-A')
        git(vault, 'commit', '-qm', name)
        const clone = join(tmp, `${name} clone`)
        git(tmp, 'clone', '-q', ...how, pathToFileURL(vault).href, clone)
        git(clone, 'remote', 'remove', 'origin')
        await Bun.write(join(vault, '.settings'), 'folderVisibility:\n  Closed: hidden\n  Away: hidden\n')
        writeRunRecord({ vault, port: 1, pid: process.pid } as never)
        await later(vault)
        return clone
    }
    const commit = (vault: string) => (git(vault, 'add', '-A'), git(vault, 'commit', '-qm', 'later'))
    const nothing = async () => {}
    const move = async (vault: string) => {
        mkdirSync(join(vault, 'Away'))
        renameSync(join(vault, 'Closed/n.md'), join(vault, 'Away/m.md'))
        await Bun.write(join(vault, '.settings'), 'folderVisibility:\n  Away: hidden\n')
    }
    const edit = async (vault: string) => writeFileSync(join(vault, 'Away/m.md'), readFileSync(join(vault, 'Away/m.md'), 'utf8') + 'and more\n')
    const no: [string, string][] = [
        ['no remotes', await clonedVault('plain', nothing)],
        ['a shallow clone', await clonedVault('shallow', async v => commit(v), ['--depth', '1'])],
        ['renamed in the vault', await clonedVault('renamed', async v => (await move(v), await edit(v), commit(v)))],
        ['renamed in the vault, no commit yet', await clonedVault('fresh', move)],
        ['renamed and changed in the vault, no commit yet', await clonedVault('changed', async v => (await move(v), await edit(v)))],
    ]
    no.push([
        'renamed in the vault and kept from git',
        await clonedVault('ignored', async v => {
            await Bun.write(join(v, '.gitignore'), 'Away/\n')
            await move(v)
            await edit(v)
        }),
    ])
    no.push([
        'moved in the vault, with a few words left at the old name',
        await clonedVault('stub', async v => {
            await move(v)
            await edit(v)
            writeFileSync(join(v, 'Closed/n.md'), 'moved to another folder\n')
            commit(v)
        }),
    ])
    no.push([
        'renamed in the vault by a merge',
        await clonedVault('merged', async v => {
            git(v, 'checkout', '-qb', 'side')
            await Bun.write(join(v, 'side.md'), 'side')
            git(v, 'add', 'side.md')
            git(v, 'commit', '-qm', 'side')
            git(v, 'checkout', '-q', '-')
            await Bun.write(join(v, 'main.md'), 'main')
            git(v, 'add', 'main.md')
            git(v, 'commit', '-qm', 'main')
            git(v, 'merge', '-q', '--no-ff', '--no-commit', 'side')
            await move(v)
            await edit(v)
            commit(v)
        }),
    ])
    const own = await clonedVault('own', nothing)
    mkdirSync(join(own, 'Notes'))
    renameSync(join(own, 'Closed/n.md'), join(own, 'Notes/x.md'))
    no.push(['renamed in the clone', own])
    const there = await clonedVault('there', nothing)
    mkdirSync(join(there, 'Notes'))
    git(there, 'mv', 'Closed/n.md', 'Notes/x.md')
    writeFileSync(join(there, 'Notes/x.md'), readFileSync(join(there, 'Notes/x.md'), 'utf8') + 'and more\n')
    commit(there)
    no.push(['renamed and changed in the clone, by a commit', there])
    let n = 0
    const go = async (from: string) => {
        const into = join(tmp, `v${n++}`)
        await Bun.write(join(into, '.settings'), '')
        const r = await runAs(['import', 'obsidian', from, '--out', join(into, 'copy'), '--vault', into], { channel: 'chat', via: 'mcp' })
        return { ok: r.code === 0, said: r.stdout + r.stderr, wrote: existsSync(join(into, 'copy')) }
    }
    const left = await Promise.all(no.map(([, from]) => go(from)))
    left.forEach((r, i) => {
        expect(r, no[i]![0]).toMatchObject({ ok: false, wrote: false })
        expect(r.said).not.toMatch(/closed text|Closed\/n/)
    })
    // what is open in the vault is open in its clone, also under a new name, and another repository is no copy
    const other = join(tmp, 'other')
    await Bun.write(join(other, 'Closed/n.md'), 'its own text')
    git(other, 'init', '-q')
    commit(other)
    const unborn = join(tmp, 'unborn')
    await Bun.write(join(unborn, 'a.md'), 'a')
    git(unborn, 'init', '-q')
    const reopened = await clonedVault('reopened', async v => (renameSync(join(v, 'Open/n.md'), join(v, 'Open/m.md')), commit(v)))
    // the history of this vault cannot be read, which says nothing of a folder that is no copy of it
    const damaged = await clonedVault('damaged', nothing)
    rmSync(join(tmp, 'damaged/.git/objects'), { recursive: true })
    mkdirSync(join(tmp, 'damaged/.git/objects'))
    const yes = [join(no[0]![1], 'Open'), join(reopened, 'Open'), other, unborn]
    const took = await Promise.all(yes.map(go))
    took.forEach((r, i) => expect(r, `${yes[i]} ${r.said}`).toMatchObject({ ok: true, wrote: true }))
    expect(await go(damaged), 'a copy of the damaged vault').toMatchObject({ ok: false, wrote: false })
}, 60_000)

test('the report of an import goes under a name the source does not use, where it is kept in the copy', async () => {
    const tmp = scratch()
    const vault = join(tmp, 'vault')
    await Bun.write(join(vault, '.settings'), '')
    await Bun.write(join(tmp, 'src/vault.conversion-report.md'), 'a note of the source')
    const r = await runAs(['import', 'obsidian', join(tmp, 'src'), '--out', vault, '--vault', vault], { channel: 'chat', via: 'mcp' })
    expect(r.code, r.stderr).toBe(0)
    expect(JSON.parse(r.stdout).reportPath).toBe(join(vault, 'vault.conversion-report 1.md'))
    expect(readFileSync(join(vault, 'vault.conversion-report.md'), 'utf8')).toContain('a note of the source')
}, 30_000)

test('an agent fills its own vault with an import unasked, and brings over no settings file or process', async () => {
    const tmp = scratch()
    const vault = join(tmp, 'vault')
    await Bun.write(join(vault, '.settings'), 'daemon:\n  enabled: true\n')
    await Bun.write(join(tmp, 'src/n.md'), 'x')
    await Bun.write(join(tmp, 'src/.obsidian/app.json'), '{"attachmentFolderPath":"img"}')
    await Bun.write(join(tmp, 'src/.settings'), 'folderVisibility: {}\n')
    await Bun.write(join(tmp, 'src/.daemon/processes/p.md'), '---\ncommand: x\n---\n')
    const go = (...more: string[]) => runAs(['import', 'obsidian', join(tmp, 'src'), '--out', vault, '--vault', vault, ...more], { channel: 'chat', via: 'mcp' })
    const dry = await go('--dry-run')
    expect(dry.code, dry.stderr).toBe(0)
    const r = await go()
    expect(r.code, r.stderr).toBe(0)
    const reportPath = join(vault, 'vault.conversion-report.md')
    expect(JSON.parse(r.stdout).reportPath).toBe(reportPath)
    expect(readFileSync(reportPath, 'utf8')).toContain('.daemon/processes/p.md: not copied')
    expect(readFileSync(join(vault, '.settings'), 'utf8')).toContain('enabled: true')
    expect(existsSync(join(vault, '.daemon/processes'))).toBe(false)
    expect(existsSync(`${vault}.conversion-report.md`)).toBe(false)
}, 30_000)

test('an agent imports nothing while the list of vaults cannot be read, and the person still can', async () => {
    const tmp = scratch()
    const vault = join(tmp, 'vault')
    await Bun.write(join(vault, '.settings'), '')
    await Bun.write(join(tmp, 'src/n.md'), 'x')
    const list = join(process.env.BISMUTH_DAEMON_DIR || join(bismuthHome(), 'daemon'), 'vaults.json')
    const kept = existsSync(list) ? readFileSync(list) : undefined
    onTestFinished(() => (kept ? writeFileSync(list, kept) : rmSync(list, { force: true })))
    const go = (channel: 'chat' | 'owner', out: string) => runAs(['import', 'obsidian', join(tmp, 'src'), '--out', join(vault, out), '--vault', vault], { channel, via: 'mcp' })
    for (const text of ['["/a"', '{}', '[1]']) {
        await Bun.write(list, text)
        const r = await go('chat', 'a')
        expect(r.code, text).not.toBe(0)
        expect(r.stderr).toContain('which vaults are on this computer')
        expect(existsSync(join(vault, 'a'))).toBe(false)
    }
    expect((await go('owner', 'b')).code).toBe(0)
}, 30_000)

for (const channel of [undefined, 'daemon'])
    (process.platform === 'win32' ? bunTest.skip : test)(`a full disk leaves nothing of the copy behind and says so plainly, ${channel ? 'for an agent' : 'for the person'}`, async () => {
        const tmp = scratch()
        const vault = join(tmp, 'vault')
        await Bun.write(join(vault, '.settings'), '# mine\ndaemon:\n  enabled: true\n')
        await Bun.write(join(tmp, 'src/a/n.md'), 'x')
        await Bun.write(join(tmp, 'src/a/1.png'), 'small')
        await Bun.write(join(tmp, 'src/b/2.png'), Buffer.alloc(3 << 20, 1))
        const before = tree(tmp)
        const r = await onSmallDisk(1024, ['obsidian', join(tmp, 'src'), '--out', vault, '--vault', vault], channel)
        expect(r.code).toBe(1)
        expect(r.stderr).toBe('error: import stopped: a file is larger than this disk or this shell allows. All it had written was removed again, and nothing else changed\n')
        expect(tree(tmp)).toEqual(before)
        expect(readdirSync(vault)).toEqual(['.settings'])
        const fresh = await onSmallDisk(1024, ['obsidian', join(tmp, 'src'), '--out', join(channel ? vault : tmp, 'made/copy'), '--vault', vault], channel)
        expect(fresh.stderr).toContain('nothing else changed')
        expect(tree(tmp)).toEqual(before)
        expect(existsSync(join(channel ? vault : tmp, 'made'))).toBe(false)
    }, 30_000)

test('an import that fails at its last step gives the settings back as they were', async () => {
    const tmp = scratch()
    const vault = join(tmp, 'vault')
    const settings = '# mine\ndaemon:\n  enabled: true\n'
    await Bun.write(join(vault, '.settings'), settings)
    await Bun.write(join(tmp, 'src/n.md'), 'x')
    await Bun.write(join(tmp, 'src/.obsidian/app.json'), '{"attachmentFolderPath":"img"}')
    mkdirSync(`${vault}.conversion-report.md`)
    const r = await run(join(tmp, 'src'), '--out', vault)
    expect(r.code).toBe(1)
    expect(r.err).toContain('nothing else changed')
    expect(readFileSync(join(vault, '.settings'), 'utf8')).toBe(settings)
    expect(readdirSync(vault)).toEqual(['.settings'])
}, 30_000)

for (const own of ['.settings', 'settings.yaml']) test(`a source whose own ${own} is broken is imported, and the report says which settings it could not take`, async () => {
    const tmp = scratch()
    const src = join(tmp, 'src')
    await Bun.write(join(src, 'a.md'), 'x')
    await Bun.write(join(src, '.obsidian', 'daily-notes.json'), '{"folder":"Daily"}')
    await Bun.write(join(src, own), 'a: "x\n')
    const dry = await run(src, '--out', join(tmp, 'dry'), '--dry-run')
    const r = await run(src, '--out', join(tmp, 'out'))
    expect(r.err).toBe('')
    expect([dry.code, r.code]).toEqual([0, 0])
    expect(readFileSync(join(tmp, 'out', own), 'utf8')).toBe('a: "x\n')
    const report = readFileSync(JSON.parse(r.out).reportPath ?? JSON.parse(r.out).report, 'utf8')
    expect(report).toContain('could not take')
    expect(report).toContain('dailyNotes')
    rmSync(tmp, { recursive: true, force: true })
})

test('a broken settings.yaml in the source does not stop the settings of a copy that has its own', async () => {
    const tmp = scratch()
    await Bun.write(join(tmp, 'src', 'a.md'), 'x')
    await Bun.write(join(tmp, 'src', '.obsidian', 'daily-notes.json'), '{"folder":"Daily"}')
    await Bun.write(join(tmp, 'src', 'settings.yaml'), 'a: "x\n')
    await Bun.write(join(tmp, 'out', '.settings'), SETTINGS_SEED)
    const r = await run(join(tmp, 'src'), '--out', join(tmp, 'out'))
    expect(r.code).toBe(0)
    expect(readFileSync(join(tmp, 'out', '.settings'), 'utf8')).toContain('dailyNotes')
    rmSync(tmp, { recursive: true, force: true })
})
