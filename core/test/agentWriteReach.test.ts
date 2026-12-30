// Where a file tool may write in a vault that hides something: the places the shell's sandbox leaves open, and
// outside them what the `bismuth` command may, by where the write lands and not by how the path reads.
import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { guardWrites } from '../src/agentWriteGuard'
import { chatWriteReach, toolWriteRefusal, writeReach, writeRefusal, writeVerdict } from '../src/agentWriteReach'
import { bismuthHome } from '../src/bismuthHome'
import { allowAlways, allowOnce, commandPrint, setFullAuto } from '../src/outsideWriteStore'
import { makeVault } from './helpers'
import { sweepTempDirs } from './tempDirs'

afterAll(sweepTempDirs)

// `open` holds any temp folder, so what lies outside is named by a path no test makes
const AWAY = '/opt/bismuth-no-such-folder'

describe('writeRefusal', () => {
    const vault = realpathSync(makeVault({ 'a.md': 'x', '.settings': 'x: 1\n', '.daemon/processes/p.md': 'x', 'sub/b.md': 'x' }))
    const at = (path: string, cwd = vault) => writeRefusal(path, cwd, writeReach(vault))

    test('the vault, temp and Downloads are open, by any way of writing the path', () => {
        for (const p of ['new.md', 'made/later/new.md', join(vault, 'a.md'), join(tmpdir(), 'x'), '/tmp/x', join(homedir(), 'Downloads/x.pdf'), '~/Downloads/x.pdf', '.daemon/memory/n.md', '.daemon/pages/p.md', 'sub/../new.md'])
            expect(at(p), p).toBeUndefined()
        expect(at('../a.md', join(vault, 'sub'))).toBeUndefined()
    })

    test('everything else is refused', () => {
        for (const p of [`${AWAY}/a`, '~/Library/LaunchAgents/a.plist', '~/.zshrc', '~', `sub/../../../../../../../../../../..${AWAY}/a`, `${join(homedir(), 'Downloads')}-other/x`])
            expect(at(p), p).toContain('outside this vault')
        // the root of the disk holds Bismuth's own folder, which no yes opens
        expect(at('/')).toContain('No agent may write')
    })

    test('a link opens nothing outside, whether or not the file it leads to is there', () => {
        symlinkSync(AWAY, join(vault, 'away'))
        symlinkSync(`${AWAY}/new.plist`, join(vault, 'dangling.md'))
        symlinkSync('dangling.md', join(vault, 'twice.md'))
        symlinkSync('loop.md', join(vault, 'loop.md'))
        symlinkSync(join(vault, 'sub'), join(vault, 'inner'))
        for (const p of ['away/a.md', 'dangling.md', 'twice.md']) expect(at(p), p).toContain('outside this vault')
        for (const p of ['loop.md', 'away/../a.md']) expect(at(p), p).toContain('cannot be told')
        expect(at('inner/c.md')).toBeUndefined()
    })

    test('what decides the limits of an agent is refused in the vault too', () => {
        mkdirSync(join(vault, 'll'))
        symlinkSync(join(vault, '.daemon/processes'), join(vault, 'll/p'))
        for (const p of ['.settings', '.SETTINGS', '.daemon/processes/new.md', '.Daemon/Processes/new.md', 'll/p/new.md', '.mods/a/mod.js', '.claude/settings.json', '.mcp.json', '.git/hooks/pre-commit', '.git/new', '.daemon/logs/runs/x.json', '.daemon/state/x',
            // the disk opens `s` for `ſ`, and a folder that is missing has no name of its own to compare
            '.modſ/a/mod.js', '.mcp.jſon'])
            expect(at(p), p).toContain('cannot change its settings')
    })

    test('spaces around a path change nothing', () => {
        for (const p of [' /etc/cron.d/x', '.settings ', ' .daemon/processes/p.md', ' ~/.zshrc']) expect(at(p), p).toBeDefined()
        expect(at(' new.md')).toBeUndefined()
    })

    test('a link in a linked folder is read from where that folder is', () => {
        const base = realpathSync(makeVault({ 'v/a/b/c/x.md': 'x', 'v/p/x.md': 'x' }))
        const v = join(base, 'v')
        symlinkSync(join(v, 'p'), join(v, 'a/b/c/d'))
        symlinkSync(`..${'/..'.repeat(20)}${AWAY}/evil`, join(v, 'p/far'))
        symlinkSync('../../../../../../../../../../../../../../../../../near.md', join(v, 'p/up'))
        for (const p of ['p/far', 'a/b/c/d/far', 'p/up', 'a/b/c/d/up']) expect(writeRefusal(p, v, writeReach(v)), p).toBeDefined()
    })

    test('a folder that becomes a link after the reach was worked out opens nothing', () => {
        const v = realpathSync(makeVault({ '.daemon/memory/a.md': 'x' }))
        const reach = writeReach(v)
        renameSync(join(v, '.daemon/memory'), join(v, 'm2'))
        symlinkSync(AWAY, join(v, '.daemon/memory'))
        for (const r of [reach, writeReach(v)]) expect(writeRefusal('.daemon/memory/a.md', v, r)).toContain('outside this vault')
    })
})

