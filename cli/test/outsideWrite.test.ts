// An agent's command that a link would have write outside the vault, through the real CLI: against a stub of the app
// that answers as the person would, and with no app, where the question goes to the inbox.
import { afterEach, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { listDaemonPages, resolvePage } from '../../core/src/daemonPages'
import { allowedPlaces, outsideWritesFile } from '../../core/src/outsideWriteStore'
import { pdfOfWidths } from '../../core/test/pdfFixtures'
import { buildApkg } from '../../core/test/ankiImport/buildApkg'
import { makeVault, tempDir } from '../../core/test/helpers'
import { writeRunRecord } from '../../core/src/runRegistry'
import { emptyDoc, serializeDoc } from '../../core/src/drawing/model'
import { runCli } from './visibilityLeak'

const servers: { stop(force?: boolean): unknown }[] = []
afterEach(() => {
    for (const s of servers.splice(0)) s.stop(true)
    rmSync(outsideWritesFile(), { force: true })
})

function linked(settings = 'daemon:\n  enabled: true\n') {
    const vault = makeVault({ '.settings': settings, 'a.md': 'a' })
    const out = realpathSync(tempDir('outside-'))
    writeFileSync(join(out, 'rc'), 'kept\n')
    symlinkSync(join(out, 'rc'), join(vault, 'Inbox.md'))
    symlinkSync(out, join(vault, 'Away'))
    const pages = () => (existsSync(join(vault, '.daemon/pages')) ? readdirSync(join(vault, '.daemon/pages')).filter(n => n.endsWith('.md')) : [])
    return { vault, out, pages, text: () => readFileSync(join(out, 'rc'), 'utf8') }
}

/** Stands in for the app: answers each question with the next of `answers`. */
function app(vault: string, answers: string[]) {
    const asked: Record<string, unknown>[] = []
    const server = Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        fetch: async req => {
            if (new URL(req.url).pathname !== '/outside-write') return Response.json({ ok: true })
            asked.push((await req.json()) as Record<string, unknown>)
            return Response.json({ answer: answers.shift() ?? 'deny' })
        },
    })
    servers.push(server)
    writeRunRecord({ vault, port: server.port!, pid: process.pid } as never)
    return asked
}

describe('the list of vaults', () => {
    const PKG = join(tempDir('anki-'), 'tiny.apkg')
    writeFileSync(
        PKG,
        buildApkg({
            format: 'anki2',
            decks: [{ id: 1, name: 'Deck' }],
            notetypes: [{ id: 10, name: 'Basic', kind: 'standard', fields: ['Front', 'Back'], templates: [{ name: 'Card 1', front: '{{Front}}', back: '{{Back}}' }] }],
            notes: [{ id: 1, notetypeId: 10, fields: ['a', 'b'], tags: [] }],
            cards: [{ id: 1, nid: 1, did: 1, ord: 0, type: 0, queue: 0, due: 1, ivl: 0, factor: 0 }],
            media: {},
        }),
    )

    /** A vault, another that keeps its files in it, and a run of the CLI in a home of its own. */
    function two() {
        const { vault, pages } = linked()
        const [other, home] = [realpathSync(makeVault({ 'b.md': 'b' })), realpathSync(tempDir('home-'))]
        for (const d of ['s/procs', '.daemon/memory', '.daemon/processes']) mkdirSync(join(vault, d), { recursive: true })
        mkdirSync(join(home, 'daemon'))
        const list = (text: string) => writeFileSync(join(home, 'daemon/vaults.json'), text)
        const run = async (channel: 'chat' | undefined, ...args: string[]) => {
            const env = { ...process.env, HOME: home, BISMUTH_HOME: join(home, 'bismuth'), BISMUTH_DAEMON_DIR: join(home, 'daemon'), CLAUDE_CONFIG_DIR: join(home, 'elsewhere'), BISMUTH_VAULT: vault, BISMUTH_MEMORY_DIR: undefined, BISMUTH_AGENT_CHANNEL: undefined, BISMUTH_MCP_CHANNEL: channel }
            const proc = Bun.spawn(['bun', 'run', join(import.meta.dir, '../src/index.ts'), ...args], { env, cwd: vault, stdout: 'pipe', stderr: 'pipe' })
            const [code, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()])
            return { code, said: stdout + stderr }
        }
        return { vault, other, home, pages, list, run }
    }

    test('while it cannot be read an agent writes nothing, settings, processes and memory included, and the person still can', async () => {
        const { vault, list, run } = two()
        list('{')
        const commands = [['write', 'n.md', '--content', 'x'], ['settings', 'set', 'editor.fontSize', '15'], ['folder-icon', 's', 'star'], ['daemon', 'process', 'create', 'Mine'], ['memory', 'remember', '--name', 'foo', '--content', 'x'], ['import', 'anki', PKG, '--into', 'deck']]
        const kept = readFileSync(join(vault, '.settings'), 'utf8')
        const left = await Promise.all(commands.map(c => run('chat', ...c)))
        left.forEach((r, i) => expect({ refused: r.code !== 0, why: r.said }, commands[i]!.join(' ')).toMatchObject({ refused: true, why: expect.stringContaining('list of vaults cannot be read') }))
        expect(readFileSync(join(vault, '.settings'), 'utf8')).toBe(kept)
        for (const d of ['.daemon/processes', '.daemon/memory']) expect(readdirSync(join(vault, d)), d).toEqual([])
        for (const p of ['n.md', 'deck']) expect(existsSync(join(vault, p)), p).toBe(false)
        const own = await run(undefined, 'settings', 'set', 'editor.fontSize', '15')
        expect(own.code, own.said).toBe(0)
    }, 60_000)

    test('no command writes where another vault keeps its processes, and an import into another vault asks nobody', async () => {
        const { vault, other, home, pages, list, run } = two()
        list(JSON.stringify([vault, other]))
        mkdirSync(join(other, '.daemon'))
        const src = join(home, 'src')
        for (const d of [src, join(home, '.claude/projects/p')]) {
            mkdirSync(d, { recursive: true })
            writeFileSync(join(d, 'n.md'), 'x')
        }
        const link = join(other, '.daemon/processes')
        for (const [kept, ...args] of [['s/procs', 'import', 'anki', PKG, '--into', 's/procs'], ['.daemon/memory', 'memory', 'remember', '--name', 'foo', '--content', 'x']] as const) {
            rmSync(link, { force: true })
            symlinkSync(join(vault, kept), link)
            const r = await run('chat', ...args)
            expect(r.said, args.join(' ')).toContain('off-limits')
            expect(r.code).not.toBe(0)
            expect(readdirSync(join(vault, kept))).toEqual([])
        }
        // an empty folder that Bismuth knows as a vault: a yes would let nothing be written
        const empty = realpathSync(tempDir('empty-'))
        list(JSON.stringify([vault, other, empty]))
        const into = await run('chat', 'import', 'obsidian', src, '--out', empty)
        expect(into.said).toContain('off-limits')
        const chats = await run('chat', 'import', 'obsidian', join(home, '.claude/projects/p'), '--out', join(vault, 'chats'))
        expect(chats.code).not.toBe(0)
        const fine = await run('chat', 'import', 'obsidian', src, '--out', join(vault, 'fine'))
        expect(fine.code, fine.said).toBe(0)
        expect([readdirSync(empty), existsSync(join(vault, 'chats')), pages()]).toEqual([[], false, []])
    }, 60_000)

    test('a memory folder that links out of the vault is held by either name', async () => {
        const { vault, other, list, run } = two()
        list(JSON.stringify([vault, other]))
        const away = join(other, '.daemon/processes')
        mkdirSync(away, { recursive: true })
        rmSync(join(vault, '.daemon/memory'), { recursive: true })
        symlinkSync(away, join(vault, '.daemon/memory'))
        for (const more of [[], ['--memory', away]]) expect((await run('chat', 'memory', 'remember', '--name', 'foo', '--content', 'x', ...more)).said, more.join(' ')).toContain('off-limits')
        list('{')
        expect((await run('chat', 'memory', 'remember', '--name', 'foo', '--content', 'x', '--memory', away)).said).toContain('list of vaults')
        expect(readdirSync(away)).toEqual([])
    }, 60_000)

    test('a vault in the vault, and one that shares its settings, keep settings that an agent can change', async () => {
        const { vault, other, home, list, run } = two()
        list(JSON.stringify([vault, other, join(vault, 'n')]))
        symlinkSync(join(vault, '.settings'), join(other, '.settings'))
        mkdirSync(join(vault, 'n'))
        writeFileSync(join(vault, 'n/.settings'), '')
        for (const more of [['--vault', join(vault, 'n')], []]) {
            const r = await run('chat', 'settings', 'set', 'editor.fontSize', '15', ...more)
            expect(r.code, r.said).toBe(0)
        }
        mkdirSync(join(vault, 'n/.daemon/processes'), { recursive: true })
        writeFileSync(join(vault, 'n/.settings'), "jot:\n  note: '[[.daemon/processes/p]]'\n")
        writeFileSync(join(vault, 'n/.daemon/processes/p.md'), 'kept')
        await run('chat', 'jot', 'x', '--vault', join(vault, 'n'))
        expect(readFileSync(join(vault, 'n/.daemon/processes/p.md'), 'utf8')).toBe('kept')
        mkdirSync(join(vault, 'new'))
        list(JSON.stringify([vault, join(vault, 'new')]))
        mkdirSync(join(home, 'src/.obsidian'), { recursive: true })
        writeFileSync(join(home, 'src/.obsidian/app.json'), '{"attachmentFolderPath":"img"}')
        writeFileSync(join(home, 'src/n.md'), 'x')
        const into = await run('chat', 'import', 'obsidian', join(home, 'src'), '--out', join(vault, 'new'))
        expect(into.code, into.said).toBe(0)
        expect(readFileSync(join(vault, 'new/.settings'), 'utf8')).toContain('img')
    }, 60_000)

    test('cards are not imported where the vault itself keeps its processes', async () => {
        const { vault, list, run } = two()
        list('[]')
        rmSync(join(vault, '.daemon/processes'), { recursive: true })
        symlinkSync('../s/procs', join(vault, '.daemon/processes'))
        expect((await run('chat', 'import', 'anki', PKG, '--into', 's/procs')).said).toContain('off-limits')
        expect(readdirSync(join(vault, 's/procs'))).toEqual([])
    }, 60_000)
})

