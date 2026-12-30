// core/test/trashOrigins.test.ts — a trashed entry reads for agents when the record of where it came from shows it,
// and is closed to them when nothing shows that.
import { describe, expect, onTestFinished, test } from 'bun:test'
import { appendFileSync, existsSync, linkSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { bismuthHome } from '../src/bismuthHome'
import { deleteEntry, moveEntry } from '../src/files'
import { setFolderVisibility } from '../src/settings'
import { trashLedgerFile, trashOrigins } from '../src/trashOrigins'
import { buildAgentDeny, buildDenyPaths, buildSandboxDenyPaths, isDeniedPath, machineDenyPaths, type VisibilityChannel } from '../src/visibility'
import { gateCliInvocation } from '../src/visibilityCliGate'
import { shownPaths } from '../src/visibilityFilter'
import { makeVault } from './helpers'

const SECRET = '---\nvisibility: hidden\n---\n# S\n'
const CHANNELS = ['chat', 'daemon'] as const

/** A vault with one note that hides itself, one folder that a rule hides, and `files`. */
async function restricted(files: Record<string, string> = {}): Promise<string> {
    const vault = makeVault({ 'secret.md': SECRET, 'Private/p.md': '# P\n', ...files })
    await setFolderVisibility(vault, 'Private', 'hidden')
    return vault
}

const trash = (vault: string, path: string): string => deleteEntry(vault, path).trashPath

async function closed(vault: string, path: string, channel: VisibilityChannel = 'daemon'): Promise<boolean> {
    return isDeniedPath(await buildDenyPaths(vault, channel), path)
}

async function expectClosed(vault: string, path: string): Promise<void> {
    for (const channel of CHANNELS) expect(await closed(vault, path, channel), `${channel} ${path}`).toBe(true)
}

async function expectOpen(vault: string, path: string): Promise<void> {
    for (const channel of CHANNELS) expect(await closed(vault, path, channel), `${channel} ${path}`).toBe(false)
}

const gate = (vault: string, ...args: string[]) => gateCliInvocation([...args, '--vault', vault], { BISMUTH_AGENT_CHANNEL: 'daemon' })

describe('the trash of a vault that hides something', () => {
    test('a note is deleted and restored whole where the record of it cannot be written', async () => {
        const vault = await restricted({ 'Open/a.md': '# A\n' })
        mkdirSync(trashLedgerFile(vault), { recursive: true, mode: 0o700 })
        const at = trash(vault, 'Open/a.md')
        expect(readFileSync(join(vault, at), 'utf8')).toBe('# A\n')
        await expectClosed(vault, at)
        await moveEntry(vault, at, 'Open/a.md')
        expect(readFileSync(join(vault, 'Open/a.md'), 'utf8')).toBe('# A\n')
    })

    test('a deleted visible note reads while another note is hidden', async () => {
        const vault = await restricted({ 'Open/a.md': '# A\n' })
        const at = trash(vault, 'Open/a.md')
        await expectOpen(vault, at)
        expect((await gate(vault, 'read', at)).allowed).toBe(true)
        expect((await gate(vault, 'restore', at, 'Open/a.md')).allowed).toBe(true)
    })

    test('a note from a hidden folder stays closed, also when its rule moves or goes', async () => {
        const vault = await restricted()
        const at = trash(vault, 'Private/p.md')
        await expectClosed(vault, at)
        const refused = await gate(vault, 'restore', at, 'Back.md')
        expect(refused.allowed).toBe(false)
        expect(JSON.stringify(refused)).not.toContain('Private')
        await setFolderVisibility(vault, 'Private', null)
        await setFolderVisibility(vault, 'Elsewhere', 'hidden')
        await expectClosed(vault, at)
    })

    test('a note from a chat-only folder stays closed to the daemon', async () => {
        const vault = await restricted({ 'Draft/d.md': '# D\n' })
        await setFolderVisibility(vault, 'Draft', 'chat-only')
        const at = trash(vault, 'Draft/d.md')
        await setFolderVisibility(vault, 'Draft', null)
        expect(await closed(vault, at, 'daemon')).toBe(true)
        expect(await closed(vault, at, 'chat')).toBe(false)
    })

    test('a folder hidden after the delete closes what was deleted from it', async () => {
        const vault = await restricted({ 'Open/a.md': '# A\n' })
        const at = trash(vault, 'Open/a.md')
        await setFolderVisibility(vault, 'Open', 'hidden')
        await expectClosed(vault, at)
    })

    test('a note that hides itself stays closed, beside a visible one that is open', async () => {
        const vault = await restricted({ 'Open/a.md': '# A\n', 'Open/b.md': SECRET })
        const [a, b] = [trash(vault, 'Open/a.md'), trash(vault, 'Open/b.md')]
        await expectClosed(vault, b)
        await expectOpen(vault, a)
    })

    test('an entry without a record stays closed', async () => {
        const vault = await restricted({ 'Open/a.md': '# A\n', '.trash/1700000000000-old.md': '# Old\n' })
        trash(vault, 'Open/a.md')
        writeFileSync(join(vault, '.trash/123-x.md'), '# Forged\n')
        await expectClosed(vault, '.trash/1700000000000-old.md')
        await expectClosed(vault, '.trash/123-x.md')
        expect((await gate(vault, 'read', '.trash/123-x.md')).allowed).toBe(false)
    })

    test('a note with a file of its name beside it stays closed', async () => {
        const vault = await restricted({ 'Open/n.md': '# N\n', 'Open/n.txt': 'x' })
        await expectClosed(vault, trash(vault, 'Open/n.md'))
    })

    test('a picture and its companion note are read together, and closed together', async () => {
        const vault = await restricted({ 'Open/x.png': 'p', 'Open/x.png.md': '# tags\n', 'Open/y.png': 'p', 'Open/y.png.md': SECRET })
        const x = trash(vault, 'Open/x.png')
        const y = trash(vault, 'Open/y.png')
        await expectOpen(vault, x)
        await expectOpen(vault, `${x}.md`)
        await expectClosed(vault, y)
        await expectClosed(vault, `${y}.md`)
    })

    test('a deleted folder reads, but for the note in it that hides itself', async () => {
        const vault = await restricted({ 'Box/a.md': '# A\n', 'Box/sub/b.md': '# B\n', 'Box/s.md': SECRET })
        const at = trash(vault, 'Box')
        await expectOpen(vault, `${at}/a.md`)
        await expectOpen(vault, `${at}/sub/b.md`)
        await expectClosed(vault, `${at}/s.md`)
        expect((await gate(vault, 'restore', at, 'Back')).allowed).toBe(false)
    })

    test('a folder with a rule on a folder in it stays closed', async () => {
        const vault = await restricted({ 'Box/a.md': '# A\n', 'Box/in/b.md': '# B\n' })
        await setFolderVisibility(vault, 'Box/in', 'hidden')
        const at = trash(vault, 'Box')
        await setFolderVisibility(vault, 'Box/in', null)
        await expectClosed(vault, `${at}/in/b.md`)
        await expectClosed(vault, `${at}/a.md`)
    })

    test('a folder with a link in it stays closed', async () => {
        const vault = await restricted({ 'Box/a.md': '# A\n', 'Open/o.md': '# O\n' })
        symlinkSync(join(vault, 'Open/o.md'), join(vault, 'Box/link.md'))
        await expectClosed(vault, `${trash(vault, 'Box')}/a.md`)
    })

    test('a note reached through a link, or with a second name, stays closed', async () => {
        const vault = await restricted({ 'Open/a.md': '# A\n', 'Open/b.md': '# B\n' })
        symlinkSync(join(vault, 'Open'), join(vault, 'Via'))
        mkdirSync(join(vault, 'Other'))
        linkSync(join(vault, 'Open/b.md'), join(vault, 'Other/c.md'))
        const a = trash(vault, 'Via/a.md')
        const b = trash(vault, 'Open/b.md')
        rmSync(join(vault, 'Other/c.md'))
        await expectClosed(vault, a)
        await expectClosed(vault, b)
    })

    test('a move into the trash is recorded, and a move into a folder there closes it', async () => {
        const vault = await restricted({ 'Box/a.md': '# A\n', 'Open/o.md': '# O\n', 'Open/m.md': '# M\n' })
        const box = trash(vault, 'Box')
        moveEntry(vault, 'Open/m.md', '.trash/moved.md')
        await expectOpen(vault, '.trash/moved.md')
        await expectOpen(vault, `${box}/a.md`)
        moveEntry(vault, 'Open/o.md', `${box}/o.md`)
        await expectClosed(vault, `${box}/a.md`)
        await expectClosed(vault, `${box}/o.md`)
    })

    test('a name used again says nothing of what stood there before', async () => {
        const vault = await restricted({ 'Open/a.md': '# A\n' })
        const at = trash(vault, 'Open/a.md')
        moveEntry(vault, at, 'Private/a.md')
        moveEntry(vault, 'Private/a.md', at)
        await expectClosed(vault, at)
    })

    test('a damaged record closes what it was about', async () => {
        const vault = await restricted({ 'Open/a.md': '# A\n' })
        const at = trash(vault, 'Open/a.md')
        writeFileSync(trashLedgerFile(vault), '{"at":"' + at + '","fro')
        await expectClosed(vault, at)
        // the next record is read all the same
        writeFileSync(join(vault, 'Open/b.md'), '# B\n')
        const b = trash(vault, 'Open/b.md')
        appendFileSync(trashLedgerFile(vault), 'nonsense\n')
        await expectOpen(vault, b)
        await expectClosed(vault, at)
        rmSync(trashLedgerFile(vault))
        await expectClosed(vault, b)
    })

    test('a repository in a deleted folder is held only while something there is closed', async () => {
        const vault = await restricted({ 'Box/a.md': '# A\n', 'Box/.git/HEAD': 'ref: x\n', 'Held/s.md': SECRET, 'Held/.git/HEAD': 'ref: x\n' })
        const [box, held] = [trash(vault, 'Box'), trash(vault, 'Held')]
        const repos = (await buildDenyPaths(vault, 'daemon')).flatMap(e => e.repos ?? [])
        expect(repos.some(r => r.endsWith(held))).toBe(true)
        expect(repos.some(r => r.endsWith(box))).toBe(false)
    })

    test('on macOS a pattern ends before the oldest open deletion, and what is closed after it is named', async () => {
        const vault = await restricted({ 'Open/a.md': '# A\n', 'Open/s.md': SECRET, 'Private/in/q.md': '# Q\n', '.trash/1700000000000-old.md': '# Old\n' })
        const [a, s, folder] = [trash(vault, 'Open/a.md'), trash(vault, 'Open/s.md'), trash(vault, 'Private/in')]
        const rules = buildAgentDeny(await buildDenyPaths(vault, 'daemon'), 'darwin').join('\n')
        expect(rules).toContain('.trash/1700000000000-*')
        expect(rules).toContain(basename(s))
        expect(rules).not.toContain(basename(a))
        // a folder with nothing open in it is one rule
        expect(rules).toContain(basename(folder))
        expect(rules).not.toContain(`${basename(folder)}/q.md`)
    })

    test('changes in the trash are told of for what reads there', async () => {
        const vault = await restricted({ 'Open/a.md': '# A\n' })
        const at = trash(vault, 'Open/a.md')
        writeFileSync(join(vault, '.trash/123-x.md'), '# X\n')
        expect(await shownPaths(vault, 'daemon', [at, '.trash/123-x.md', '.trash/gone.md'])).toEqual([at])
    })
})

describe('the record of the trash', () => {
    test('is in the machine folder, for this person alone', async () => {
        const vault = await restricted({ 'Open/a.md': '# A\n' })
        const at = trash(vault, 'Open/a.md')
        expect(trashOrigins(vault).get(at)).toEqual({ from: 'Open/a.md', level: 'all' })
        expect(trashLedgerFile(vault).startsWith(bismuthHome('trash'))).toBe(true)
        if (process.platform !== 'win32') {
            expect(statSync(trashLedgerFile(vault)).mode & 0o777).toBe(0o600)
            expect(statSync(bismuthHome('trash')).mode & 0o777).toBe(0o700)
        }
    })

    test('is closed to an agent: the CLI gate, the file tools and the sandbox', async () => {
        const vault = await restricted({ 'Open/a.md': '# A\n' })
        trash(vault, 'Open/a.md')
        const file = trashLedgerFile(vault)
        const entries = await buildDenyPaths(vault, 'daemon')
        const holds = (paths: string[]) => paths.some(p => file === p || file.startsWith(`${p}/`))
        expect(holds(machineDenyPaths())).toBe(true)
        expect(holds(buildSandboxDenyPaths(entries, vault))).toBe(true)
        const rules = buildAgentDeny(entries, 'linux')
        for (const tool of ['Read', 'Edit']) expect(rules).toContain(`${tool}(/${bismuthHome('trash')})`)
        symlinkSync(file, join(vault, 'ledger.md'))
        expect((await gate(vault, 'read', 'ledger.md')).allowed).toBe(false)
    })
})

test('a long record is written again without the entries that are gone', async () => {
    const vault = await restricted({ 'Open/a.md': '# A\n', 'Open/b.md': '# B\n' })
    const a = trash(vault, 'Open/a.md')
    appendFileSync(trashLedgerFile(vault), `${JSON.stringify({ at: '.trash/1-gone.md', from: 'gone.md', level: 'all' })}\n`.repeat(20_001))
    const b = trash(vault, 'Open/b.md')
    expect(Array.from(trashOrigins(vault).keys())).toEqual([a, b])
    expect(statSync(trashLedgerFile(vault)).size).toBeLessThan(1000)
})

test('a record with a damaged line is still shortened', () => {
    const vault = makeVault({ 'a.md': 'a' })
    const file = trashLedgerFile(vault)
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, Buffer.concat([Buffer.from([0xc3, 10]), Buffer.from('{"at":".trash/1-gone.md","from":"gone.md","level":"all"}\n'.repeat(20_001))]))
    const a = trash(vault, 'a.md')
    expect(Array.from(trashOrigins(vault).keys())).toEqual([a])
    expect(statSync(file).size).toBeLessThan(1000)
})

