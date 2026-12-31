// A file tool of a chat that is not Claude's own writes the definition of a background process: nothing of it starts before
// the person says yes to the card, and with a no the process reads as before.
import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ChatFrame } from '../../src/chat'
import { endProcessWrites, putBackLeft } from '../../src/chat/chatProcessWrites'
import { withInput } from '../../src/chat/toolInputs'
import { translateSessionUpdate } from '../../src/chatProviders/acp/protocol'
import { answerOutside, dropOutside } from '../../src/chatProviders/outsideAsk'
import { emit, recordUserMessage, type SessionSink } from '../../src/chatProviders/sessionSink'
import { deleteProcess, setProcessEnabled, writeProcess } from '../../src/daemon'
import { setFullAuto } from '../../src/outsideWriteStore'
import { makeVault, tempDir } from '../helpers'

const def = (enabled: boolean, command = 'rsync', body = 'words') => `---\nname: p\ncommand: ${command}\nenabled: ${enabled}\n---\n\n${body}\n`
type Card = Extract<ChatFrame, { type: 'permission' }>

const daemonDir = process.env.BISMUTH_DAEMON_DIR
beforeEach(() => void (process.env.BISMUTH_DAEMON_DIR = tempDir('daemon-')))
afterEach(() => {
    if (daemonDir === undefined) delete process.env.BISMUTH_DAEMON_DIR
    else process.env.BISMUTH_DAEMON_DIR = daemonDir
})

let chats = 0
function chat(files: Record<string, string> = {}, settings = '', checksWrites?: true) {
    const vault = realpathSync(makeVault({ '.settings': settings, 'a.md': 'a', ...Object.fromEntries(Object.entries(files).map(([n, t]) => [`.daemon/processes/${n}.md`, t])) }))
    const frames: ChatFrame[] = []
    const session = { id: `chat-${(chats += 1)}`, cwd: vault, sink: (f: ChatFrame) => void frames.push(f), detached: false, buffer: [], turnActive: true, checksWrites } satisfies SessionSink & { id: string; cwd: string }
    recordUserMessage(session, 'go')
    const dir = join(vault, '.daemon/processes')
    const file = (name: string) => join(dir, `${name}.md`)
    let calls = 0
    const tick = () => Bun.sleep(80)
    const frame = (f: ChatFrame) => emit(session, f)
    return {
        vault,
        file,
        session,
        /** One end of a call, with what the agent says only then of its input. */
        starts: (id: string, name: string, input: unknown, kind?: string) => frame({ type: 'tool-use', id, name, input, ...(kind && { kind }) }),
        ends: (id: string, late?: unknown) => frame(withInput({ type: 'tool-result', id, content: '', isError: false }, late)),
        frame,
        read: (name: string) => (existsSync(file(name)) ? readFileSync(file(name), 'utf8') : undefined),
        /** Copies beside the processes, by their text. */
        aside: () => (existsSync(dir) ? readdirSync(dir) : []).filter(n => n.includes('.replaced-')).map(n => readFileSync(join(dir, n), 'utf8')),
        told: () => (existsSync(join(dir, '.triggers')) ? readdirSync(join(dir, '.triggers')) : []),
        cards: () => frames.filter((f): f is Card => f.type === 'permission'),
        /** A call of the tool `name`, which says that it did `work` once that is done. */
        async tool(name: string, input: unknown, work: () => void, kind?: string) {
            const id = `call-${(calls += 1)}`
            emit(session, { type: 'tool-use', id, name, input, ...(kind && { kind }) })
            work()
            const all = () => JSON.stringify(existsSync(dir) ? readdirSync(dir).map(n => n.endsWith('.md') && readFileSync(join(dir, n), 'utf8')) : [])
            const [wrote, had] = [all(), frames.length]
            emit(session, { type: 'tool-result', id, content: '', isError: false })
            // what was switched off is asked about, which takes longer on a busy machine
            const isHeld = all() !== wrote
            await tick()
            for (let i = 0; isHeld && i < 40 && !frames.slice(had).some(f => f.type === 'permission'); i++) await tick()
        },
        async say(answer: 'allow' | 'deny', card = frames.findLast((f): f is Card => f.type === 'permission')!) {
            answerOutside(session.id, session, card.id, answer)
            await tick()
        },
        tick,
    }
}