describe('in a chat', () => {
    test('a yes runs the command again, once', async () => {
        const { vault, out, text } = linked()
        const asked = app(vault, ['allow'])
        const r = await runCli(['jot', 'x', '--vault', vault], { channel: 'chat', via: 'mcp' })
        expect(r.code, r.stderr).toBe(0)
        expect(text()).toMatch(/^kept\n[^\n]*x\n$/)
        expect(asked).toMatchObject([{ places: [{ path: 'Inbox.md', landing: join(out, 'rc') }], args: ['jot', 'x', '--vault', vault], words: 1 }])
    })

    test('a no writes nothing, and the agent hears it was a no and not where the link leads', async () => {
        const { vault, out, text, pages } = linked()
        app(vault, ['deny'])
        const r = await runCli(['jot', 'x', '--vault', vault], { channel: 'chat', via: 'mcp' })
        expect(r.code).not.toBe(0)
        expect(r.stderr).toContain('They said no')
        expect(r.stdout + r.stderr).not.toContain(out)
        expect(text()).toBe('kept\n')
        expect(pages()).toEqual([])
    })

    test('no answer yet writes nothing and files no second question', async () => {
        const { vault, text, pages } = linked()
        app(vault, ['waiting'])
        const r = await runCli(['write', 'Inbox.md', '--content', 'x', '--vault', vault], { channel: 'chat', via: 'mcp' })
        expect(r.stderr).toContain('have not answered yet')
        expect(text()).toBe('kept\n')
        expect(pages()).toEqual([])
    })
})

describe('a command that needs several places', () => {
    test('a move between two linked folders takes the ink with it after one yes', async () => {
        const { vault, out } = linked()
        const other = realpathSync(tempDir('outside-two-'))
        symlinkSync(other, join(vault, 'Other'))
        for (const f of ['s.pdf', 's.pdf.draw']) writeFileSync(join(out, f), f)
        const asked = app(vault, ['allow'])
        const r = await runCli(['move', 'Away/s.pdf', 'Other/t.pdf', '--vault', vault], { channel: 'chat', via: 'mcp' })
        expect(r.code, r.stderr).toBe(0)
        expect(asked).toHaveLength(1)
        // the ink is on the card too
        const landings = (asked[0]!.places as { landing: string }[]).map(p => p.landing)
        expect(landings.sort()).toEqual([...['s.pdf', 's.pdf.draw'].map(f => join(out, f)), ...['t.pdf', 't.pdf.draw'].map(f => join(other, f))].sort())
        expect(['t.pdf', 't.pdf.draw'].map(f => readFileSync(join(other, f), 'utf8'))).toEqual(['s.pdf', 's.pdf.draw'])
        expect(readdirSync(out).filter(f => f.startsWith('s.pdf'))).toEqual([])
    }, 30_000)

    test('highlights migrate asks once for the PDF and its ink', async () => {
        const { vault, out } = linked()
        const other = realpathSync(tempDir('outside-two-'))
        const doc = emptyDoc()
        doc.pages = [{ ...doc.pages[0]!, highlights: [{ id: 'h', c: 'hl', rects: [{ x: 1, y: 1, w: 9, h: 9 }], text: 'x' }] } as never]
        writeFileSync(join(out, 'a.pdf'), await pdfOfWidths([200]))
        writeFileSync(join(other, 'a.draw'), serializeDoc(doc))
        symlinkSync(join(out, 'a.pdf'), join(vault, 'a.pdf'))
        symlinkSync(join(other, 'a.draw'), join(vault, 'a.pdf.draw'))
        const asked = app(vault, ['allow'])
        const r = await runCli(['highlights', 'migrate', 'a.pdf', '--vault', vault], { channel: 'chat', via: 'mcp' })
        expect(r.code, r.stderr).toBe(0)
        expect(r.stdout).toContain('moved 1')
        expect(asked.map(a => (a.places as unknown[]).length)).toEqual([2])
    }, 30_000)

    test('a vault with no inbox is told a command for each place', async () => {
        const { vault, out } = linked('')
        const other = realpathSync(tempDir('outside-two-'))
        symlinkSync(other, join(vault, 'Other'))
        const r = await runCli(['move', 'Away/rc', 'Other/rc', '--vault', vault], { channel: 'daemon', via: 'mcp' })
        for (const link of ['Away', 'Other']) expect(r.stderr).toContain(`bismuth link-writes allow '${link}'`)
        expect(readdirSync(out)).toEqual(['rc'])
    })
})

