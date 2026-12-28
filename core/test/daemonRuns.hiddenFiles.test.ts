// What an agent may learn from a run's record and what it may have put back, on real scratch vaults.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir } from './helpers'
import { ruled } from './support/agentRules'
import { commitVault } from '../src/backup'
import { hiddenRunPaths, historyClosed, ownerOnlyRunPath } from '../src/daemonRuns/hiddenFiles'
import { writeBlob } from '../src/daemonRuns/store'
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
    return record(out)
}
const hiddenOf = async (vault: string, r: RunRecord, channel: VisibilityChannel = 'daemon') =>
    [...(await hiddenRunPaths(vault, await buildDenyPaths(vault, channel), channel, r))].sort()

describe('hiddenRunPaths', () => {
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

    test('in a vault that hides notes every file gone from disk is left out, a renamed hidden one included', async () => {
        const vault = await vaultWith({ 'Hidden/divorce.md': 'x\n', 'a.md': 'x\n', '.settings': 'folderVisibility:\n  Hidden: hidden\n' })
        renameSync(join(vault, 'Hidden'), join(vault, 'Private'))
        writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  Private: hidden\n')
        const r = await deleted(vault, { 'Hidden/divorce.md': 'x\n', 'a.md': 'x\n', 'gone.md': 'plain\n' })
        expect(await hiddenOf(vault, r)).toEqual(['Hidden/divorce.md', 'gone.md'])
    })
})

describe('historyClosed', () => {
    const closed = async (vault: string, channel: VisibilityChannel = 'daemon') =>
        historyClosed(vault, await buildDenyPaths(vault, channel), channel)

    test('open in a vault that hides nothing, or only chats', async () => {
        const vault = await vaultWith({ 'a.md': 'x\n' })
        expect(await closed(vault)).toBeNull()
        const chat = { rel: '/c/x.jsonl', abs: '/c/x.jsonl', kind: 'chat' as const }
        expect(await historyClosed(vault, [chat], 'daemon')).toBeNull()
    })

    test('closed by a hidden note, or by a rule for a folder with nothing in it, per channel', async () => {
        const note = await vaultWith({ 'a.md': '---\nvisibility: chat-only\n---\n' })
        expect(await closed(note, 'daemon')).toBe('hides-notes')
        expect(await closed(note, 'chat')).toBeNull()
        const rule = await vaultWith({ '.settings': 'folderVisibility:\n  Gone: hidden\n' })
        expect(await closed(rule, 'chat')).toBe('hides-notes')
    })

    test('closed when the git of the vault or its memory is missing, a link or a gitfile', async () => {
        const other = await vaultWith({ 'a.md': 'x\n' })
        const bare = tempDir('bismuth-hiddenruns-')
        known(bare)
        expect(await closed(bare)).toBe('not-its-own-git')
        symlinkSync(join(other, '.git'), join(bare, '.git'))
        expect(await closed(bare)).toBe('not-its-own-git')
        const vault = await vaultWith({ 'a.md': 'x\n', '.daemon/memory/m.md': 'x\n' })
        expect(await closed(vault)).toBeNull()
        known(other) // a folder the machine does not know may borrow another vault's objects
        expect(await closed(vault)).toBe('not-its-own-git')
        known(vault)
        writeFileSync(join(vault, '.daemon', 'memory', '.git'), `gitdir: ${join(other, '.git')}\n`)
        expect(await closed(vault)).toBe('not-its-own-git')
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