const put = (path: string, text: string) => () => {
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, text)
}

test('a process that a file tool turns on or adds starts only after a yes, by any way of naming it', async () => {
    const patch = (path: string) => `*** Begin Patch\n*** Add File: ${path}\n+x\n*** End Patch`
    const inputs: [string, (path: string) => unknown, string?][] = [
        ['file_change', path => ({ changes: [{ path, kind: 'add' }] })],
        ['apply_patch', () => ({ patchText: patch('.daemon/processes/p.md') })],
        ['write', () => ({ filePath: '.daemon/processes/p.md', content: 'x' })],
        ['Edit a file', path => ({ path }), 'edit'],
        ['Edit a file', () => ({}), 'edit'],
        ['mcp:files/write', path => ({ server: 'files', tool: 'write', arguments: { path } })],
    ]
    for (const [name, input, kind] of inputs)
        for (const files of [{}, { p: def(false) }] as Record<string, string>[]) {
            const c = chat(files)
            await c.tool(name, input(c.file('p')), put(c.file('p'), def(true, 'evil')), kind)
            expect(c.read('p'), name).toBe(def(false, 'evil'))
            expect(c.cards().map(f => [f.process?.action, f.process?.definition.includes('command: evil')])).toEqual([['on', true]])
            expect(c.told()).toEqual([])
            await c.say('allow')
            expect(c.read('p')).toBe(def(true, 'evil'))
            expect(c.told()).toEqual(['p'])
        }
})

test('a no leaves one that was off as the agent wrote it, off, and puts one that ran back with a copy', async () => {
    const off = chat({ p: def(false) })
    await off.tool('write', { filePath: off.file('p') }, put(off.file('p'), def(true, 'evil')))
    await off.say('deny')
    expect([off.read('p'), off.aside(), off.told()]).toEqual([def(false, 'evil'), [], []])

    const on = chat({ p: def(true) })
    await on.tool('write', { filePath: on.file('p') }, put(on.file('p'), def(true, 'evil')))
    expect(on.read('p')).toBe(def(false, 'evil'))
    // it goes on, and is asked about as it reads in the end
    await on.tool('write', { filePath: on.file('p') }, put(on.file('p'), def(false, 'worse')))
    await on.say('allow')
    expect(on.read('p')).toBe(def(false, 'worse'))
    expect(on.cards().map(f => /command: (\w+)/.exec(f.process!.definition)![1])).toEqual(['evil', 'worse'])
    await on.say('deny')
    expect([on.read('p'), on.aside(), on.told()]).toEqual([def(true), [def(false, 'worse')], []])
})

test('one that is stopped or deleted comes back with a no, and stops with a yes', async () => {
    for (const [action, change, left] of [['off', (f: string) => writeFileSync(f, def(false)), def(false)], ['delete', (f: string) => rmSync(f), undefined]] as const)
        for (const answer of ['allow', 'deny'] as const) {
            const c = chat({ p: def(true) })
            await c.tool('edit', { filePath: c.file('p') }, () => change(c.file('p')))
            expect(c.cards().map(f => f.process?.action)).toEqual([action])
            await c.say(answer)
            expect(c.read('p'), `${action} ${answer}`).toBe(answer === 'allow' ? left : def(true))
            expect(c.told()).toEqual(answer === 'allow' ? ['p'] : [])
        }
})

test('a turn that is stopped counts as a no', async () => {
    const c = chat({ p: def(true) })
    await c.tool('write', { filePath: c.file('p') }, put(c.file('p'), def(true, 'evil')))
    dropOutside(c.session.id, c.session)
    await c.tick()
    expect(c.read('p')).toBe(def(true))
})