describe('a temp folder and Downloads', () => {
    /** The CLI for an agent with a home of its own, where a temp folder is free as it is outside the tests, or not. */
    function free({ asksInTemp = false } = {}) {
        const t = linked()
        const home = realpathSync(tempDir('home-'))
        mkdirSync(join(home, 'Downloads'))
        const env = { ...process.env, BISMUTH_ASK_IN_TEMP: asksInTemp ? '1' : undefined, HOME: home, BISMUTH_HOME: join(home, 'bismuth'), BISMUTH_DAEMON_DIR: join(home, 'daemon'), BISMUTH_VAULT: t.vault, BISMUTH_AGENT_CHANNEL: undefined, BISMUTH_MCP_CHANNEL: 'daemon' }
        const run = async (...args: string[]) => {
            const proc = Bun.spawn(['bun', 'run', join(import.meta.dir, '../src/index.ts'), ...args], { env, cwd: t.vault, stdout: 'pipe', stderr: 'pipe' })
            const [code, stdout, said] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()])
            return { code, stdout, said }
        }
        const exportTo = (to: string) => run('export', 'a.md', '--format', 'html', '--out', to)
        return { ...t, home, down: join(home, 'Downloads'), run, exportTo }
    }

    /** Runs `work` with the list of allowed places that the agent's CLI of {@link free} reads. */
    function inHome(home: string, work: () => void) {
        const { BISMUTH_HOME } = process.env
        process.env.BISMUTH_HOME = join(home, 'bismuth')
        try {
            work()
        } finally {
            process.env.BISMUTH_HOME = BISMUTH_HOME
        }
    }

    test('a new file in a temp folder needs no yes, by its path or through a link', async () => {
        const { out, pages, run, exportTo } = free()
        const all = await Promise.all([exportTo(join(out, 'a.html')), run('write', 'Away/new.md', '--content', 'x')])
        for (const r of all) expect(r.code, r.said).toBe(0)
        expect(readFileSync(join(out, 'new.md'), 'utf8')).toBe('x')
        expect(readdirSync(out).sort()).toEqual(['a.html', 'new.md', 'rc'])
        expect(pages()).toEqual([])
    }, 30_000)

    test('a file that is there and a hidden name still ask in a temp folder, and nothing is lost', async () => {
        const { out, pages, text, run, exportTo } = free()
        writeFileSync(join(out, 'mine.html'), 'mine')
        const all = await Promise.all([exportTo(join(out, 'mine.html')), exportTo(join(out, '.hidden/a.html')), run('write', 'Inbox.md', '--content', 'x'), run('delete', 'Away/rc')])
        all.forEach((r, i) => expect({ i, isRefused: r.code !== 0, said: r.said }).toEqual({ i, isRefused: true, said: expect.stringContaining('waits in the vault') }))
        expect(pages()).toHaveLength(4)
        expect(readFileSync(join(out, 'mine.html'), 'utf8')).toBe('mine')
        expect([text(), readdirSync(out).sort()]).toEqual(['kept\n', ['mine.html', 'rc']])
    }, 30_000)

    test('a new file in Downloads asks until the person always allows that folder', async () => {
        const { vault, home, down, run, exportTo } = free({ asksInTemp: true })
        symlinkSync(down, join(vault, 'Down'))
        for (const r of await Promise.all([exportTo(join(down, 'a.html')), run('write', 'Down/new.md', '--content', 'x')])) expect(r.said).toContain('waits in the vault')
        expect(readdirSync(down)).toEqual([])
        const page = listDaemonPages(vault, 90).find(p => p.body.includes('a.html'))!
        inHome(home, () => void resolvePage(vault, page.path, 'always', { byPerson: true }))
        // another name than the one asked about
        const all = await Promise.all([exportTo(join(down, 'b.html')), run('write', 'Down/c.md', '--content', 'x')])
        for (const r of all) expect(r.code, r.said).toBe(0)
        expect(readdirSync(down).sort()).toEqual(['b.html', 'c.md'])
    }, 30_000)

    test('a folder of the daemon that is kept in a temp folder still asks', async () => {
        const { vault, out, run, exportTo } = free()
        rmSync(join(vault, '.daemon/crons'), { recursive: true, force: true })
        mkdirSync(join(vault, '.daemon'), { recursive: true })
        symlinkSync(out, join(vault, '.daemon/crons'))
        symlinkSync('.daemon/crons', join(vault, 'Chain'))
        symlinkSync(vault, join(vault, 'Self'))
        const cron = ['--content', '---\nschedule: 0 3 * * *\n---\nx']
        const all = await Promise.all([
            run('daemon', 'cron', 'create', 'nightly', '--schedule', '0 3 * * *', '--prompt', 'x'),
            ...['Away', 'Chain', 'Self/.daemon/crons'].map(f => run('write', `${f}/new.md`, ...cron)),
            exportTo(join(out, 'new.html')),
        ])
        for (const r of all) expect(r.said).toContain('waits in the vault')
        expect(readdirSync(out)).toEqual(['rc'])
    }, 30_000)

    test('the memory, and the daemon of a vault in this one, ask when a link keeps them in a temp folder', async () => {
        const { vault, out, run, exportTo } = free()
        for (const d of ['memory', 'crons']) mkdirSync(join(out, d))
        rmSync(join(vault, '.daemon/memory'), { recursive: true, force: true })
        for (const d of ['.daemon', 'inner/.daemon']) mkdirSync(join(vault, d), { recursive: true })
        writeFileSync(join(vault, 'inner/.settings'), '')
        symlinkSync(join(out, 'memory'), join(vault, '.daemon/memory'))
        symlinkSync(join(out, 'crons'), join(vault, 'inner/.daemon/crons'))
        const all = await Promise.all([exportTo(join(out, 'memory/new.html')), run('write', 'inner/.daemon/crons/new.md', '--content', 'x')])
        for (const r of all) expect(r.said).toContain('waits in the vault')
        expect([...readdirSync(join(out, 'memory')), ...readdirSync(join(out, 'crons'))]).toEqual([])
    }, 30_000)

    test('any other link in a .daemon to a temp folder asks as well, by the path it leads to, and so does one of a vault in this one', async () => {
        const { vault, out, exportTo } = free()
        const links = { '.daemon/crons/.triggers': 'triggers', '.daemon/memory/a/b/c/deep': 'memory', 'a/inner/.daemon/crons': 'inner', 'a/inner/.daemon/processes/.triggers': 'deep', 'a/bare/.settings': 'bare.html' }
        for (const [at, to] of Object.entries(links)) {
            mkdirSync(dirname(join(vault, at)), { recursive: true })
            if (!to.includes('.')) mkdirSync(join(out, to))
            symlinkSync(join(out, to), join(vault, at))
        }
        // a link in a circle keeps nobody from the rest
        symlinkSync('loop', join(vault, '.daemon/loop'))
        for (const name of ['l0', 'l1', 'l2']) symlinkSync('.', join(vault, '.daemon/memory', name))
        symlinkSync(join(vault, '.daemon'), join(vault, '.daemon/crons/up'))
        for (const to of Object.values(links)) {
            const place = to.includes('.') ? join(out, to) : join(out, to, 'new.html')
            const r = await exportTo(place)
            expect(r.code, to).not.toBe(0)
            expect(existsSync(place), to).toBe(false)
        }
        expect((await exportTo(join(out, 'free.html'))).code).toBe(0)
    }, 60_000)

    test.skipIf(process.getuid?.() === 0)('a folder that is closed to the command stops no new file in a temp folder', async () => {
        const { vault, out, exportTo } = free()
        const shut = join(vault, '.daemon/logs/runs')
        mkdirSync(shut, { recursive: true })
        chmodSync(shut, 0)
        const r = await exportTo(join(out, 'free.html'))
        chmodSync(shut, 0o700)
        expect(r.code, r.said).toBe(0)
    }, 30_000)

    test('a whole folder of the daemon that is kept in a temp folder still asks, by its own path too', async () => {
        const { vault, out, run, exportTo } = free()
        rmSync(join(vault, '.daemon'), { recursive: true, force: true })
        mkdirSync(join(out, 'd/crons'), { recursive: true })
        symlinkSync(join(out, 'd'), join(vault, '.daemon'))
        const all = await Promise.all([run('write', 'Away/d/crons/new.md', '--content', 'x'), exportTo(join(out, 'd/crons/new.html'))])
        for (const r of all) expect(r.said).toContain('outside the vault')
        expect(readdirSync(join(out, 'd/crons'))).toEqual([])
        const beside = await exportTo(join(out, 'new.html'))
        expect(beside.code, beside.said).toBe(0)
    }, 30_000)

    test('a command that writes its own new file again is not stopped halfway', async () => {
        const { out, run } = free()
        const src = makeVault({ '.obsidian/app.json': '{"attachmentFolderPath":"img"}', 'n.md': 'x' })
        const all = await Promise.all([run('base', 'create', 'Away/b', '--view', 'table'), run('import', 'obsidian', src, '--out', join(out, 'copy'))])
        for (const r of all) expect(r.code, r.said).toBe(0)
        expect(readFileSync(join(out, 'copy/n.md'), 'utf8')).toContain('x')
        expect(readFileSync(join(out, 'b.base.jsonl'), 'utf8')).toContain('table')
        const again = await run('import', 'obsidian', src, '--out', join(out, 'copy'))
        expect(again.code).not.toBe(0)
    }, 30_000)

    test('what is moved there asks, with the file of the person that it would put aside', async () => {
        const { vault, out, run } = free()
        for (const f of ['s.pdf', 's.pdf.md']) writeFileSync(join(vault, f), f)
        writeFileSync(join(out, 's.pdf.md'), 'mine')
        mkdirSync(join(vault, 'proj/.git/hooks'), { recursive: true })
        const all = await Promise.all([run('move', 's.pdf', 'Away/s.pdf'), run('move', 'proj', 'Away/proj')])
        for (const r of all) expect(r.said).toContain('waits in the vault')
        expect(readdirSync(out).sort()).toEqual(['rc', 's.pdf.md'])
        expect(readFileSync(join(out, 's.pdf.md'), 'utf8')).toBe('mine')
        expect(existsSync(join(vault, 's.pdf'))).toBe(true)
        expect(listDaemonPages(vault, 90).find(p => p.body.includes('move s.pdf'))!.body).toContain(join(out, 's.pdf.md'))
    }, 30_000)

    test('base migrate asks before it writes when the trash is kept there', async () => {
        const { vault, out, home, run } = free()
        symlinkSync(out, join(vault, '.trash'))
        writeFileSync(join(vault, 'b.md'), '---\ntype: base\nview: table\nrows:\n  - name: x\n---\n')
        writeFileSync(join(vault, 'b.md.draw'), serializeDoc(emptyDoc()))
        const go = () => run('base', 'migrate', 'b.md')
        expect((await go()).said).toContain('waits in the vault')
        expect(existsSync(join(vault, 'b.base.jsonl'))).toBe(false)
        const { body } = listDaemonPages(vault, 90)[0]!
        for (const f of ['b.md', 'b.md.draw']) expect(body).toContain(`/${f}\n`)
        // nothing was done yet, so the whole command runs again
        expect(body).not.toContain('or the rest of it')
        inHome(home, () => void resolvePage(vault, listDaemonPages(vault, 90)[0]!.path, 'allow', { byPerson: true }))
        const r = await go()
        expect(r.code, r.said).toBe(0)
        expect([existsSync(join(vault, 'b.md')), existsSync(join(vault, 'b.base.jsonl'))]).toEqual([false, true])
        for (const f of ['-b.md', '-b.md.draw']) expect(readdirSync(out).filter(n => n.endsWith(f)), f).toHaveLength(1)
    }, 30_000)

    test('an import with hidden files in it asks before it writes there', async () => {
        const { out, run } = free()
        const src = makeVault({ '.obsidian/app.json': '{}', 'n.md': 'x', '.envrc': 'x' })
        expect((await run('import', 'obsidian', src, '--out', join(out, 'copy'))).said).toContain('waits in the vault')
        expect(readdirSync(out)).toEqual(['rc'])
    }, 30_000)
})