test('three processes that delete at once, with the record written again under them, lose no line', async () => {
    const vault = makeVault({ 'k.md': 'k' })
    mkdirSync(join(vault, '.trash'))
    const src = (name: string) => JSON.stringify(join(import.meta.dir, '../src', name))
    const script = `
        import { appendFileSync, writeFileSync } from 'node:fs'
        import { noteTrashed, trashLedgerFile } from ${src('trashOrigins.ts')}
        const [vault, me] = process.argv.slice(1)
        const gone = JSON.stringify({ at: '.trash/1-gone.md', from: 'gone.md', level: 'all' }) + '\\n'
        for (let n = 0; n < 60; n++) {
            writeFileSync(vault + '/.trash/' + me + '-' + n + '.md', 'x')
            noteTrashed(vault, '.trash/' + me + '-' + n + '.md', n + '.md')
            if (n % 10 === 5) appendFileSync(trashLedgerFile(vault), gone.repeat(20_001))
        }`
    const running = ['a', 'b', 'c'].map(me => Bun.spawn([process.execPath, '-e', script, vault, me], { stdout: 'ignore', stderr: 'pipe' }))
    onTestFinished(() => running.forEach(p => p.kill()))
    for (const p of running) {
        expect(await new Response(p.stderr).text()).toBe('')
        expect(await p.exited).toBe(0)
    }
    const noted = trashOrigins(vault)
    const all = ['a', 'b', 'c'].flatMap(me => Array.from({ length: 60 }, (_, n) => `.trash/${me}-${n}.md`))
    expect(all.filter(at => !noted.has(at))).toEqual([])
    expect(existsSync(`${trashLedgerFile(vault)}.lock`)).toBe(false)
}, 30_000)

