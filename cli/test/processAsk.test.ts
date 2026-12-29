// An agent's command that adds, switches or deletes a background process, through the real CLI: the person is asked first,
// in the chat (a stub of the app that answers as they would) or in the inbox, unless they turned the asking off.
import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { definitionNotes } from '../../core/src/definitionNotes'
import { listDaemonPages, resolvePage } from '../../core/src/daemonPages'
import { outsideWritesFile } from '../../core/src/outsideWriteStore'
import { writeRunRecord } from '../../core/src/runRegistry'
import { makeVault, tempDir } from '../../core/test/helpers'
import { runCli } from './visibilityLeak'

const servers: { stop(force?: boolean): unknown }[] = []
afterEach(() => {
    for (const s of servers.splice(0)) s.stop(true)
    rmSync(outsideWritesFile(), { force: true })
})

const MIRROR = '---\nname: "Photo mirror"\ncommand: rsync\nargs: ["-a", "in/", "out/"]\nenabled: false\n---\n\nCopies the photos.\n'
const ON = 'daemon:\n  enabled: true\n'

function vaultWith(settings = ON) {
    const vault = makeVault({ '.settings': settings, 'a.md': 'a' })
    const dir = join(vault, '.daemon/processes')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'mirror.md'), MIRROR)
    const as = (channel: 'chat' | 'daemon' | 'owner') => (...args: string[]) =>
        runCli([...args, '--vault', vault], channel === 'owner' ? { channel } : { channel, via: 'mcp' })
    return { vault, dir, read: () => readFileSync(join(dir, 'mirror.md'), 'utf8'), chat: as('chat'), daemon: as('daemon'), person: as('owner') }
}

/** Stands in for the app: answers each question with the next of `answers`. */
function app(vault: string, answers: string[]) {
    const asked: Record<string, unknown>[] = []
    const server = Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        fetch: async req => {
            if (new URL(req.url).pathname !== '/process-change') return Response.json({ ok: true })
            asked.push((await req.json()) as Record<string, unknown>)
            return Response.json({ answer: answers.shift() ?? 'deny' })
        },
    })
    servers.push(server)
    writeRunRecord({ vault, port: server.port!, pid: process.pid } as never)
    return asked
}

const pending = (vault: string) => listDaemonPages(vault, 90).filter(p => p.status === 'pending')

describe('in a chat', () => {
    test('create, toggle and delete each wait for a yes', async () => {
        const { vault, dir, read, chat } = vaultWith()
        const asked = app(vault, ['allow', 'allow', 'allow', 'allow'])
        for (const args of [['create', 'New One'], ['toggle', 'Photo mirror'], ['toggle', 'mirror', '--off'], ['delete', 'mirror']]) {
            const r = await chat('daemon', 'process', ...args)
            expect(r.code, r.stderr).toBe(0)
            if (args[1] === 'Photo mirror') expect(read()).toBe(MIRROR.replace('enabled: false', 'enabled: true'))
        }
        expect(readdirSync(dir).filter(n => n.endsWith('.md'))).toEqual(['new-one.md'])
        expect(asked.map(a => [a.action, a.name, a.words])).toEqual([['create', 'New One', 3], ['on', 'Photo mirror', 3], ['off', 'mirror', 3], ['delete', 'mirror', 3]])
    }, 60_000)

    test('a no changes nothing, and neither does no answer', async () => {
        const { vault, dir, read, chat } = vaultWith()
        app(vault, ['deny', 'waiting', 'deny'])
        const no = await chat('daemon', 'process', 'toggle', 'mirror')
        expect(no.code).not.toBe(0)
        expect(no.stderr).toContain('They said no')
        expect((await chat('daemon', 'process', 'delete', 'mirror')).stderr).toContain('have not answered yet')
        expect((await chat('daemon', 'process', 'create', 'New One')).code).not.toBe(0)
        expect(read()).toBe(MIRROR)
        expect(readdirSync(dir)).toEqual(['mirror.md'])
        expect(pending(vault)).toEqual([])
    }, 60_000)

    test('what would fail anyway asks nobody', async () => {
        const { vault, chat } = vaultWith()
        const asked = app(vault, ['allow', 'allow', 'allow'])
        for (const args of [['create', 'mirror'], ['toggle', 'none'], ['delete', 'none']]) expect((await chat('daemon', 'process', ...args)).code, args.join(' ')).not.toBe(0)
        expect(asked).toEqual([])
    }, 60_000)
})

