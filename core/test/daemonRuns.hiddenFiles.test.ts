// What an agent may learn from a run's record and what it may have put back, on real scratch vaults.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir } from './helpers'
import { ruled } from './support/agentRules'
import { commitVault } from '../src/backup'
import { gitNotItsOwn, hidesNotes, judgeRun, ownerOnlyRunPath } from '../src/daemonRuns/hiddenFiles'
import { pinRun, writeBlob } from '../src/daemonRuns/store'
import type { RunFile, RunRecord } from '../src/daemonRuns/types'
import { buildAgentDeny, buildDenyPaths, isDeniedPath, sandboxDenyRead, type DenyEntry, type VisibilityChannel } from '../src/visibility'
import { resolveVisibilityGate } from '../src/agentBackends/visibilityGate'
import { commandTier } from '../src/visibilityCliGate'

const savedDaemonDir = process.env.BISMUTH_DAEMON_DIR
const machine = tempDir('bismuth-hiddenruns-machine-')
beforeAll(() => {
    process.env.BISMUTH_DAEMON_DIR = machine
})
afterAll(() => {
    if (savedDaemonDir === undefined) delete process.env.BISMUTH_DAEMON_DIR
    else process.env.BISMUTH_DAEMON_DIR = savedDaemonDir
})
/** Whether an agent's rules close `path`. Not on Windows, which starts no agent in a vault that hides notes
 *  (windowsCore.test.ts), so there are no rules to follow there. */
const closed = (entries: DenyEntry[], tool: 'Read' | 'Edit', path: string) =>
    process.platform === 'win32' || ruled(buildAgentDeny(entries), tool, path)
/** Make `vault` the one vault this machine knows. */
const known = (vault: string) => writeFileSync(join(machine, 'vaults.json'), JSON.stringify([vault]))

async function vaultWith(files: Record<string, string>): Promise<string> {
    const vault = realpathSync(tempDir('bismuth-hiddenruns-'))
    for (const [rel, data] of Object.entries(files)) {
        mkdirSync(join(vault, rel, '..'), { recursive: true })
        writeFileSync(join(vault, rel), data)
    }
    await commitVault(vault, 'init')
    known(vault)
    return vault
}
const record = (files: RunFile[]): RunRecord => ({
    v: 1,
    id: 'aaaaaaaaa-0001',
    kind: 'cron',
    name: 'x',
    startedAt: '2026-01-01T00:00:00.000Z',
    files,
    others: [],
})
/** The record of a run that deleted `files`. */
async function deleted(vault: string, files: Record<string, string>): Promise<RunRecord> {
    const out: RunFile[] = []
    for (const [path, text] of Object.entries(files))
        out.push({
            area: 'vault',
            path,
            edits: [{ before: await writeBlob(vault, 'vault', new TextEncoder().encode(text)), after: null }],
        })
    const r = record(out)
    await pinRun(vault, r) // as the recorder does: contents no pin holds count as hidden
    return r
}
const judged = async (vault: string, r: RunRecord, channel: VisibilityChannel = 'daemon') => {
    const j = await judgeRun(vault, await buildDenyPaths(vault, channel), channel, r)
    return { hidden: [...j.hidden].sort(), withheld: [...j.withheld].sort(), unchecked: j.unchecked }
}
const hiddenOf = async (vault: string, r: RunRecord, channel: VisibilityChannel = 'daemon') =>
    (await judged(vault, r, channel)).hidden

/** A hidden note's words, enough of them to be known by. */
const SECRET_WORDS = 'the quiet falcon leaves the northern harbour before the second bell rings\n'