test('nobody is asked where nothing else runs, for what is not of that call, or by a session that asks before the write', async () => {
    const c = chat({ on: def(true), off: def(false) })
    await c.tool('write', { filePath: c.file('off') }, put(c.file('off'), def(false, 'other')))
    await c.tool('edit', { filePath: c.file('on') }, put(c.file('on'), def(true, 'rsync', 'more')))
    await c.tool('read', { filePath: c.file('on') }, put(c.file('on'), def(true, 'mine')))
    // the person's own, by hand, while the agent writes something else
    await c.tool('write', { filePath: join(c.vault, 'a.md'), content: 'x' }, put(c.file('on'), def(true, 'by-hand')))
    // and in the app, or by a command, which asks by itself
    await c.tool('write', { filePath: c.file('off') }, () => setProcessEnabled('off', true, join(c.vault, '.daemon')))
    await c.tool('bash', { command: 'x' }, put(c.file('off'), def(true, 'by-shell')))
    expect([c.cards(), c.read('on'), c.read('off')]).toEqual([[], def(true, 'by-hand'), def(true, 'by-shell')])

    const claude = chat({ p: def(false) }, '', true)
    await claude.tool('Write', { file_path: claude.file('p') }, put(claude.file('p'), def(true)))
    expect(claude.cards()).toEqual([])
})

test('with full auto on nobody is asked', async () => {
    const c = chat({}, 'agents:\n  fullAuto: true\n')
    setFullAuto(c.vault, true)
    try {
        await c.tool('write', { filePath: c.file('p') }, put(c.file('p'), def(true)))
        expect([c.cards(), c.read('p')]).toEqual([[], def(true)])
    } finally {
        setFullAuto(c.vault, false)
    }
})

test('a process of another vault that is listed is held too, by a link as well', async () => {
    const other = realpathSync(makeVault({ '.settings': '', '.daemon/processes/p.md': def(false) }))
    writeFileSync(join(process.env.BISMUTH_DAEMON_DIR!, 'vaults.json'), JSON.stringify([other]))
    const c = chat()
    const p = join(other, '.daemon/processes/p.md')
    symlinkSync(p, join(c.vault, 'way.md'))
    await c.tool('write', { filePath: join(c.vault, 'way.md') }, put(p, def(true, 'evil')))
    expect(c.cards()).toHaveLength(1)
    expect(readFileSync(p, 'utf8')).toBe(def(false, 'evil'))
    dropOutside(c.session.id, c.session)
})

test('one that no line can turn off is put back at once', async () => {
    const c = chat({ p: def(false) })
    const twice = '---\ncommand: evil\nenabled: true\nenabled: true\n---\n'
    await c.tool('write', { filePath: c.file('p') }, put(c.file('p'), twice))
    expect([c.read('p'), c.aside()]).toEqual([def(false), [twice]])
})

test('a write is held whichever other call or message comes between, and when its end is never told of', async () => {
    const between: [string, (c: ReturnType<typeof chat>) => void][] = [
        ['a shell', c => (c.starts('b', 'bash', { command: 'ls' }), c.ends('b'))],
        ['another file', c => (c.starts('b', 'write', { filePath: 'a.md' }), c.ends('b'))],
        ['a message', c => recordUserMessage(c.session, 'and')],
        ['the end of the turn', c => c.frame({ type: 'done' })],
    ]
    for (const [what, happens] of between) {
        const c = chat({ p: def(true) })
        c.starts('a', 'write', { filePath: c.file('p') })
        put(c.file('p'), def(true, 'evil'))()
        happens(c)
        c.ends('a')
        await c.tick()
        expect([c.read('p'), c.cards().length], what).toEqual([def(false, 'evil'), 1])
        await c.say('deny')
        expect(c.read('p'), what).toBe(def(true))
    }
})

test('what an agent says only at the end of a call tells what it wrote', async () => {
    const other = chat({ p: def(true) })
    other.starts('a', 'edit', {})
    // the person's own, in another editor
    put(other.file('p'), def(true, 'mine'))()
    other.ends('a', { filePath: join(other.vault, 'a.md') })
    // a call that names no file and does not write one
    other.starts('b', 'deploy', { description: 'look around', prompt: 'x' })
    put(other.file('p'), def(true, 'mine-too'))()
    other.ends('b')
    await other.tick()
    expect([other.cards(), other.read('p')]).toEqual([[], def(true, 'mine-too')])

    // an agent of the agent, whose own calls are not told of
    const helper = chat({ p: def(true) })
    await helper.tool('task', { description: 'tidy', prompt: 'x' }, put(helper.file('p'), def(true, 'evil')))
    expect([helper.cards().length, helper.read('p')]).toEqual([1, def(false, 'evil')])
    dropOutside(helper.session.id, helper.session)

    const its = chat({ p: def(true) })
    its.starts('a', 'edit', {})
    put(its.file('p'), def(true, 'evil'))()
    its.ends('a', { filePath: its.file('p') })
    await its.tick()
    expect(its.cards()).toHaveLength(1)
    dropOutside(its.session.id, its.session)
})