test("a chat's file tools reach what its shell may write, and the plans and notes Claude Code keeps", () => {
    const repo = realpathSync(makeVault({ '.git/HEAD': 'x', 'v/a.md': 'x', 'v/.settings': 'x: 1\n' }))
    const vault = join(repo, 'v')
    const config = `${AWAY}/config`
    const before = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = config
    try {
        const reach = chatWriteReach(vault)
        const at = (path: string) => writeRefusal(path, vault, reach)
        const project = (dir: string) => join(config, 'projects', dir.replace(/[^a-zA-Z0-9]/g, '-'))
        for (const p of ['new.md', '.mods/a/mod.js', '.claude/agent-memory/a.md', join(config, 'plans/p.md'), join(project(vault), 'memory/a.md'), join(project(repo), 'memory/a.md')]) expect(at(p), p).toBeUndefined()
        for (const p of ['.settings', '.daemon/processes/new.md', '.daemon/state/x', '.git/hooks/pre-commit', '.claude/settings.json', '.claude/settings.local.json', '.claude/hooks/a.sh', '.claude/skills/a/SKILL.md', '.mcp.json']) expect(at(p), p).toContain('cannot change its settings')
        // in a subfolder too, and in a temp folder, from where a script could move it in
        for (const p of ['a/.claude/settings.json', 'a/b/.claude/skills/x/SKILL.md', 'a/.CLAUDE/Hooks/x.sh', 'a/.mcp.json', '/tmp/x/.claude/skills/y/SKILL.md']) expect(at(p), p).toContain('cannot change its settings')
        for (const p of ['a/.claude/plans/p.md', 'a/.claude/settings.md', 'a/skills/x.md', 'a/x.claude/skills/y.md']) expect(at(p), p).toBeUndefined()
        for (const p of [join(config, 'settings.json'), join(config, 'skills/a/SKILL.md'), join(project(vault), 'x.jsonl'), join(config, 'projects/other/memory/a.md'), '~/.zshrc']) expect(at(p), p).toContain('outside this vault')
    } finally {
        if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR
        else process.env.CLAUDE_CONFIG_DIR = before
    }
})

test('only the tools that write a file are held', () => {
    const reach = writeReach('/v')
    for (const tool of ['Write', 'Edit', 'MultiEdit']) expect(toolWriteRefusal(tool, { file_path: `${AWAY}/a` }, '/v', reach), tool).toBeDefined()
    expect(toolWriteRefusal('NotebookEdit', { notebook_path: `${AWAY}/a.ipynb` }, '', reach)).toBeDefined()
    for (const tool of ['Read', 'Bash', 'mcp__bismuth__remember']) expect(toolWriteRefusal(tool, { file_path: `${AWAY}/a` }, '/v', reach), tool).toBeUndefined()
    for (const input of [null, {}, { file_path: 3 }]) expect(toolWriteRefusal('Write', input, '/v', reach)).toBeUndefined()
    // a copy without the hidden notes is made for a worktree, so asking for one is no refusal
    expect(toolWriteRefusal('Agent', { prompt: 'x', isolation: 'worktree' }, '/v', reach)).toBeUndefined()
    expect(toolWriteRefusal('Agent', { prompt: 'x' }, '/v', reach)).toBeUndefined()
})

