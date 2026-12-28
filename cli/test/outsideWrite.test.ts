// An agent's command that a link would have write outside the vault, through the real CLI: against a stub of the app
// that answers as the person would, and with no app, where the question goes to the inbox.
import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { listDaemonPages, resolvePage } from '../../core/src/daemonPages'
import { allowedPlaces, outsideWritesFile } from '../../core/src/outsideWriteStore'
import { makeVault, tempDir } from '../../core/test/helpers'
import { writeRunRecord } from '../../core/src/runRegistry'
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

describe('in a chat', () => {
    test('a yes runs the command again, once', async () => {
        const { vault, out, text } = linked()
        const asked = app(vault, ['allow'])
        const r = await runCli(['jot', 'x', '--vault', vault], { channel: 'chat', via: 'mcp' })
        expect(r.code, r.stderr).toBe(0)
        expect(text()).toMatch(/^kept\n[^\n]*x\n$/)
        expect(asked).toMatchObject([{ path: 'Inbox.md', landing: join(out, 'rc'), args: ['jot', 'x', '--vault', vault], words: 1 }])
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

    test('a command that writes to two places outside finishes after a yes to each, and its delete after one', async () => {
        const { vault, out } = linked()
        const other = realpathSync(tempDir('outside-two-'))
        symlinkSync(other, join(vault, 'Other'))
        symlinkSync(other, join(vault, '.trash'))
        const go = (args: string[]) => runCli([...args, '--vault', vault], { channel: 'daemon', via: 'mcp' })
        const allow = () => {
            const page = listDaemonPages(vault, 90).find(p => p.status === 'pending')!
            resolvePage(vault, page.path, 'allow', { byPerson: true })
        }
        for (const yeses of [0, 1, 2]) {
            if (yeses > 0) allow()
            expect((await go(['move', 'Away/rc', 'Other/rc'])).code === 0, `${yeses} yeses`).toBe(yeses === 2)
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
        symlinkSync(realpathSync(tempDir('outside-two-')), join(vault, 'Other'))
        const go = () => runCli(['move', 'Away/rc', 'Other/rc', '--vault', vault], { channel: 'daemon', via: 'mcp' })
        const answer = (id: string) => resolvePage(vault, listDaemonPages(vault, 90).find(p => p.status === 'pending')!.path, id, { byPerson: true })
        const once = () => Object.values(Object.values(JSON.parse(readFileSync(outsideWritesFile(), 'utf8')) as Record<string, { once: Record<string, { until: number }> }>)[0]!.once)
        await go()
        answer('allow')
        await go()
        expect(once()[0]!.until - Date.now()).toBeGreaterThan(80 * 24 * 60 * 60 * 1000)
        answer('deny')
        expect(once()).toEqual([])
        await go()
        expect(once()).toEqual([])
    }, 60_000)

    test('import obsidian asks before it writes a copy outside, and then writes all of it', async () => {
        const { vault, out } = linked()
        const src = makeVault({ '.obsidian/app.json': '{"attachmentFolderPath":"img"}', 'n.md': 'x' })
        const args = ['import', 'obsidian', src, '--out', join(vault, 'Away/copy'), '--vault', vault]
        expect((await runCli(args, { channel: 'daemon', via: 'mcp' })).stderr).toContain('waits in the vault')
        expect(readdirSync(out)).toEqual(['rc'])
        const allow = () => resolvePage(vault, listDaemonPages(vault, 90).find(p => p.status === 'pending')!.path, 'allow', { byPerson: true })
        allow()
        // the report is a second place, beside the copy
        expect((await runCli(args, { channel: 'daemon', via: 'mcp' })).stderr).toContain('copy.conversion-report.md')
        expect(readdirSync(out)).toEqual(['rc'])
        allow()
        const r = await runCli(args, { channel: 'daemon', via: 'mcp' })
        expect(r.code, r.stderr).toBe(0)
        expect(readFileSync(join(out, 'copy/n.md'), 'utf8')).toContain('x')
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