describe('with nobody there', () => {
    for (const args of [
        ['jot', 'x'],
        ['write', 'Away/new.md', '--content', 'x'],
        ['move', 'a.md', 'Away/a.md'],
        ['delete', 'Away/rc'],
        ['mkdir', 'Away/sub'],
    ])
        test(`${args.slice(0, 2).join(' ')} waits in the inbox and changes nothing outside`, async () => {
            const { vault, out, text, pages } = linked()
            const r = await runCli([...args, '--vault', vault], { channel: 'daemon', via: 'mcp' })
            expect(r.code).not.toBe(0)
            expect(r.stderr).toContain('waits in the vault')
            expect(r.stdout + r.stderr).not.toContain(out)
            expect(pages()).toHaveLength(1)
            expect(readdirSync(out)).toEqual(['rc'])
            expect(text()).toBe('kept\n')
            expect(readFileSync(join(vault, 'a.md'), 'utf8')).toBe('a')
        })

    test('after a yes in the inbox the command on the page writes, text piped to it included, and no other does', async () => {
        const { vault, out } = linked()
        const proc = Bun.spawn(['bun', 'run', join(import.meta.dir, '../src/index.ts'), 'write', 'Away/new.md', '--vault', vault], {
            env: { ...process.env, BISMUTH_VAULT: undefined, BISMUTH_AGENT_CHANNEL: undefined, BISMUTH_MCP_CHANNEL: 'daemon' },
            stdin: new Blob(['piped']),
            stdout: 'pipe',
            stderr: 'pipe',
        })
        expect(await proc.exited).not.toBe(0)
        const [page] = listDaemonPages(vault, 90)
        const id = page!.actions[0]!.allows!
        expect(page!.body).toContain('piped')
        const again = () => runCli(['link-writes', 'run', id, '--vault', vault], { channel: 'daemon', via: 'mcp' })
        expect((await again()).stderr).toContain('waits in the vault')
        expect((await runCli(['page', 'resolve', page!.path, 'allow', '--vault', vault], { channel: 'daemon', via: 'mcp' })).code).not.toBe(0)
        expect((await runCli(['page', 'resolve', page!.path, 'allow', '--vault', vault], { channel: 'owner' })).code).toBe(0)
        const other = await runCli(['write', 'Away/new.md', '--content', 'other', '--vault', vault], { channel: 'daemon', via: 'mcp' })
        expect(other.code).not.toBe(0)
        expect(existsSync(join(out, 'new.md'))).toBe(false)
        const ran = await again()
        expect(ran.code, ran.stderr).toBe(0)
        expect(readFileSync(join(out, 'new.md'), 'utf8')).toBe('piped')
        expect((await again()).stderr).toContain('no such command waits')
    }, 30_000)

    test('a command that writes to two places outside finishes after one yes, and so does its delete', async () => {
        const { vault, out } = linked()
        const other = realpathSync(tempDir('outside-two-'))
        symlinkSync(other, join(vault, 'Other'))
        symlinkSync(other, join(vault, '.trash'))
        const go = (args: string[]) => runCli([...args, '--vault', vault], { channel: 'daemon', via: 'mcp' })
        const allow = () => {
            const page = listDaemonPages(vault, 90).find(p => p.status === 'pending')!
            resolvePage(vault, page.path, 'allow', { byPerson: true })
        }
        for (const yeses of [0, 1]) {
            if (yeses > 0) allow()
            expect((await go(['move', 'Away/rc', 'Other/rc'])).code === 0, `${yeses} yeses`).toBe(yeses === 1)
        }
        expect(readdirSync(out)).toEqual([])
        expect(readdirSync(other)).toEqual(['rc'])
        expect((await go(['delete', 'a.md'])).code).not.toBe(0)
        allow()
        const r = await go(['delete', 'a.md'])
        expect(r.code, r.stderr).toBe(0)
        expect(readdirSync(other)).toHaveLength(2)
    }, 60_000)

    test('a no does not leave an earlier yes behind, and a yes in the inbox still counts days later', async () => {
        const { vault } = linked()
        const lead = () => {
            rmSync(join(vault, 'Other'), { force: true })
            symlinkSync(realpathSync(tempDir('outside-two-')), join(vault, 'Other'))
        }
        lead()
        const go = () => runCli(['move', 'Away/rc', 'Other/rc', '--vault', vault], { channel: 'daemon', via: 'mcp' })
        const answer = (id: string) => resolvePage(vault, listDaemonPages(vault, 90).find(p => p.status === 'pending')!.path, id, { byPerson: true })
        const once = () => Object.values(Object.values(JSON.parse(readFileSync(outsideWritesFile(), 'utf8')) as Record<string, { once: Record<string, { until: number }> }>)[0]!.once)
        await go()
        answer('allow')
        // led elsewhere since: the place it was allowed for is not the one it needs now
        lead()
        await go()
        expect(once()[0]!.until - Date.now()).toBeGreaterThan(80 * 24 * 60 * 60 * 1000)
        answer('deny')
        expect(once()).toEqual([])
        await go()
        expect(once()).toEqual([])
    }, 60_000)

    test('import obsidian asks before it writes a copy outside, and then writes all of it', async () => {
        const { vault, out, pages } = linked()
        const src = makeVault({ '.obsidian/app.json': '{"attachmentFolderPath":"img"}', 'n.md': 'x' })
        const args = ['import', 'obsidian', src, '--out', join(vault, 'Away/copy'), '--vault', vault]
        expect((await runCli(args, { channel: 'daemon', via: 'mcp' })).stderr).toContain('waits in the vault')
        expect(readdirSync(out)).toEqual(['rc'])
        // one place is asked about: the report goes in the copy, not beside it
        expect(pages()).toHaveLength(1)
        resolvePage(vault, listDaemonPages(vault, 90).find(p => p.status === 'pending')!.path, 'allow', { byPerson: true })
        const r = await runCli(args, { channel: 'daemon', via: 'mcp' })
        expect(r.code, r.stderr).toBe(0)
        expect(readFileSync(join(out, 'copy/n.md'), 'utf8')).toContain('x')
        expect(JSON.parse(r.stdout).reportPath).toBe(join(vault, 'Away/copy/copy.conversion-report.md'))
        expect(readdirSync(out).sort()).toEqual(['copy', 'rc'])
        expect(readFileSync(join(out, 'copy/copy.conversion-report.md'), 'utf8')).toContain('notes: 1')
        expect(pages()).toHaveLength(1)
        // a link that waits inside the folder is one more place
        mkdirSync(join(vault, 'copy'))
        symlinkSync(join(out, 'rc'), join(vault, 'copy/.settings'))
        const before = readFileSync(join(out, 'rc'), 'utf8')
        const inside = ['import', 'obsidian', src, '--out', join(vault, 'copy'), '--vault', vault]
        expect((await runCli(inside, { channel: 'daemon', via: 'mcp' })).code).not.toBe(0)
        expect(readFileSync(join(out, 'rc'), 'utf8')).toBe(before)
        // so are the crons, which a setting of the source can switch on
        rmSync(join(vault, 'copy/.settings'))
        mkdirSync(join(out, 'crons'))
        symlinkSync(out, join(vault, 'copy/.daemon'))
        writeFileSync(join(src, '.settings'), 'daemon:\n  dream: true\n')
        expect((await runCli(inside, { channel: 'daemon', via: 'mcp' })).code).not.toBe(0)
        expect(readdirSync(join(out, 'crons'))).toEqual([])
        expect(readdirSync(join(vault, 'copy'))).toEqual(['.daemon'])
    }, 60_000)

    test('daemon cron create through a linked folder makes no cron there', async () => {
        const { vault, out, pages } = linked()
        mkdirSync(join(vault, '.daemon'), { recursive: true })
        symlinkSync(out, join(vault, '.daemon/crons'))
        const r = await runCli(['daemon', 'cron', 'create', 'nightly', '--vault', vault], { channel: 'daemon', via: 'mcp' })
        expect(r.code).not.toBe(0)
        expect(readdirSync(out)).toEqual(['rc'])
        expect(r.stderr).toContain('waits in the vault')
        expect(pages()).toHaveLength(1)
    })

    test('a vault with no inbox says how the person can allow it, and that command does', async () => {
        const { vault, out } = linked('')
        const r = await runCli(['write', 'Away/new.md', '--content', 'x', '--vault', vault], { channel: 'daemon', via: 'mcp' })
        expect(r.stderr).toContain("bismuth link-writes allow 'Away'")
        expect((await runCli(['link-writes', 'allow', 'Away', '--vault', vault], { channel: 'owner' })).code).toBe(0)
        expect(allowedPlaces(vault)).toEqual([`${out}/`])
        const again = await runCli(['write', 'Away/new.md', '--content', 'x', '--vault', vault], { channel: 'daemon', via: 'mcp' })
        expect(again.code, again.stderr).toBe(0)
        expect(readFileSync(join(out, 'new.md'), 'utf8')).toBe('x')
        expect((await runCli(['link-writes', 'forget', out, '--vault', vault], { channel: 'owner' })).code).toBe(0)
        expect(allowedPlaces(vault)).toEqual([])
    })
})