describe('judgeRun', () => {
    test('a deleted file is hidden by the same reading of its text as one on disk', async () => {
        const vault = await vaultWith({ 'a.md': 'x\n' })
        const forms: Record<string, string> = {
            'plain.md': '---\nvisibility: hidden\n---\ns\n',
            'list.md': '---\nvisibility: [hidden]\n---\ns\n',
            'capital.md': '---\nvisibility: Hidden\n---\ns\n',
            'block.md': '---\nvisibility: >-\n  hidden\n---\ns\n',
            'quotedkey.md': '---\n"visibility" : "hidden"\n---\ns\n',
            'far.md': `---\nnote: ${'x'.repeat(6000)}\nvisibility: hidden\n---\ns\n`,
            'crlf.md': '---\r\nvisibility: hidden\r\n---\r\ns\r\n',
            'broken.md': '---\nvisibility: [\n---\ns\n',
            'b.base.jsonl': '{"type":"base","visibility":"hidden"}\n',
            'badbase.base.jsonl': 'not json\n',
        }
        const open = {
            'says.md': 'a note about visibility: hidden\n',
            'all.md': '---\nvisibility: all\n---\ns\n',
        }
        const r = await deleted(vault, { ...forms, ...open })
        expect(await hiddenOf(vault, r)).toEqual(Object.keys(forms).sort())
    })

    test('chat may see a deleted chat-only note, the daemon may not', async () => {
        const vault = await vaultWith({ 'a.md': 'x\n' })
        const r = await deleted(vault, { 'c.md': '---\nvisibility: chat-only\n---\ns\n' })
        expect(await hiddenOf(vault, r, 'daemon')).toEqual(['c.md'])
        expect(await hiddenOf(vault, r, 'chat')).toEqual([])
    })

    test('a deleted file beside a hidden one of its name is hidden with it', async () => {
        const vault = await vaultWith({ 'a.md': 'x\n' })
        const r = await deleted(vault, {
            'secret.md': '---\nvisibility: hidden\n---\ns\n',
            'secret.draw.png': 'ink',
            'other/secret.draw': 'ink',
        })
        expect(await hiddenOf(vault, r)).toEqual(['secret.draw.png', 'secret.md'])
    })

    test('a hidden note moved since the run is left out by its words, the other deleted files are not', async () => {
        const vault = await vaultWith({ 'Hidden/divorce.md': SECRET_WORDS, '.settings': 'folderVisibility:\n  Hidden: hidden\n' })
        renameSync(join(vault, 'Hidden'), join(vault, 'Private'))
        writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  Private: hidden\n')
        // the record gives the note a path no rule covers, as a rename before the run's would
        const r = await deleted(vault, { 'old/divorce.md': `# then\n${SECRET_WORDS}`, 'gone.md': 'plain\n', 'Private/x.md': 'y\n' })
        expect(await judged(vault, r)).toEqual({ hidden: ['Private/x.md', 'old/divorce.md'], withheld: [], unchecked: false })
    })

    test('a visible file whose old text quotes a hidden note keeps its name and loses its text', async () => {
        const vault = await vaultWith({ 'secret.md': `---\nvisibility: hidden\n---\n${SECRET_WORDS}`, 'a.md': 'now\n', 'b.md': 'now\n' })
        const blob = (text: string) => writeBlob(vault, 'vault', new TextEncoder().encode(text))
        const after = await blob('now\n')
        const r = record([
            { area: 'vault', path: 'a.md', edits: [{ before: await blob(`I copied: ${SECRET_WORDS}`), after }] },
            { area: 'vault', path: 'b.md', edits: [{ before: await blob('before\n'), after }] },
        ])
        await pinRun(vault, r)
        expect(await judged(vault, r)).toEqual({ hidden: [], withheld: ['a.md'], unchecked: false })
    })

    test('a file that is not text is known where it is a hidden file to the byte', async () => {
        const bytes = new Uint8Array([1, 0, 2, 0, 3])
        const vault = await vaultWith({ '.settings': 'folderVisibility:\n  Hidden: hidden\n', 'Hidden/a.md': 'x\n' })
        writeFileSync(join(vault, 'Hidden', 'scan.bin'), bytes)
        const r = record([
            { area: 'vault', path: 'was.bin', edits: [{ before: await writeBlob(vault, 'vault', bytes), after: null }] },
            { area: 'vault', path: 'other.bin', edits: [{ before: await writeBlob(vault, 'vault', new Uint8Array([9, 0])), after: null }] },
        ])
        await pinRun(vault, r)
        expect(await hiddenOf(vault, r)).toEqual(['was.bin'])
    })

    test('contents that no pin of the run holds count as hidden where notes are hidden, not elsewhere', async () => {
        const secret = { 'secret.md': '---\nvisibility: hidden\n---\ns\n' }
        for (const [files, hidden] of [[secret, ['forged.md']], [{ 'a.md': 'x\n' }, []]] as const) {
            const vault = await vaultWith(files)
            const before = await writeBlob(vault, 'vault', new TextEncoder().encode('plain\n'))
            const r = record([{ area: 'vault', path: 'forged.md', edits: [{ before, after: null }] }])
            expect(await hiddenOf(vault, r)).toEqual([...hidden])
        }
    })

    test('a shell that cannot open the hidden notes learns no old text and no file gone from disk', async () => {
        const vault = await vaultWith({ 'secret.md': '---\nvisibility: hidden\n---\ns\n', 'a.md': 'now\n' })
        const r = await deleted(vault, { 'a.md': 'was\n', 'gone.md': 'plain\n' })
        const entries = await buildDenyPaths(vault, 'daemon')
        const saved = process.env.SANDBOX_RUNTIME
        process.env.SANDBOX_RUNTIME = '1'
        try {
            const j = await judgeRun(vault, entries, 'daemon', r)
            expect([[...j.hidden], [...j.withheld], j.unchecked]).toEqual([['gone.md'], ['a.md'], true])
        } finally {
            if (saved === undefined) delete process.env.SANDBOX_RUNTIME
            else process.env.SANDBOX_RUNTIME = saved
        }
    })
})