describe('with nobody there', () => {
    test('the question waits in the inbox with what the process runs, and a yes there is for that alone', async () => {
        const { vault, read, daemon, person } = vaultWith()
        const go = () => daemon('daemon', 'process', 'toggle', 'mirror')
        const first = await go()
        expect(first.code).not.toBe(0)
        expect(first.stderr).toContain('waits in the vault')
        expect(read()).toBe(MIRROR)
        const [page] = pending(vault)
        expect(page!.title).toBe('Allow an agent to turn on a background process?')
        for (const said of ['Photo mirror', 'command: rsync', '"out/"', 'daemon process toggle mirror']) expect(page!.body, said).toContain(said)
        expect((await daemon('page', 'resolve', page!.path, 'allow')).code).not.toBe(0)
        expect((await person('page', 'resolve', page!.path, 'allow')).code).toBe(0)
        expect((await daemon('daemon', 'process', 'delete', 'mirror')).code).not.toBe(0)
        expect(read()).toBe(MIRROR)
        const ran = await go()
        expect(ran.code, ran.stderr).toBe(0)
        expect(read()).toContain('enabled: true')
        expect((await go()).code).not.toBe(0)
        expect(read()).toContain('enabled: true')
    }, 60_000)

    test('a yes does not count for a process that runs something else by then', async () => {
        const { vault, dir, read, daemon } = vaultWith()
        await daemon('daemon', 'process', 'toggle', 'mirror')
        const [page] = pending(vault)
        const other = MIRROR.replace('rsync', 'rm')
        writeFileSync(join(dir, 'mirror.md'), other)
        expect(() => resolvePage(vault, page!.path, 'allow', { byPerson: true })).toThrow('changed')
        writeFileSync(join(dir, 'mirror.md'), MIRROR)
        resolvePage(vault, page!.path, 'allow', { byPerson: true })
        writeFileSync(join(dir, 'mirror.md'), other)
        expect((await daemon('daemon', 'process', 'toggle', 'mirror')).code).not.toBe(0)
        expect(read()).toBe(other)
    }, 60_000)

    test('a vault with no inbox tells the agent to have the person run it', async () => {
        const { read, daemon } = vaultWith('')
        const r = await daemon('daemon', 'process', 'toggle', 'mirror')
        expect(r.code).not.toBe(0)
        expect(r.stderr).toContain('Ask them to run this command themselves')
        expect(read()).toBe(MIRROR)
    }, 30_000)
})