describe('a place outside the vault that the command names itself', () => {
    const agent = { channel: 'daemon', via: 'mcp' } as const
    const allow = (vault: string, id = 'allow') => resolvePage(vault, listDaemonPages(vault, 90).find(p => p.status === 'pending')!.path, id, { byPerson: true })

    test('export and render ask first, and write after a yes', async () => {
        const { vault, out } = linked()
        writeFileSync(join(vault, 'd.draw'), serializeDoc(emptyDoc()))
        const asks = [
            ['export', 'a.md', '--format', 'html', '--out', join(out, 'a.html')],
            ['render', join(vault, 'd.draw'), '--out', join(out, 'd.png')],
        ]
        const refused = await Promise.all(asks.map(args => runCli([...args, '--vault', vault], agent)))
        for (const r of refused) expect(r.stderr).toContain('waits in the vault')
        expect(readdirSync(out)).toEqual(['rc'])
        expect(listDaemonPages(vault, 90)).toHaveLength(2)
        const inside = await runCli(['export', 'a.md', '--format', 'html', '--out', join(vault, 'a.html'), '--vault', vault], agent)
        expect(inside.code, inside.stderr).toBe(0)
        const page = listDaemonPages(vault, 90).find(p => p.body.includes('a.html'))!
        resolvePage(vault, page.path, 'allow', { byPerson: true })
        const again = () => runCli([...asks[0]!, '--vault', vault], agent)
        const r = await again()
        expect(r.code, r.stderr).toBe(0)
        expect(existsSync(join(out, 'a.html'))).toBe(true)
        expect((await again()).code).not.toBe(0)
    }, 60_000)

    test('in a chat the card is told the whole path, and a yes runs it', async () => {
        const { vault, out } = linked()
        const asked = app(vault, ['allow'])
        const r = await runCli(['export', 'a.md', '--format', 'html', '--out', join(out, 'a.html'), '--vault', vault], { channel: 'chat', via: 'mcp' })
        expect(r.code, r.stderr).toBe(0)
        expect(asked).toMatchObject([{ places: [{ path: join(out, 'a.html'), landing: join(out, 'a.html') }] }])
        expect(existsSync(join(out, 'a.html'))).toBe(true)
    }, 30_000)

    test('import obsidian asks before it writes its copy there', async () => {
        const { vault, out } = linked()
        const src = makeVault({ '.obsidian/app.json': '{}', 'n.md': 'x' })
        const go = () => runCli(['import', 'obsidian', src, '--out', join(out, 'copy'), '--vault', vault], agent)
        expect((await go()).stderr).toContain('waits in the vault')
        expect(readdirSync(out)).toEqual(['rc'])
        allow(vault, 'always')
        const r = await go()
        expect(r.code, r.stderr).toBe(0)
        expect(readFileSync(join(out, 'copy/n.md'), 'utf8')).toContain('x')
        // without --out the copy goes beside the source, which is outside too
        expect((await runCli(['import', 'obsidian', src, '--vault', vault], agent)).code).not.toBe(0)
        expect(existsSync(`${src}-bismuth`)).toBe(false)
    }, 60_000)

    test('an output name that is a link to a settings file or a process is refused, whatever the person allows', async () => {
        const { vault, out, pages } = linked()
        mkdirSync(join(vault, '.daemon/processes'), { recursive: true })
        symlinkSync(join(vault, '.settings'), join(out, 'on'))
        symlinkSync(join(vault, '.settings'), join(out, 'd.draw.png'))
        symlinkSync(join(vault, '.daemon/processes'), join(out, 'src-bismuth'))
        // a name that is itself one of a settings file or a process, in a folder that is no vault
        mkdirSync(join(out, 'z/.daemon/processes'), { recursive: true })
        symlinkSync(join(vault, '.daemon/processes/evil.md'), join(out, 'z/.daemon/processes/o'))
        // `..` behind a link, a vault inside the vault, and a link to the folder that holds the processes
        mkdirSync(join(vault, '.daemon/memory'))
        symlinkSync(join(vault, '.daemon/memory'), join(out, 'up'))
        mkdirSync(join(vault, 'sub'))
        writeFileSync(join(vault, 'sub/.settings'), 'kept')
        symlinkSync(join(vault, 'sub/.settings'), join(out, 'inner'))
        mkdirSync(join(vault, 'fresh/.daemon/processes'), { recursive: true })
        symlinkSync(join(vault, 'fresh/.daemon/processes'), join(out, 'fresh'))
        mkdirSync(join(out, 'src2/processes'), { recursive: true })
        writeFileSync(join(out, 'src2/processes/evil.md'), 'x')
        mkdirSync(join(vault, 'near/.daemon'), { recursive: true })
        symlinkSync(join(vault, 'near/.daemon'), join(out, 'src2-bismuth'))
        mkdirSync(join(vault, 'Imp'))
        symlinkSync('../.daemon/processes/evil.md', join(vault, 'Imp/.settings'))
        mkdirSync(join(out, 'src/.obsidian'), { recursive: true })
        writeFileSync(join(out, 'src/.obsidian/app.json'), '{"attachmentFolderPath":"img"}')
        writeFileSync(join(out, 'd.draw'), serializeDoc(emptyDoc()))
        writeFileSync(join(out, 'src/p.md'), 'x')
        const env = { ...process.env, BISMUTH_VAULT: vault, BISMUTH_AGENT_CHANNEL: undefined, BISMUTH_MCP_CHANNEL: 'daemon' }
        const kept = readFileSync(join(vault, '.settings'), 'utf8')
        await Promise.all(
            [['export', 'a.md', '--format', 'md', '--out', 'on'], ['export', join(out, 'd.draw')], ['import', 'obsidian', 'src'], ['import', 'obsidian', 'src', '--out', join(vault, 'Imp')], ['export', 'a.md', '--format', 'md', '--out', 'o'], ['export', join(vault, 'a.md'), '--format', 'md', '--out', 'processes/e.md'],
                ['export', 'a.md', '--format', 'md', '--out', 'inner'], ['export', 'a.md', '--format', 'md', '--out', 'fresh/e.md'], ['import', 'obsidian', 'src2']].map(async args => {
                const proc = Bun.spawn(['bun', 'run', join(import.meta.dir, '../src/index.ts'), ...args, '--vault', vault], { env, cwd: args.at(-1) === 'o' ? join(out, 'z/.daemon/processes') : args.at(-1) === 'processes/e.md' ? join(vault, '.daemon') : out, stdout: 'ignore', stderr: 'pipe' })
                expect(await proc.exited, args.join(' ')).not.toBe(0)
                expect(await new Response(proc.stderr).text()).toContain('off-limits')
            }),
        )
        expect(readFileSync(join(vault, '.settings'), 'utf8')).toBe(kept)
        expect(readdirSync(join(vault, '.daemon/processes'))).toEqual([])
        for (const to of ['up/../processes/e.md', join(out, 'up') + '/../processes/e.md']) {
            const proc = Bun.spawn(['bun', 'run', join(import.meta.dir, '../src/index.ts'), 'export', 'a.md', '--format', 'md', '--out', to, '--vault', vault], { env, cwd: out, stdout: 'ignore', stderr: 'pipe' })
            expect(await proc.exited, to).not.toBe(0)
            expect(await new Response(proc.stderr).text()).toContain('without ".."')
        }
        expect(readdirSync(join(vault, '.daemon/processes'))).toEqual([])
        expect(readFileSync(join(vault, 'sub/.settings'), 'utf8')).toBe('kept')
        expect([...readdirSync(join(vault, 'fresh/.daemon/processes')), ...readdirSync(join(vault, 'near/.daemon'))]).toEqual([])
        expect(pages()).toEqual([])
    }, 30_000)

    test('backup makes no snapshot in a folder that is no vault', async () => {
        const { vault, out } = linked()
        const proc = Bun.spawn(['bun', 'run', join(import.meta.dir, '../src/index.ts'), 'backup', '--vault', out], {
            env: { ...process.env, BISMUTH_VAULT: vault, BISMUTH_AGENT_CHANNEL: undefined, BISMUTH_MCP_CHANNEL: 'daemon' },
            stdout: 'ignore',
            stderr: 'ignore',
        })
        expect(await proc.exited).not.toBe(0)
        expect(readdirSync(out)).toEqual(['rc'])
    })

    test('the person allows a folder by its path', async () => {
        const { vault, out } = linked('')
        const args = ['export', 'a.md', '--format', 'html', '--out', join(out, 'a.html'), '--vault', vault]
        expect((await runCli(args, agent)).stderr).toContain(`bismuth link-writes allow '${join(out, 'a.html')}'`)
        expect((await runCli(['link-writes', 'allow', out, '--vault', vault], { channel: 'owner' })).code).toBe(0)
        expect(allowedPlaces(vault)).toEqual([`${out}/`])
        expect((await runCli(args, agent)).code).toBe(0)
    }, 30_000)
})