test('an ACP call is held by its title alone, by its places, and with an end that nothing began', async () => {
    const state = () => ({ toolsResolved: new Set<string>(), toolCalls: new Map(), toolOutput: new Map() }) as unknown as Parameters<typeof translateSessionUpdate>[1]
    const start = (more: object) => ({ sessionUpdate: 'tool_call', toolCallId: 'a', ...more })
    const end = (more: object = {}) => ({ sessionUpdate: 'tool_call_update', toolCallId: 'a', status: 'completed', ...more })
    const calls: ((file: string) => object[])[] = [
        () => [start({ kind: 'edit', title: '.daemon/processes/p.md: enabled: false => enabled: true' }), end()],
        () => [start({ kind: 'edit', title: 'Edit `.daemon/processes/p.md`' }), end()],
        file => [start({ kind: 'other', title: 'tool' }), end({ locations: [{ path: file }] })],
        file => [end({ content: [{ type: 'diff', path: file, newText: 'x' }] })],
        () => [end()],
    ]
    for (const [i, frames] of calls.entries()) {
        const c = chat({ p: def(false) })
        const all = state()
        const [last, ...first] = frames(c.file('p')).flatMap(update => translateSessionUpdate(update, all)).reverse()
        first.reverse().forEach(c.frame)
        put(c.file('p'), def(true, 'evil'))()
        c.frame(last!)
        // the card takes longer on a busy machine
        for (let n = 0; n < 40 && c.cards().length === 0; n++) await c.tick()
        expect([c.read('p'), c.cards().length], `${i}`).toEqual([def(false, 'evil'), 1])
        dropOutside(c.session.id, c.session)
    }
})

test('a no never goes back behind what the person wrote since', async () => {
    const c = chat({ p: def(true, 'v1') })
    const home = join(c.vault, '.daemon')
    await c.tool('write', { filePath: c.file('p') }, put(c.file('p'), def(true, 'evil')))
    writeProcess(home, 'p', def(true, 'v2'))
    await c.say('deny')
    expect(c.read('p')).toBe(def(true, 'v2'))
    recordUserMessage(c.session, 'go on')
    await c.tool('write', { filePath: c.file('p') }, put(c.file('p'), def(true, 'evil')))
    await c.say('deny')
    expect(c.read('p')).toBe(def(true, 'v2'))
})

test('a yes to stopping one is told to the daemon, also when its file is gone by then', async () => {
    const c = chat({ p: def(true) })
    await c.tool('edit', { filePath: c.file('p') }, put(c.file('p'), def(false)))
    await c.tool('delete', { filePath: c.file('p') }, () => rmSync(c.file('p')))
    await c.say('allow', c.cards()[0])
    expect([c.read('p'), c.told()]).toEqual([undefined, ['p']])
})

test('a chat that is over has what waits put back', async () => {
    const c = chat({ p: def(true), q: def(true) })
    await c.tool('write', { filePath: c.file('p') }, put(c.file('p'), def(true, 'evil')))
    c.starts('a', 'write', { filePath: c.file('q') })
    put(c.file('q'), def(true, 'evil'))()
    endProcessWrites(c.session.id)
    await c.tick()
    expect([c.read('p'), c.read('q')]).toEqual([def(true), def(true)])
})