test('a record whose lock cannot be had takes the line, and is not written again', () => {
    const vault = makeVault({ 'a.md': 'a', 'b.md': 'b' })
    const a = trash(vault, 'a.md')
    const lock = `${trashLedgerFile(vault)}.lock`
    const gone = `${JSON.stringify({ at: '.trash/1-gone.md', from: 'gone.md', level: 'all' })}\n`.repeat(20_001)
    appendFileSync(trashLedgerFile(vault), gone)
    writeFileSync(lock, 'another process')
    const b = trash(vault, 'b.md')
    expect(Array.from(trashOrigins(vault).keys())).toEqual([a, '.trash/1-gone.md', b])
    expect(readFileSync(lock, 'utf8')).toBe('another process')
    // its holder died: the next delete takes the lock over
    const old = new Date(Date.now() - 60_000)
    utimesSync(lock, old, old)
    writeFileSync(join(vault, 'c.md'), 'c')
    const c = trash(vault, 'c.md')
    expect(Array.from(trashOrigins(vault).keys())).toEqual([a, b, c])
    expect(existsSync(lock)).toBe(false)
})

test('a vault that hides nothing adds nothing for its trash', async () => {
    const vault = makeVault({ 'Open/a.md': '# A\n', '.trash/123-x.md': '# Old\n' })
    trash(vault, 'Open/a.md')
    for (const channel of CHANNELS) expect(await buildDenyPaths(vault, channel)).toEqual([])
})