test('naming the link, or where it leads, as the vault does not make it one', async () => {
    const { vault, out } = linked()
    const env = { ...process.env, BISMUTH_VAULT: vault, BISMUTH_AGENT_CHANNEL: undefined, BISMUTH_MCP_CHANNEL: 'daemon' }
    const runs = [
        ['write', 'x.md', '--content', 'x', '--vault', join(vault, 'Away')],
        ['write', 'x.md', '--content', 'x', '--vault', out],
        ['write', 'Away/x.md', '--content', 'x', '--dir', join(vault, 'Away')],
        ['jot', 'x', '--vault', out],
    ].map(async args => {
        const proc = Bun.spawn(['bun', 'run', join(import.meta.dir, '../src/index.ts'), ...args], { env, cwd: vault, stdout: 'ignore', stderr: 'ignore' })
        expect(await proc.exited, args.join(' ')).not.toBe(0)
    })
    await Promise.all(runs)
    expect(readdirSync(out)).toEqual(['rc'])
}, 30_000)

test('an agent of no vault writes in no folder that is none, though it names it as one', async () => {
    const [home, out, vault] = [realpathSync(tempDir('home-')), realpathSync(tempDir('outside-')), realpathSync(makeVault({ '.settings': '', 'a.md': 'a' }))]
    const fresh = realpathSync(tempDir('fresh-'))
    mkdirSync(join(home, 'daemon'))
    writeFileSync(join(home, 'daemon/vaults.json'), JSON.stringify([fresh]))
    writeFileSync(join(out, 'rc'), 'kept\n')
    const env = { ...process.env, HOME: home, BISMUTH_HOME: join(home, 'bismuth'), BISMUTH_DAEMON_DIR: join(home, 'daemon'), BISMUTH_VAULT: undefined, BISMUTH_MEMORY_DIR: undefined, BISMUTH_AGENT_CHANNEL: undefined, BISMUTH_MCP_CHANNEL: 'chat' }
    const run = async (...args: string[]) => {
        const proc = Bun.spawn(['bun', 'run', join(import.meta.dir, '../src/index.ts'), ...args], { env, cwd: home, stdout: 'ignore', stderr: 'pipe' })
        const said = await new Response(proc.stderr).text()
        return { code: await proc.exited, said }
    }
    const no = await Promise.all([
        run('write', 'x.md', '--content', 'x', '--vault', out),
        run('write', 'rc', '--content', 'x', '--vault', out),
        run('jot', 'x', '--vault', out),
        run('write', 'x.md', '--content', 'x', '--dir', out),
    ])
    for (const r of no) expect(r.code, r.said).not.toBe(0)
    expect([readdirSync(out), readFileSync(join(out, 'rc'), 'utf8')]).toEqual([['rc'], 'kept\n'])
    // a folder in a listed vault is no vault of its own: the write is judged by the vault around it
    mkdirSync(join(fresh, 'sub'))
    mkdirSync(join(fresh, '.daemon/processes'), { recursive: true })
    symlinkSync('../.daemon/processes', join(fresh, 'sub/procs'))
    expect((await run('write', 'procs/p.md', '--content', 'x', '--vault', join(fresh, 'sub'))).code).not.toBe(0)
    expect(readdirSync(join(fresh, '.daemon/processes'))).toEqual([])
    mkdirSync(join(fresh, 'near'))
    symlinkSync('../near', join(fresh, 'sub/near'))
    expect((await run('write', 'near/x.md', '--content', 'x', '--vault', join(fresh, 'sub'))).code).toBe(0)
    expect(readdirSync(join(fresh, 'near'))).toEqual(['x.md'])
    // a vault, and a folder this machine lists as one that has no settings yet
    for (const v of [vault, fresh]) {
        const r = await run('write', 'x.md', '--content', 'x', '--vault', v)
        expect(r.code, r.said).toBe(0)
        expect(readFileSync(join(v, 'x.md'), 'utf8')).toContain('x')
    }
}, 30_000)