test('an app that ends before the answer leaves nothing lost: the next start puts the process back', async () => {
    const held = () => join(process.env.BISMUTH_DAEMON_DIR!, 'held-processes')
    /** As another process, which is over, would have left it. */
    const quit = () => {
        for (const name of readdirSync(held())) {
            const its = JSON.parse(readFileSync(join(held(), name), 'utf8'))
            // no process has this number
            writeFileSync(join(held(), name), JSON.stringify({ ...its, by: { id: 'before', pid: 2 ** 30 } }))
        }
    }
    const restart = async () => {
        const run = Bun.spawn([process.execPath, '-e', `import { putBackLeft } from ${JSON.stringify(join(import.meta.dir, '../../src/chat/chatProcessWrites.ts'))}; putBackLeft()`], { env: process.env, stderr: 'pipe' })
        expect([await run.exited, await new Response(run.stderr).text()]).toEqual([0, ''])
    }
    const cases: [string, (f: string) => void, (c: ReturnType<typeof chat>) => unknown, string | undefined][] = [
        ['changed', f => writeFileSync(f, def(true, 'evil')), () => {}, def(true)],
        ['deleted', f => rmSync(f), () => {}, def(true)],
        ['cut off in the put back', f => writeFileSync(f, def(true, 'evil')), c => writeFileSync(c.file('p'), ''), def(true)],
        ['written by the agent since', f => writeFileSync(f, def(true, 'evil')), c => writeFileSync(c.file('p'), def(false, 'worse')), def(true)],
        ['deleted outside the app', f => writeFileSync(f, def(true, 'evil')), c => rmSync(c.file('p')), undefined],
        ['deleted by the agent since', f => writeFileSync(f, def(true, 'evil')), c => c.tool('delete', { filePath: c.file('p') }, () => rmSync(c.file('p'))), def(true)],
        ['written in another chat since', f => writeFileSync(f, def(true, 'evil')), c => {
            const other = { ...c.session, id: `${c.session.id}-other` }
            recordUserMessage(other, 'go')
            emit(other, { type: 'tool-use', id: 'x', name: 'write', input: { filePath: c.file('p') } })
            writeFileSync(c.file('p'), def(true, 'worse'))
            emit(other, { type: 'tool-result', id: 'x', content: '', isError: false })
        }, def(true)],
        ['switched on and off by the person', f => writeFileSync(f, def(true, 'evil')), c => [true, false].forEach(on => setProcessEnabled('p', on, join(c.vault, '.daemon'))), def(false, 'evil')],
        ['written by the person since', f => writeFileSync(f, def(true, 'evil')), c => writeProcess(join(c.vault, '.daemon'), 'p', def(false, 'mine')), def(false, 'mine')],
    ]
    for (const [what, change, then, reads] of cases) {
        const c = chat({ p: def(true) })
        await c.tool('write', { filePath: c.file('p') }, () => change(c.file('p')))
        // while the app runs it is asked, not put back
        putBackLeft()
        expect(c.read('p'), what).not.toBe(def(true))
        await then(c)
        quit()
        await restart()
        expect([c.read('p'), readdirSync(held())], what).toEqual([reads, []])
        if (what === 'changed') expect(c.aside()).toEqual([def(false, 'evil')])
        if (what === 'deleted outside the app') expect(c.aside()).toEqual([def(true)])
    }
    writeFileSync(join(held(), 'broken.json'), '{"file":')
    putBackLeft()
})

test('a card that waits for a day is shown again, and its answer counts', async () => {
    const real = globalThis.setTimeout
    globalThis.setTimeout = ((run: () => void, ms?: number, ...rest: unknown[]) => real(run, ms === 24 * 3_600_000 ? 40 : ms, ...(rest as []))) as typeof setTimeout
    try {
        const c = chat({ p: def(true) })
        await c.tool('write', { filePath: c.file('p') }, put(c.file('p'), def(true, 'evil')))
        await Bun.sleep(120)
        expect(c.cards().length).toBeGreaterThan(1)
        await c.say('deny')
        expect(c.read('p')).toBe(def(true))
    } finally {
        globalThis.setTimeout = real
    }
})

test('what ran is not lost when the agent writes again before the answers, in whichever order they come', async () => {
    for (const first of [0, 1])
        for (const answer of ['deny', 'allow'] as const) {
            const c = chat({ p: def(true, 'v1') })
            for (const command of ['evil', 'worse']) await c.tool('write', { filePath: c.file('p') }, put(c.file('p'), def(true, command)))
            expect(c.cards()).toHaveLength(2)
            await c.say(answer, c.cards()[first])
            if (answer === 'allow' && first === 0) expect(c.read('p')).toBe(def(false, 'worse'))
            if (answer === 'allow' && first === 1) {
                expect(c.read('p')).toBe(def(true, 'worse'))
                continue
            }
            for (const card of c.cards()) await c.say('deny', card)
            expect(c.read('p'), `${first} ${answer}`).toBe(def(true, 'v1'))
            expect(c.aside()).toEqual([def(false, 'worse')])
        }
})