describe('agents.fullAuto', () => {
    const set = ['settings', 'set', 'agents.fullAuto', 'true']

    test('the person turns it on, and agents add, switch and delete without asking until they turn it off', async () => {
        const { vault, dir, read, daemon, person } = vaultWith()
        expect((await person(...set)).code).toBe(0)
        for (const args of [['toggle', 'mirror'], ['create', 'New One'], ['delete', 'new-one']]) {
            const r = await daemon('daemon', 'process', ...args)
            expect(r.code, r.stderr).toBe(0)
        }
        expect(read()).toContain('enabled: true')
        expect(existsSync(join(dir, 'new-one.md'))).toBe(false)
        expect(pending(vault)).toEqual([])
        expect((await person('settings', 'set', 'agents.fullAuto', 'false')).code).toBe(0)
        expect((await daemon('daemon', 'process', 'toggle', 'mirror')).code).not.toBe(0)
        expect(read()).toContain('enabled: true')
        expect(pending(vault)).toHaveLength(1)
    }, 60_000)

    test('an agent can turn it off and not on, and writing it into the file does not count', async () => {
        const { vault, read, daemon, person } = vaultWith()
        const settings = join(vault, '.settings')
        for (const args of [set, ['settings', 'set', 'agents', '{"fullAuto":true}']]) {
            const r = await daemon(...args)
            expect(r.code, args.join(' ')).not.toBe(0)
            expect(r.stderr).toContain('only the person')
        }
        expect(readFileSync(settings, 'utf8')).toBe(ON)
        writeFileSync(settings, `${ON}agents:\n  fullAuto: true\n`)
        expect((await daemon('daemon', 'process', 'toggle', 'mirror')).code).not.toBe(0)
        // the page says why agents ask though the setting is on
        expect(pending(vault)[0]!.body).toContain('agents.fullAuto')
        // a save of another setting is not the person turning this one on
        await person('settings', 'set', 'editor.fontSize', '15')
        expect((await daemon('daemon', 'process', 'toggle', 'mirror')).code).not.toBe(0)
        expect(read()).toBe(MIRROR)
        await person('settings', 'set', 'agents.fullAuto', 'false')
        await person(...set)
        expect((await daemon('daemon', 'process', 'toggle', 'mirror')).code).toBe(0)
        expect((await daemon('settings', 'set', 'agents.fullAuto', 'false')).code).toBe(0)
        writeFileSync(settings, `${ON}agents:\n  fullAuto: true\n`)
        expect((await daemon('daemon', 'process', 'toggle', 'mirror')).code).not.toBe(0)
    }, 90_000)
})

test('with it on an agent writes outside the vault without asking, but not in the folder of Bismuth or in a hidden note', async () => {
    const vault = makeVault({ '.settings': ON, 'a.md': 'a', 'Hidden.md': '---\nvisibility: private\n---\nsecret\n' })
    const out = realpathSync(tempDir('outside-'))
    const own = join(dirname(outsideWritesFile()), 'planted')
    mkdirSync(own, { recursive: true })
    symlinkSync(out, join(vault, 'Away'))
    symlinkSync(own, join(vault, 'Own'))
    const run = (channel: 'chat' | 'daemon' | 'owner', ...args: string[]) => runCli([...args, '--vault', vault], channel === 'owner' ? { channel } : { channel, via: 'mcp' })
    try {
        expect((await run('daemon', 'write', 'Away/x.md', '--content', 'x')).code).not.toBe(0)
        await run('owner', 'settings', 'set', 'agents.fullAuto', 'true')
        for (const channel of ['daemon', 'chat'] as const) {
            const r = await run(channel, 'write', `Away/${channel}.md`, '--content', 'x')
            expect(r.code, r.stderr).toBe(0)
            expect(readFileSync(join(out, `${channel}.md`), 'utf8')).toBe('x')
        }
        const refused = await run('daemon', 'write', 'Own/x.md', '--content', 'x')
        expect(refused.code).not.toBe(0)
        expect(refused.stderr).toContain('keeps its own files')
        expect(readdirSync(own)).toEqual([])
        expect((await run('daemon', 'read', 'Hidden.md')).stdout).not.toContain('secret')
        expect((await run('daemon', 'write', 'Hidden.md', '--content', 'x')).code).not.toBe(0)
        // the one question from before
        expect(pending(vault)).toHaveLength(1)
    } finally {
        rmSync(own, { recursive: true, force: true })
    }
}, 90_000)