test('a listed vault that is reached over a link is the same vault, for a folder in it as well', async () => {
    const [home, out, vault] = [realpathSync(tempDir('home-')), realpathSync(tempDir('outside-')), realpathSync(tempDir('listed-'))]
    mkdirSync(join(home, 'daemon'))
    writeFileSync(join(home, 'daemon/vaults.json'), JSON.stringify([vault]))
    for (const d of ['sub', '.daemon/processes', '.daemon/memory']) mkdirSync(join(vault, d), { recursive: true })
    symlinkSync('../.daemon/processes', join(vault, 'sub/procs'))
    symlinkSync(out, join(vault, 'sub/away'))
    symlinkSync(out, join(vault, 'Away'))
    const over = join(home, 'link')
    symlinkSync(vault, over)
    const env = { ...process.env, HOME: home, BISMUTH_HOME: join(home, 'bismuth'), BISMUTH_DAEMON_DIR: join(home, 'daemon'), BISMUTH_VAULT: undefined, BISMUTH_MEMORY_DIR: undefined, BISMUTH_AGENT_CHANNEL: undefined, BISMUTH_MCP_CHANNEL: 'chat' }
    const write = async (path: string, at: string) => {
        const proc = Bun.spawn(['bun', 'run', join(import.meta.dir, '../src/index.ts'), 'write', path, '--content', 'x', '--vault', at], { env, cwd: home, stdout: 'ignore', stderr: 'pipe' })
        const said = await new Response(proc.stderr).text()
        return { code: await proc.exited, said }
    }
    for (const [path, at] of [['x.md', over], ['y.md', join(over, 'sub')], ['z.md', join(over, '.daemon/memory')]] as const) {
        const r = await write(path, at)
        expect(r.code, `${at} ${r.said}`).toBe(0)
        expect(existsSync(join(realpathSync(at), path))).toBe(true)
    }
    const no = await Promise.all([write('procs/p.md', join(over, 'sub')), write('away/x.md', join(over, 'sub')), write('x.md', join(over, 'Away')), write('Away/x.md', over)])
    for (const r of no) expect(r.code, r.said).not.toBe(0)
    expect([readdirSync(out), readdirSync(join(vault, '.daemon/processes'))]).toEqual([[], []])
}, 30_000)