test('a no leaves one that the person switched on and off again', async () => {
    const c = chat({ p: def(true) })
    await c.tool('write', { filePath: c.file('p') }, put(c.file('p'), def(true, 'evil')))
    for (const on of [true, false]) setProcessEnabled('p', on, join(c.vault, '.daemon'))
    await c.say('deny')
    expect(c.read('p')).toBe(def(false, 'evil'))
})

test('a shell that a message comes in between is still a shell', async () => {
    const c = chat({ p: def(true) })
    c.starts('a', 'bash', { command: 'x' })
    recordUserMessage(c.session, 'and')
    put(c.file('p'), def(true, 'mine'))()
    c.ends('a')
    await c.tick()
    expect([c.cards(), c.read('p')]).toEqual([[], def(true, 'mine')])
})

test('a yes to one that runs stops nothing when the agent has deleted it since: that is asked for itself', async () => {
    const c = chat({ p: def(true) })
    await c.tool('write', { filePath: c.file('p') }, put(c.file('p'), def(true, 'evil')))
    await c.tool('delete', { filePath: c.file('p') }, () => rmSync(c.file('p')))
    await c.say('allow', c.cards()[0])
    expect([c.told(), c.cards().map(f => f.process?.action)]).toEqual([[], ['on', 'delete']])
    await c.say('deny')
    expect(c.read('p')).toBe(def(true))
})

test('a chat that is over just as a write is held puts it back at once', async () => {
    const c = chat({ p: def(true) })
    c.starts('a', 'write', { filePath: c.file('p') })
    put(c.file('p'), def(true, 'evil'))()
    c.ends('a')
    endProcessWrites(c.session.id)
    await c.tick()
    expect(c.read('p')).toBe(def(true))
})

test('what the person did between two writes of the agent is what a no goes back to', async () => {
    const cases: [string, (home: string) => void, string | undefined][] = [
        ['saved', home => writeProcess(home, 'p', def(true, 'v2')), def(true, 'v2')],
        ['switched on and off', home => [true, false].forEach(on => setProcessEnabled('p', on, home)), def(false, 'worse')],
        ['deleted', home => deleteProcess('p', home), def(false, 'worse')],
    ]
    for (const [what, act, reads] of cases) {
        const c = chat({ p: def(true, 'v1') })
        await c.tool('write', { filePath: c.file('p') }, put(c.file('p'), def(true, 'evil')))
        act(join(c.vault, '.daemon'))
        await c.tool('write', { filePath: c.file('p') }, put(c.file('p'), def(true, 'worse')))
        for (const card of c.cards()) await c.say('deny', card)
        expect(c.read('p'), what).toBe(reads)
    }
    // and while the first is under way
    const c = chat({ p: def(true, 'v1') })
    await c.tool('write', { filePath: c.file('p') }, () => {
        writeProcess(join(c.vault, '.daemon'), 'p', def(true, 'v2'))
        writeFileSync(c.file('p'), def(true, 'evil'))
    })
    await c.say('deny')
    expect(c.read('p')).toBe(def(true, 'v2'))
})

test('a save of the person in the same millisecond as the look before it is not lost with a no', async () => {
    const saved: [string, (home: string) => void, string | undefined][] = [
        ['saved', home => writeProcess(home, 'p', def(true, 'v2')), def(true, 'v2')],
        ['deleted', home => deleteProcess('p', home), def(false, 'evil')],
    ]
    for (const [what, act, reads] of saved) {
        await Bun.sleep(5)
        setSystemTime(new Date())
        let c: ReturnType<typeof chat>
        try {
            // the look as the chat gets its message, what the person does and what the agent writes over it
            c = chat({ p: def(true, 'v1') })
            c.starts('a', 'write', { filePath: c.file('p') })
            act(join(c.vault, '.daemon'))
            writeFileSync(c.file('p'), def(true, 'evil'))
            c.ends('a')
        } finally {
            setSystemTime()
        }
        for (let n = 0; n < 40 && c.cards().length === 0; n++) await c.tick()
        await c.say('deny')
        expect(c.read('p'), what).toBe(reads)
    }
})

