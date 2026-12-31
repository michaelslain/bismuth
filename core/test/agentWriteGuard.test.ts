// The checks before a tool call of a session in a vault that hides something: a search may look anywhere but must not
// name a hidden place, and a write of the settings goes by their own check, in a vault that hides nothing too.
import { afterAll, describe, expect, test } from 'bun:test'
import { linkSync, mkdirSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { guardSettings, guardWrites, type SessionHooks } from '../src/agentWriteGuard'
import { writeReach } from '../src/agentWriteReach'
import { allowOnce, commandPrint, setFullAuto } from '../src/outsideWriteStore'
import { buildDenyPaths } from '../src/visibility'
import { bismuthHome } from '../src/bismuthHome'
import { makeVault, tempDir } from './helpers'
import { sweepTempDirs } from './tempDirs'

afterAll(sweepTempDirs)

const RULES = 'folderVisibility:\n  Private: hidden\n'

async function vaultWith() {
    const vault = realpathSync(makeVault({ '.settings': RULES, 'Private/a.md': 'x', 'Mixed/s.md': '---\nvisibility: hidden\n---\nx', 'Mixed/o.md': 'x', 'Open/o.md': 'x', 'Clean/c.md': 'x' }))
    symlinkSync('../Mixed/s.md', join(vault, 'Open/link.md'))
    return { vault, entries: await buildDenyPaths(vault, 'daemon') }
}

async function said(hooks: SessionHooks, tool_name: string, tool_input: object, cwd: string) {
    const out = (await hooks.PreToolUse![0]!.hooks[0]!({ tool_name, tool_input, cwd } as never, 't', { signal: new AbortController().signal })) as {
        hookSpecificOutput?: { permissionDecision: string; permissionDecisionReason: string }
    }
    return out.hookSpecificOutput
}

describe('a search in a vault that hides notes', () => {
    test('is refused only where it names a hidden place, with a Claude Code that leaves hidden files out', async () => {
        const { vault, entries } = await vaultWith()
        const reach = writeReach(vault, entries)
        reach.skipsHidden = true
        const hooks = guardWrites(reach)
        for (const input of [{}, { path: vault }, { path: 'Mixed' }, { path: join(vault, 'Open') }])
            expect(await said(hooks, 'Grep', { pattern: 'x', ...input }, vault), JSON.stringify(input)).toBeUndefined()
        expect(await said(hooks, 'Glob', { pattern: '**/*' }, vault)).toBeUndefined()
        for (const [tool, input] of [['Grep', { path: 'Private' }], ['Grep', { path: 'Mixed/s.md' }], ['Grep', { path: 'Open/link.md' }], ['Glob', { pattern: 'Private/*' }]] as const) {
            const out = await said(hooks, tool, { pattern: 'x', ...input }, vault)
            expect(out?.permissionDecision, JSON.stringify(input)).toBe('deny')
            expect(out?.permissionDecisionReason).not.toMatch(/Private|s\.md|link/)
        }
    })

    test('is refused where its folder holds a hidden file, with a Claude Code that is not vouched for', async () => {
        const { vault, entries } = await vaultWith()
        const hooks = guardWrites(writeReach(vault, entries))
        for (const path of ['Clean', join(vault, 'Open/o.md')]) expect(await said(hooks, 'Grep', { pattern: 'x', path }, vault), path).toBeUndefined()
        for (const path of [vault, 'Mixed']) {
            const out = await said(hooks, 'Grep', { pattern: 'x', path }, vault)
            expect(out?.permissionDecisionReason, path).toContain('`grep -r` or `rg` in the shell')
            expect(out?.permissionDecisionReason).not.toMatch(/Private|s\.md/)
        }
    })
})

describe('a file tool in a vault that hides notes', () => {
    test('opens no hidden one, whatever rules the session has, and any other', async () => {
        const { vault, entries } = await vaultWith()
        const hooks = guardWrites(writeReach(vault, entries))
        for (const file_path of ['Private/a.md', join(vault, 'Mixed/s.md'), 'mixed/../Mixed/s.md', 'Open/link.md', 'Private/new.md']) {
            const out = await said(hooks, 'Read', { file_path }, vault)
            expect(out?.permissionDecision, file_path).toBe('deny')
            expect(out?.permissionDecisionReason).not.toMatch(/Private|s\.md|link/)
        }
        for (const file_path of ['Mixed/o.md', join(vault, 'Open/o.md'), '.settings', 'none.md', '/etc/hosts']) expect(await said(hooks, 'Read', { file_path }, vault), file_path).toBeUndefined()
    })

    test("where an organisation has only its own rules count, a mention of one is stopped and no search is taken to leave one out", async () => {
        const { vault, entries } = await vaultWith()
        const reach = writeReach(vault, entries)
        reach.skipsHidden = true
        const hooks = guardWrites(reach)
        const mention = async (prompt: string) => ((await hooks.UserPromptSubmit!.at(-1)!.hooks[0]!({ prompt, cwd: vault } as never, undefined, { signal: new AbortController().signal })) as { decision?: string }).decision
        const search = async () => (await said(hooks, 'Grep', { pattern: 'x', path: 'Mixed' }, vault))?.permissionDecision
        expect([await mention('see @Mixed/s.md'), await search()]).toEqual([undefined, undefined])
        const config = process.env.CLAUDE_CONFIG_DIR
        process.env.CLAUDE_CONFIG_DIR = tempDir('config-')
        try {
            writeFileSync(join(process.env.CLAUDE_CONFIG_DIR, 'remote-settings.json'), '{"allowManagedPermissionRulesOnly":true}')
            expect([await mention('see @Mixed/s.md'), await mention('see @Mixed/o.md'), await search()]).toEqual(['block', undefined, 'deny'])
        } finally {
            if (config === undefined) delete process.env.CLAUDE_CONFIG_DIR
            else process.env.CLAUDE_CONFIG_DIR = config
        }
    })
})

describe('a write of the settings', () => {
    test('that hides nothing less goes past the closed settings, and one that shows a note does not', async () => {
        const { vault, entries } = await vaultWith()
        const hooks = guardWrites(writeReach(vault, entries), {}, () => true)
        const write = (content: string) => said(hooks, 'Write', { file_path: join(vault, '.settings'), content }, vault)
        expect(await write(`${RULES}graph: {}\n`)).toBeUndefined()
        expect((await write('graph: {}\n'))?.permissionDecision).toBe('deny')
        expect((await said(hooks, 'Write', { file_path: '.daemon/processes/p.md', content: 'x' }, vault))?.permissionDecision).toBe('ask')
    })

    test('is checked in a vault that hides nothing, and no other write is', async () => {
        const vault = realpathSync(makeVault({ '.settings': 'agents:\n  lockSettings: true\n' }))
        const hooks = guardSettings(vault)
        expect((await said(hooks, 'Write', { file_path: '.settings', content: 'x: 1\n' }, vault))?.permissionDecisionReason).toContain('locked')
        expect(await said(hooks, 'Write', { file_path: 'a.md', content: 'x' }, vault)).toBeUndefined()
    })
})

describe('a write outside a vault that hides nothing', () => {
    const vaultOf = (settings = '') => realpathSync(makeVault({ '.settings': settings, 'a.md': 'a' }))
    const reasonFor = async (vault: string, file_path: string, content = 'x: 1\n') => (await said(guardSettings(vault), 'Write', { file_path, content }, vault))?.permissionDecisionReason

    test('is refused in the folder of Bismuth itself, by a link too, with full auto on as well', async () => {
        const vault = vaultOf('agents:\n  fullAuto: true\n')
        mkdirSync(bismuthHome(), { recursive: true })
        symlinkSync(bismuthHome(), join(vault, 'Own'))
        setFullAuto(vault, true)
        try {
            for (const path of [bismuthHome('vaults.json'), bismuthHome('outside-writes.json'), bismuthHome('new/x.md'), 'Own/x.json'])
                expect(await reasonFor(vault, path), path).toContain('No agent may write in the folder where Bismuth keeps its own files')
        } finally {
            setFullAuto(vault, false)
        }
        for (const path of ['b.md', join(realpathSync(tempDir('open-')), 'b.md')]) expect(await reasonFor(vault, path), path).toBeUndefined()
    })

    test('passes in a vault that is itself kept in the folder of Bismuth', async () => {
        const vault = bismuthHome('kept-vault')
        mkdirSync(vault, { recursive: true })
        expect(await reasonFor(vault, join(vault, 'b.md'))).toBeUndefined()
        expect(await reasonFor(vault, bismuthHome('vaults.json'))).toBeDefined()
    })

    test("leaves the person's own settings of any vault to them, one this machine does not list included", async () => {
        const [vault, fresh] = [vaultOf(), realpathSync(tempDir('fresh-'))]
        const locked = vaultOf('agents:\n  lockSettings: true\n')
        const auto = 'agents:\n  fullAuto: true\n'
        expect(await reasonFor(vault, join(fresh, '.settings'), auto)).toContain('only the person can turn agents.fullAuto on')
        expect(await reasonFor(vault, join(fresh, '.settings/settings.yaml'), auto)).toContain('agents.fullAuto')
        expect(await reasonFor(vault, join(fresh, '.settings'), 'graph: {}\n')).toBeUndefined()
        expect(await reasonFor(vault, join(locked, '.settings'), 'graph: {}\n')).toContain('locked')
        // the file of another program
        expect(await reasonFor(vault, join(fresh, 'settings.yaml'), '- a\n')).toBeUndefined()
        mkdirSync(join(fresh, '.daemon'))
        expect(await reasonFor(vault, join(fresh, 'settings.yaml'), auto)).toContain('agents.fullAuto')
    })
})

describe('a write in a vault that holds others', () => {
    const auto = 'agents:\n  fullAuto: true\n'
    const reasonOf = async (hooks: SessionHooks, vault: string, file_path: string, content = 'x: 1\n') => (await said(hooks, 'Write', { file_path, content }, vault))?.permissionDecisionReason

    test('is refused in the folder of Bismuth, whether the vault hides something or not', async () => {
        const vault = realpathSync(makeVault({ '.settings': RULES, 'Private/a.md': 'x', '.bismuth/a.json': '{}' }))
        const before = process.env.BISMUTH_HOME
        process.env.BISMUTH_HOME = join(vault, '.bismuth')
        try {
            for (const hooks of [guardSettings(vault), guardWrites(writeReach(vault, await buildDenyPaths(vault, 'daemon')))]) {
                for (const file of ['vaults.json', 'outside-writes.json', 'daemon/vaults.json']) expect(await reasonOf(hooks, vault, join(vault, '.bismuth', file)), file).toContain('its own files')
                expect(await reasonOf(hooks, vault, 'b.md')).toBeUndefined()
            }
        } finally {
            if (before === undefined) delete process.env.BISMUTH_HOME
            else process.env.BISMUTH_HOME = before
        }
    })

    test('goes by the settings of the one it lands in, and by nothing else there, whether the vault hides something or not', async () => {
        const inner = { 'Work/in/.settings': 'agents:\n  lockSettings: true\n', 'Work/hides/.settings': 'folderVisibility:\n  Sec: hidden\n', 'Work/hides/Sec/s.md': 's' }
        for (const rules of [{ '.settings': '' }, { '.settings': RULES, 'Private/a.md': 'x' }] as Record<string, string>[]) {
            const vault = realpathSync(makeVault({ ...rules, ...inner }))
            const hooks = rules['.settings'] ? guardWrites(writeReach(vault, await buildDenyPaths(vault, 'daemon'))) : guardSettings(vault)
            expect(await reasonOf(hooks, vault, 'Work/in/.settings', 'graph: {}\n')).toContain('locked')
            expect(await reasonOf(hooks, vault, 'Work/hides/.settings', 'graph: {}\n')).toBeDefined()
            expect(await reasonOf(hooks, vault, 'Work/new/.settings', auto)).toContain('agents.fullAuto')
            for (const path of ['Work/new/.settings', 'Work/in/n.md', 'Work/hides/n.md']) expect(await reasonOf(hooks, vault, path, 'graph: {}\n'), path).toBeUndefined()
        }
    })

    test('knows settings that are a link to a file of another name, by either', async () => {
        const [vault, dots] = [realpathSync(makeVault({ '.settings': '', 'in/a.md': 'a' })), realpathSync(tempDir('dots-'))]
        writeFileSync(join(dots, 'bismuth.yaml'), 'agents:\n  lockSettings: true\n')
        symlinkSync(join(dots, 'bismuth.yaml'), join(vault, 'in/.settings'))
        for (const path of ['in/.settings', join(dots, 'bismuth.yaml')]) expect(await reasonOf(guardSettings(vault), vault, path), path).toContain('locked')
        expect(await reasonOf(guardSettings(vault), vault, join(dots, 'other.yaml'))).toBeUndefined()
    })
})

describe('a write of a background process in a vault that hides nothing', () => {
    const def = (enabled: boolean, command = 'rsync', body = 'words') => `---\nname: "P"\ncommand: ${command}\nenabled: ${enabled}\n---\n\n${body}\n`
    const vaultOf = (settings = '') => realpathSync(makeVault({ '.settings': settings, 'a.md': 'a', '.daemon/processes/on.md': def(true), '.daemon/processes/off.md': def(false) }))
    const isRefused = async (vault: string, rel: string, input: Record<string, unknown>, tool = 'Write') =>
        (await said(guardSettings(vault), tool, { file_path: rel, ...input }, vault))?.permissionDecision === 'deny'
    const edit = (old_string: string, new_string: string) => ({ old_string, new_string })

    test('is refused where it has the daemon run something else, and points at the command that asks', async () => {
        const vault = vaultOf()
        const reason = (await said(guardSettings(vault), 'Write', { file_path: '.daemon/processes/new.md', content: def(true) }, vault))?.permissionDecisionReason
        expect(reason).toContain('bismuth daemon process toggle')
        for (const content of [def(true, 'evil'), def(false), '']) expect(await isRefused(vault, '.daemon/processes/on.md', { content }), content).toBe(true)
        expect(await isRefused(vault, '.daemon/processes/off.md', { content: def(true) })).toBe(true)
        // no line to turn it off: the daemon takes it as on
        expect(await isRefused(vault, '.daemon/processes/new.md', { content: '---\ncommand: evil\n---\n' })).toBe(true)
        expect(await isRefused(vault, '.daemon/processes/on.md', edit('rsync', 'evil'), 'Edit')).toBe(true)
        expect(await isRefused(vault, '.daemon/processes/on.md', edit('not there', 'x'), 'Edit')).toBe(true)
    })

    test('passes where the daemon runs the same as before', async () => {
        const vault = vaultOf()
        for (const name of ['new', 'off']) expect(await isRefused(vault, `.daemon/processes/${name}.md`, { content: def(false, 'other') }), name).toBe(false)
        expect(await isRefused(vault, '.daemon/processes/on.md', edit('words', 'other words'), 'Edit')).toBe(false)
        for (const rel of ['a.md', '.daemon/processes/sub/x.md', '.daemon/processes/notes.txt', '.daemon/crons/c.md']) expect(await isRefused(vault, rel, { content: def(true) }), rel).toBe(false)
    })

    test('is refused by any other path to the file, and in another vault', async () => {
        const [vault, other] = [vaultOf(), vaultOf()]
        const processes = join(vault, '.daemon/processes')
        symlinkSync(processes, join(vault, 'Way'))
        writeFileSync(join(vault, 'kept.md'), def(true))
        symlinkSync(join(vault, 'kept.md'), join(processes, 'kept.md'))
        symlinkSync(join(vault, 'later.md'), join(processes, 'later.md'))
        linkSync(join(processes, 'on.md'), join(vault, 'twice.md'))
        linkSync(join(vault, 'kept.md'), join(vault, 'kept-twice.md'))
        // one that leads up from a link, and a folder that is no vault yet
        symlinkSync(join(vault, '.daemon/crons'), join(vault, 'Crons'))
        mkdirSync(join(vault, '.daemon/crons'))
        symlinkSync('Crons/../processes/later.md', join(vault, 'up.md'))
        const paths = ['kept-twice.md', 'up.md', 'none/.daemon/processes/p.md', 'Way/on.md', 'Way/new.md', 'kept.md', 'later.md', 'twice.md', join(other, '.daemon/processes/new.md')]
        for (const rel of paths) expect(await isRefused(vault, rel, { content: def(true, 'evil') }), rel).toBe(true)
        expect(await isRefused(vault, 'twice.md', edit('words', 'more'), 'Edit')).toBe(false)
    })

    test('is refused in a vault that only the folder of a listed one shows, by a link of it', async () => {
        const [vault, listed] = [vaultOf(), vaultOf()]
        const inner = join(listed, 'Work/inner')
        const kept = realpathSync(tempDir('kept-'))
        mkdirSync(join(inner, '.daemon'), { recursive: true })
        symlinkSync(kept, join(inner, '.daemon/processes'))
        expect(await isRefused(vault, join(kept, 'p.md'), { content: def(true) })).toBe(false)
        const before = process.env.BISMUTH_DAEMON_DIR
        process.env.BISMUTH_DAEMON_DIR = realpathSync(tempDir('daemon-'))
        writeFileSync(join(process.env.BISMUTH_DAEMON_DIR, 'vaults.json'), JSON.stringify([listed]))
        try {
            expect(await isRefused(vault, join(kept, 'p.md'), { content: def(true) })).toBe(true)
            expect(await isRefused(vault, join(kept, 'p.md'), { content: def(false) })).toBe(false)
        } finally {
            if (before === undefined) delete process.env.BISMUTH_DAEMON_DIR
            else process.env.BISMUTH_DAEMON_DIR = before
        }
    })

    test.skipIf(process.platform === 'win32')('is refused, and not waited for, where the file is a pipe', async () => {
        const vault = vaultOf()
        Bun.spawnSync(['mkfifo', join(vault, '.daemon/processes/pipe.md')])
        expect(await isRefused(vault, '.daemon/processes/pipe.md', { content: def(true) })).toBe(true)
    })

    test('passes with full auto on in the vault of the process, and only there', async () => {
        const [vault, other] = [vaultOf('agents:\n  fullAuto: true\n'), vaultOf()]
        setFullAuto(vault, true)
        try {
            expect(await isRefused(vault, '.daemon/processes/on.md', { content: def(true, 'mine') })).toBe(false)
            expect(await isRefused(vault, join(other, '.daemon/processes/on.md'), { content: def(true, 'mine') })).toBe(true)
        } finally {
            setFullAuto(vault, false)
        }
    })
})

describe('a write outside that the person says yes to', () => {
    async function linkedOut() {
        const { vault, entries } = await vaultWith()
        const [asked, other] = [1, 2].map(() => realpathSync(makeVault({ 'keep.md': 'x' }))) as [string, string]
        const link = join(vault, 'out')
        symlinkSync(asked, link)
        const lead = () => {
            unlinkSync(link)
            symlinkSync(other, link)
        }
        // every temp folder is open to the file tools, so here the vault alone is
        const reach = { ...writeReach(vault, entries), open: [vault] }
        const write = () => said(guardWrites(reach), 'Write', { file_path: 'out/new.md', content: 'x' }, vault)
        return { vault, asked, reach, lead, write }
    }

    test('is allowed where it still lands where the card said', async () => {
        const { reach, write } = await linkedOut()
        reach.ask = async () => 'allow'
        expect((await write())?.permissionDecision).toBe('allow')
    })

    test('is refused where a link leads elsewhere by then', async () => {
        const { reach, lead, write } = await linkedOut()
        reach.ask = async () => (lead(), 'allow')
        const out = await write()
        expect(out?.permissionDecision).toBe('deny')
        expect(out?.permissionDecisionReason).toContain('changed while they were being asked')
    })

    test('kept from before is good for the same place', async () => {
        const { vault, asked, write } = await linkedOut()
        const landing = join(asked, 'new.md')
        allowOnce(vault, commandPrint({ args: ['Write', landing], cwd: vault }), [landing])
        expect((await write())?.permissionDecision).toBe('allow')
    })
})