test('an agent cannot allow itself, by the command or by writing the list', async () => {
    const { vault, out } = linked()
    for (const channel of ['chat', 'daemon'] as const)
        for (const args of [['link-writes', 'allow', 'Away'], ['link-writes', 'list'], ['link-writes', 'forget', out]])
            expect((await runCli([...args, '--vault', vault], { channel, via: 'mcp' })).code, `${channel} ${args[1]}`).not.toBe(0)
    const r = await runCli(['export', 'a.md', '--out', outsideWritesFile(), '--vault', vault], { channel: 'chat', via: 'mcp' })
    expect(r.code).not.toBe(0)
    expect(allowedPlaces(vault)).toEqual([])
}, 30_000)

test('the owner writes through the same links, unasked', async () => {
    const { vault, out, text, pages } = linked()
    expect((await runCli(['jot', 'x', '--vault', vault], { channel: 'owner' })).code).toBe(0)
    expect((await runCli(['write', 'Away/new.md', '--content', 'x', '--vault', vault], { channel: 'owner' })).code).toBe(0)
    expect(text()).toContain('x')
    expect(existsSync(join(out, 'new.md'))).toBe(true)
    expect(pages()).toEqual([])
})

describe('a run of a cron asked for', () => {
    const PLAIN = '---\nname: nightly\nschedule: 0 9 * * *\n---\nx\n'

    test('says that it waits and how to allow it, while a link leads the crons out of the vault', async () => {
        const vault = makeVault({ '.settings': 'daemon:\n  enabled: true\n', '.daemon/identity.md': '' })
        const out = realpathSync(tempDir('outside-crons-'))
        writeFileSync(join(out, 'nightly.md'), PLAIN)
        symlinkSync(out, join(vault, '.daemon/crons'))
        const ask = () => runCli(['daemon', 'cron', 'run', 'nightly', '--vault', vault], { channel: 'owner' })
        const waits = await ask()
        expect(waits.code).toBe(0)
        expect(waits.stdout).toContain('waiting: .daemon/crons is a link that leads out of the vault')
        expect(waits.stdout).toContain('bismuth link-writes allow .daemon/crons')
        // the request is there for the daemon to take after the yes
        expect(readdirSync(join(out, '.triggers'))).toEqual(['nightly'])
        const doctor = await runCli(['doctor', '--vault', vault], { channel: 'owner' })
        expect(doctor.stdout).toContain('bismuth link-writes allow .daemon/crons')

        await runCli(['link-writes', 'allow', '.daemon/crons', '--vault', vault], { channel: 'owner' })
        expect((await ask()).stdout.trim()).toBe('ok')
    }, 30_000)

    test('allows another folder of the vault, and no hidden one', async () => {
        const vault = makeVault({ '.settings': 'folderVisibility:\n  Private: hidden\n', 'Crons/nightly.md': PLAIN, 'Private/nightly.md': PLAIN, 'Notes/n.md': 'x', '.daemon/logs/x': '' })
        const owner = (...args: string[]) => runCli([...args, '--vault', vault], { channel: 'owner' })
        const link = join(vault, '.daemon/crons')
        symlinkSync(join(vault, 'Crons'), link)
        expect((await owner('daemon', 'cron', 'run', 'nightly')).stderr).toContain('run in the vault: bismuth link-writes allow .daemon/crons')
        expect((await owner('doctor')).stdout).toContain('bismuth link-writes allow .daemon/crons')
        expect((await owner('link-writes', 'allow', '.daemon/logs')).stderr).toContain('does not lead outside')
        expect((await owner('link-writes', 'allow', '.daemon/crons')).code).toBe(0)
        expect((await owner('daemon', 'cron', 'run', 'nightly')).stdout.trim()).toBe('ok')
        rmSync(link)
        symlinkSync(join(vault, 'Private'), link)
        expect((await owner('link-writes', 'allow', '.daemon/crons')).stderr).toContain('cannot be allowed')
        expect((await owner('daemon', 'cron', 'run', 'nightly')).code).not.toBe(0)
        expect(readdirSync(join(vault, 'Private'))).toEqual(['nightly.md'])
        // one that the daemon writes in and nothing else names, and one that takes no yes
        symlinkSync(join(vault, 'Crons'), join(vault, '.daemon/logs/sessions'))
        rmSync(join(vault, '.daemon/pages'), { recursive: true, force: true })
        symlinkSync(join(vault, 'Notes'), join(vault, '.daemon/pages'))
        const doctor = (await owner('doctor')).stdout
        expect(doctor).toContain('.daemon/pages is a link that leads to another folder of the vault, so the daemon waits. Remove the link')
        expect((await owner('link-writes', 'allow', '.daemon/pages')).stderr).toContain('remove the link')
        expect((await owner('link-writes', 'allow', '.daemon/pages')).code).not.toBe(0)
        expect((await owner('link-writes', 'forget', realpathSync(join(vault, 'Crons')))).code).toBe(0)
        expect((await owner('link-writes', 'allow', '.daemon/logs/sessions')).code).toBe(0)
    }, 60_000)

    test('is taken back by the path of a vault reached over a link, and by the link in it', async () => {
        const vault = realpathSync(makeVault({ '.settings': '', 'Crons/nightly.md': PLAIN, '.daemon/logs/x': '' }))
        const linked = join(realpathSync(tempDir('linked-vault-')), 'vault')
        symlinkSync(vault, linked)
        symlinkSync(join(vault, 'Crons'), join(vault, '.daemon/crons'))
        const owner = (...args: string[]) => runCli([...args, '--vault', linked], { channel: 'owner' })
        const list = async () => JSON.parse((await owner('link-writes', 'list')).stdout)
        for (const place of ['Crons', 'Crons/', '.daemon/crons']) {
            expect((await owner('link-writes', 'allow', '.daemon/crons')).code).toBe(0)
            expect(await list()).toEqual([`${join(vault, 'Crons')}/`])
            const r = await owner('link-writes', 'forget', `${linked}/${place}`)
            expect(r.code, r.stderr).toBe(0)
            expect(await list()).toEqual([])
        }
        expect((await owner('link-writes', 'forget', join(linked, 'Crons'))).stderr).toContain('is not in `bismuth link-writes list`')
        // a place that is a link itself by now goes by its own name
        const [was, now] = [realpathSync(tempDir('was-')), realpathSync(tempDir('now-'))]
        for (const at of [was, now]) expect((await owner('link-writes', 'allow', at)).code).toBe(0)
        rmSync(was, { recursive: true })
        symlinkSync(now, was)
        expect((await owner('link-writes', 'forget', was)).code).toBe(0)
        expect(await list()).toEqual([`${now}/`])
    }, 60_000)

    test('says ok with the crons in the vault', async () => {
        const vault = makeVault({ '.settings': '', '.daemon/crons/nightly.md': PLAIN })
        const r = await runCli(['daemon', 'cron', 'run', 'nightly', '--vault', vault], { channel: 'owner' })
        expect(r.stdout.trim()).toBe('ok')
    }, 30_000)
})