test('a worktree is refused only where a hook of the person\'s own would copy the hidden notes', () => {
    const vault = realpathSync(makeVault({ 'a.md': 'x', '.claude/settings.json': JSON.stringify({ hooks: { WorktreeCreate: [{ hooks: [{ type: 'command', command: 'true' }] }] } }) }))
    const [own, none] = [writeReach(vault, [], { sources: ['project'] }), writeReach(vault, [], { sources: [] })]
    const calls: [string, object][] = [['Agent', { isolation: 'worktree' }], ['Workflow', { script: 'x' }], ['EnterWorktree', { name: 'w' }]]
    for (const [tool, input] of calls) {
        expect(toolWriteRefusal(tool, input, vault, own), tool).toContain('this hook is why')
        expect(toolWriteRefusal(tool, input, vault, none), tool).toBeUndefined()
    }
    // entering a worktree that is there goes by the read rules
    expect(toolWriteRefusal('EnterWorktree', { path: '/somewhere' }, vault, own)).toBeUndefined()
})

// not under a folder that programs run from, which the other cases' folder is
const FAR = '/srv/bismuth-no-such-folder'

describe('a place outside, by the rule of the `bismuth` command', () => {
    const vault = realpathSync(makeVault({ 'a.md': 'x', '.settings': 'folderVisibility:\n  P: hidden\n', 'P/s.md': 'x' }))
    const kind = (path: string, reach = writeReach(vault)) => writeVerdict(path, vault, reach).kind

    test('needs a yes, which an always or full auto gives, except where programs take their orders', () => {
        const away = `${FAR}/notes`
        expect(kind(`${away}/a.md`)).toBe('ask')
        allowAlways(vault, `${FAR}/notes/`, true)
        expect(kind(`${away}/a.md`)).toBe('allowed')
        // the always was for the folder, not for what runs from inside it
        expect(kind(`${away}/.git/hooks/pre-commit`)).toBe('ask')
        setFullAuto(vault, true)
        writeFileSync(join(vault, '.settings'), 'agents:\n  fullAuto: true\n')
        expect(kind(`${FAR}/other/a.md`)).toBe('allowed')
        for (const p of ['~/.zshrc', '~/Library/LaunchAgents/a.plist', '/etc/cron.d/x', `${FAR}/.git/hooks/pre-commit`, '/opt/x/a']) expect(kind(p), p).toBe('ask')
        // a yes to that very place is one
        allowAlways(vault, join(homedir(), '.zshrc'), false)
        expect(kind('~/.zshrc')).toBe('allowed')
        setFullAuto(vault, false)
    })

    test('no yes opens Bismuth\'s folder, a hidden place or the settings of another vault', () => {
        const other = realpathSync(makeVault({ '.settings': 'x: 1\n' }))
        setFullAuto(vault, true)
        writeFileSync(join(vault, '.settings'), 'agents:\n  fullAuto: true\n')
        const entries = [{ rel: 'x', abs: `${FAR}/hidden.md` }]
        const reach = writeReach(vault, entries)
        expect(kind(join(bismuthHome(), 'outside-writes.json'), { ...reach, open: [vault] })).toBe('never')
        expect(kind(`${FAR}/hidden.md`, reach)).toBe('never')
        expect(kind(join(other, '.settings'), { ...reach, open: [vault] })).toBe('never')
        setFullAuto(vault, false)
    })

    test('the person is asked whatever the permission mode, and a late yes holds for the next try', async () => {
        const reach = writeReach(vault)
        const asked: string[] = []
        let said: 'allow' | 'deny' | 'waiting' = 'allow'
        reach.ask = async a => (asked.push(a.writes[0]!.landing), said)
        const hook = guardWrites(reach).PreToolUse![0]!.hooks[0]!
        const call = async (tool_name: string, file_path: string) =>
            ((await hook({ tool_name, tool_input: { file_path }, cwd: vault, permission_mode: 'bypassPermissions' } as never, 't', { signal: new AbortController().signal })) as {
                hookSpecificOutput?: { permissionDecision: string; permissionDecisionReason?: string }
            }).hookSpecificOutput
        expect((await call('Write', `${FAR}/one.md`))?.permissionDecision).toBe('allow')
        said = 'deny'
        expect((await call('Write', `${FAR}/two.md`))?.permissionDecisionReason).toContain('said no')
        said = 'waiting'
        expect((await call('Write', `${FAR}/three.md`))?.permissionDecisionReason).toContain('have not answered')
        allowOnce(vault, commandPrint({ args: ['Write', `${FAR}/three.md`], cwd: vault }), [`${FAR}/three.md`])
        expect((await call('Write', `${FAR}/three.md`))?.permissionDecision).toBe('allow')
        expect(asked).toEqual(['one', 'two', 'three'].map(n => `${FAR}/${n}.md`))
    })
})