test('what the person is shown is what the daemon will run, and a hidden definition stays hidden', async () => {
    const { vault, dir, read, daemon, person } = vaultWith()
    // to a YAML reader the first line of it is another command than to the daemon
    const odd = '---\nname: mirror\ncommand: echo # rm\nargs: ["a"]\nenabled: false # off for now\n---\n'
    writeFileSync(join(dir, 'mirror.md'), odd)
    await daemon('daemon', 'process', 'toggle', 'mirror')
    const [page] = pending(vault)
    expect(page!.body).toContain('command: echo # rm\nargs: ["a"]\nname: mirror\nenabled: true')
    expect((await person('daemon', 'process', 'toggle', 'mirror')).code).toBe(0)
    expect(read()).toBe(odd.replace('false # off for now', 'true'))
    // two such lines: the daemon goes by the last, and neither is changed
    const two = odd.replace('command', 'enabled: false\ncommand')
    writeFileSync(join(dir, 'mirror.md'), two)
    expect((await person('daemon', 'process', 'toggle', 'mirror')).code).not.toBe(0)
    expect(read()).toBe(two)
    writeFileSync(join(dir, 'mirror.md'), MIRROR.replace('enabled', 'visibility: private\nenabled'))
    await daemon('daemon', 'process', 'delete', 'mirror')
    const hidden = pending(vault).find(p => p.title.includes('delete'))!
    expect(hidden.body).toContain('hidden from AI: open .daemon/processes/mirror.md to read them')
    expect(hidden.body).not.toContain('rsync')
}, 60_000)

test('a new process whose name has a space at its end is made once it is allowed', async () => {
    const { vault, dir, daemon } = vaultWith()
    await daemon('daemon', 'process', 'create', 'New One ')
    resolvePage(vault, pending(vault)[0]!.path, 'allow', { byPerson: true })
    const r = await daemon('daemon', 'process', 'create', 'New One ')
    expect(r.code, r.stderr).toBe(0)
    expect(existsSync(join(dir, 'new-one.md'))).toBe(true)
}, 30_000)

test('what the person writes, moves and deletes by command is noted for a run that goes on', async () => {
    const { vault, person, daemon } = vaultWith()
    const notes = () => Object.fromEntries(definitionNotes(vault, 0).map(n => [n.path.slice(18), n.changes]))
    const texts = () => Object.fromEntries(Object.entries(notes()).map(([f, changes]) => [f, changes.at(-1)?.text]))
    expect((await person('write', '.daemon/processes/new.md', '--content', MIRROR)).code).toBe(0)
    expect((await person('move', '.daemon/processes/new.md', '.daemon/processes/moved.md')).code).toBe(0)
    expect((await person('delete', '.daemon/processes/mirror.md')).code).toBe(0)
    expect(texts()).toEqual({ 'new.md': null, 'moved.md': MIRROR, 'mirror.md': null })
    expect((await person('prop', 'set', '.daemon/processes/moved.md', 'enabled', 'true')).code).toBe(0)
    // no more than the setting: a script may have changed the rest
    expect(notes()['moved.md']).toMatchObject([{ text: MIRROR }, { keys: [{ key: 'enabled', value: true }] }])
    expect((await person('note', 'new', '.daemon/processes/blank.md')).code).toBe(0)
    expect(texts()['blank.md']).toBeString()
    expect((await person('write', '.daemon/crons/list.md', '--content', '- [x] done\n- [ ] open\n')).code).toBe(0)
    expect((await person('task', 'archive', '.daemon/crons/list.md')).code).toBe(0)
    expect(definitionNotes(vault, 0).find(n => n.path === '.daemon/crons/list.md')?.changes.at(-1)?.text).toBe('- [ ] open\n')
    await daemon('write', '.daemon/processes/new.md', '--content', MIRROR)
    expect(texts()['new.md']).toBeNull()
}, 60_000)

test('the person is never asked', async () => {
    const { vault, dir, read, person } = vaultWith()
    for (const args of [['toggle', 'mirror'], ['create', 'New One'], ['delete', 'new-one']]) expect((await person('daemon', 'process', ...args)).code, args.join(' ')).toBe(0)
    expect(read()).toContain('enabled: true')
    expect(readdirSync(dir).filter(n => n.endsWith('.md'))).toEqual(['mirror.md'])
    expect(pending(vault)).toEqual([])
}, 30_000)