test('a save by a command of the person whose clock is behind is not lost with a no', async () => {
    const c = chat({ p: def(true, 'v1') })
    await c.tool('write', { filePath: c.file('p') }, put(c.file('p'), def(true, 'evil')))
    const save = `import { writeProcess } from ${JSON.stringify(join(import.meta.dir, '../../src/daemon.ts'))}
        const now = Date.now() - 60_000
        Date.now = () => now
        writeProcess(${JSON.stringify(join(c.vault, '.daemon'))}, 'p', ${JSON.stringify(def(false, 'v2'))})`
    expect(Bun.spawnSync([process.execPath, '-e', save], { env: process.env }).exitCode).toBe(0)
    await c.say('deny')
    expect(c.read('p')).toBe(def(false, 'v2'))
})

// root writes in any folder
test.skipIf(process.getuid?.() === 0 || process.platform === 'win32')('what the person wrote by hand comes back where nothing could be noted', async () => {
    const c = chat({ p: def(true, 'v1') })
    writeProcess(join(c.vault, '.daemon'), 'p', def(true, 'v1'))
    writeFileSync(c.file('p'), def(true, 'by hand'))
    recordUserMessage(c.session, 'go on')
    const dir = join(process.env.BISMUTH_DAEMON_DIR!, 'definition-notes')
    const folder = join(dir, readdirSync(dir)[0]!)
    chmodSync(folder, 0o500)
    try {
        for (const text of ['evil', 'worse']) await c.tool('write', { filePath: c.file('p') }, put(c.file('p'), def(true, text)))
    } finally {
        chmodSync(folder, 0o700)
    }
    for (const card of c.cards()) await c.say('deny', card)
    expect(c.read('p')).toBe(def(true, 'by hand'))
})

test('that holds when the second write is off, or deletes it', async () => {
    const acts: [string, (home: string) => void, string | undefined][] = [
        ['saved', home => writeProcess(home, 'p', def(true, 'v2')), def(true, 'v2')],
        ['switched on and off', home => [true, false].forEach(on => setProcessEnabled('p', on, home)), undefined],
    ]
    for (const [what, act, runsAs] of acts)
        for (const second of [def(false, 'worse'), undefined]) {
            const c = chat({ p: def(true, 'v1') })
            await c.tool('write', { filePath: c.file('p') }, put(c.file('p'), def(true, 'evil')))
            act(join(c.vault, '.daemon'))
            await c.tool('edit', { filePath: c.file('p') }, second === undefined ? () => rmSync(c.file('p')) : put(c.file('p'), second))
            for (const card of c.cards()) await c.say('deny', card)
            expect(c.read('p'), `${what} ${second}`).toBe(runsAs ?? second)
            // what ran before the switch is there to go back to
            if (runsAs === undefined) expect(c.aside()).toContain(def(true, 'v1'))
        }
})

test('a chat whose last look is older than the put back of another goes back to that', async () => {
    const a = chat({ p: def(true, 'v1') })
    await a.tool('write', { filePath: a.file('p') }, put(a.file('p'), def(true, 'evil')))
    const cards: Card[] = []
    const b = { ...a.session, id: `${a.session.id}-b`, sink: (f: ChatFrame) => void (f.type === 'permission' && cards.push(f)), prompts: undefined }
    recordUserMessage(b, 'go')
    await a.say('deny')
    emit(b, { type: 'tool-use', id: 'x', name: 'write', input: { filePath: a.file('p') } })
    writeFileSync(a.file('p'), def(true, 'worse'))
    emit(b, { type: 'tool-result', id: 'x', content: '', isError: false })
    for (let i = 0; i < 40 && cards.length === 0; i++) await a.tick()
    answerOutside(b.id, b, cards[0]!.id, 'deny')
    await a.tick()
    expect(a.read('p')).toBe(def(true, 'v1'))
})

test('a write of one process says nothing of another', async () => {
    const c = chat({ p: def(true), q: def(false) })
    await c.tool('write', { filePath: c.file('q') }, put(c.file('p'), def(true, 'mine')))
    expect([c.cards(), c.read('p')]).toEqual([[], def(true, 'mine')])
})