describe('hidesNotes', () => {
    const hides = async (vault: string, channel: VisibilityChannel = 'daemon') =>
        hidesNotes(vault, await buildDenyPaths(vault, channel), channel)

    test('not in a vault that hides nothing, or only chats', async () => {
        const vault = await vaultWith({ 'a.md': 'x\n' })
        expect(await hides(vault)).toBe(false)
        const chat = { rel: '/c/x.jsonl', abs: '/c/x.jsonl', kind: 'chat' as const }
        expect(await hidesNotes(vault, [chat], 'daemon')).toBe(false)
    })

    test('by a hidden note, or by a rule for a folder with nothing in it, per channel', async () => {
        const note = await vaultWith({ 'a.md': '---\nvisibility: chat-only\n---\n' })
        expect(await hides(note, 'daemon')).toBe(true)
        expect(await hides(note, 'chat')).toBe(false)
        const rule = await vaultWith({ '.settings': 'folderVisibility:\n  Gone: hidden\n' })
        expect(await hides(rule, 'chat')).toBe(true)
    })
})

describe('gitNotItsOwn', () => {
    test('when the git of the vault or its memory is missing, a link or a gitfile', async () => {
        const other = await vaultWith({ 'a.md': 'x\n' })
        const bare = tempDir('bismuth-hiddenruns-')
        known(bare)
        expect(await gitNotItsOwn(bare)).toBe(true)
        symlinkSync(join(other, '.git'), join(bare, '.git'))
        expect(await gitNotItsOwn(bare)).toBe(true)
        const vault = await vaultWith({ 'a.md': 'x\n', '.daemon/memory/m.md': 'x\n' })
        expect(await gitNotItsOwn(vault)).toBe(false)
        known(other) // a folder the machine does not know may borrow another vault's objects
        expect(await gitNotItsOwn(vault)).toBe(true)
        known(vault)
        writeFileSync(join(vault, '.daemon', 'memory', '.git'), `gitdir: ${join(other, '.git')}\n`)
        expect(await gitNotItsOwn(vault)).toBe(true)
    })
})

describe('ownerOnlyRunPath', () => {
    const of = (vault: string, path: string, area: RunFile['area'] = 'vault') =>
        ownerOnlyRunPath(vault, record([{ area, path, edits: [{ before: null, after: null }] }]))

    test('ordinary notes, memory notes and pages are not owner-only', async () => {
        const vault = await vaultWith({ 'a.md': 'x\n' })
        for (const p of ['a.md', 'S/b.md', 'S/p.pdf.draw', '.daemon/pages/p.md', 'my settings.md', 'git/config'])
            expect([p, of(vault, p)]).toEqual([p, undefined])
        expect(of(vault, 'topics/m.md', 'memory')).toBeUndefined()
        expect(of(vault, '.claude/settings.json', 'memory')).toBe('.daemon/memory/.claude/settings.json')
    })

    test('a vault that is itself the daemon folder still guards the process definitions', async () => {
        const vault = await vaultWith({ '.daemon/processes/p.md': 'x\n' })
        expect(of(join(vault, '.daemon'), 'processes/evil.md')).toBe('processes/evil.md')
        expect(of(join(vault, '.daemon'), 'pages/p.md')).toBeUndefined()
    })
})

describe('the run records of a vault that hides notes', () => {
    const run = '.daemon/logs/runs/aaaaaaaaa-0001.json'
    const SECRET = { 'secret.md': '---\nvisibility: hidden\n---\ns\n' }

    test('are denied as one folder, in every list', async () => {
        const vault = await vaultWith({ ...SECRET, [run]: '{"v":1}', '.daemon/logs/dream.log': 'x\n' })
        const entries = await buildDenyPaths(vault, 'chat')
        expect(entries.map(e => e.rel)).toEqual(['secret.md', '.daemon/logs/runs'])
        expect(isDeniedPath(entries, run)).toBe(true)
        expect(isDeniedPath(entries, join(vault, run.toUpperCase()))).toBe(true)
        expect(isDeniedPath(entries, '.daemon/logs/dream.log')).toBe(false)
        for (const tool of ['Read', 'Edit'] as const) expect(closed(entries, tool, join(vault, run))).toBe(true)
    })

    test('a records folder the sandbox will not list does not make the vault undetermined', async () => {
        const vault = await vaultWith({ ...SECRET, [run]: '{"v":1}' })
        const dir = join(vault, '.daemon', 'logs', 'runs')
        chmodSync(dir, 0o000)
        try {
            expect((await buildDenyPaths(vault, 'chat')).map(e => e.rel)).toContain('secret.md')
        } finally {
            chmodSync(dir, 0o755)
        }
    })

    test('a linked logs folder is denied where it really is', async () => {
        const vault = await vaultWith({ ...SECRET, [run]: '{"v":1}' })
        const away = realpathSync(tempDir('bismuth-hiddenruns-away-'))
        renameSync(join(vault, '.daemon', 'logs'), join(away, 'logs'))
        symlinkSync(join(away, 'logs'), join(vault, '.daemon', 'logs'))
        const entries = await buildDenyPaths(vault, 'chat')
        expect(isDeniedPath(entries, join(away, 'logs', 'runs', 'aaaaaaaaa-0001.json'))).toBe(true)
    })

    test('the sandbox denies the folder before the first record, and not in a vault that hides only chats', async () => {
        const vault = await vaultWith(SECRET)
        const dir = join(vault, '.daemon', 'logs', 'runs')
        expect(sandboxDenyRead(await buildDenyPaths(vault, 'chat'), vault)).toContain(dir)
        const chat = { rel: '/c/x.jsonl', abs: '/c/x.jsonl', kind: 'chat' as const }
        expect(sandboxDenyRead([chat], vault)).toEqual(['/c/x.jsonl'])
    })

    test('the notes of the app\'s own saves are denied too, before the first one', async () => {
        const notes = '.daemon/state/user-writes.jsonl'
        const vault = await vaultWith({ ...SECRET, [notes]: '{"p":["secret.md"]}\n' })
        const entries = await buildDenyPaths(vault, 'chat')
        expect(entries.map(e => e.rel)).toEqual(['secret.md', '.daemon/state'])
        expect(isDeniedPath(entries, notes)).toBe(true)
        expect(closed(entries, 'Read', join(vault, notes))).toBe(true)
        const bare = await vaultWith(SECRET)
        expect(sandboxDenyRead(await buildDenyPaths(bare, 'chat'), bare)).toContain(join(bare, '.daemon', 'state'))
    })

    test('are no entry where nothing is hidden, and are not counted as a note', async () => {
        expect(await buildDenyPaths(await vaultWith({ 'a.md': 'x\n', [run]: '{"v":1}' }), 'daemon')).toEqual([])
        const vault = await vaultWith({ ...SECRET, [run]: '{"v":1}' })
        const verdict = await resolveVisibilityGate('openclaw', 'chat', vault)
        expect(verdict).toMatchObject({ allowed: false, restrictedCount: 1 })
        expect((verdict as { message: string }).message).toContain('1 note ')
    })
})

test('changes and undo are gated as filtered commands, the rest of `daemon` stays always safe', () => {
    expect(commandTier(['daemon', 'changes', 'x'])).toBe('filtered')
    expect(commandTier(['daemon', 'undo', 'x'])).toBe('filtered')
    expect(commandTier(['daemon', 'logs'])).toBe('always-safe')
})
