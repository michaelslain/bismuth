// What in the person's own Claude Code files makes a git worktree for an agent (claudeWorktrees.ts), and the
// refusals that rest on it.
import { afterAll, afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { toolWriteRefusal, writeReach } from '../src/agentWriteReach'
import { loadedSettings } from '../src/claudeSettings'
import { agentAsksWorktree, makesOwnWorktrees } from '../src/claudeWorktrees'
import { makeVault } from './helpers'
import { sweepTempDirs, tempDir } from './tempDirs'

afterAll(sweepTempDirs)
const before = process.env.CLAUDE_CONFIG_DIR
let config = ''
let vault = ''
beforeEach(() => {
    process.env.CLAUDE_CONFIG_DIR = config = realpathSync(tempDir('claude-config-'))
    vault = realpathSync(makeVault({ 'a.md': 'x' }))
})
afterEach(() => {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = before
})
const put = (file: string, text: string | object) => {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, typeof text === 'string' ? text : JSON.stringify(text))
}
const HOOK = { hooks: { WorktreeCreate: [{ hooks: [{ type: 'command', command: 'x' }] }] } }
const plugin = (on: boolean, files: Record<string, string | object>) => {
    const at = join(config, 'plugins/cache/p')
    for (const [f, text] of Object.entries(files)) put(join(at, f), text)
    put(join(config, 'plugins/installed_plugins.json'), { version: 2, plugins: { 'p@m': [{ scope: 'user', installPath: at }] } })
    put(join(config, 'settings.json'), { enabledPlugins: { 'p@m': on } })
}

test("an agent's own file asks for a worktree, by the name in it or the name of the file", () => {
    put(join(vault, '.claude/agents/sub/file.md'), '---\nname: named\nisolation: worktree\n---\n')
    put(join(config, 'agents/mine.md'), '---\nisolation: worktree\n---\n')
    put(join(config, 'agents/plain.md'), '---\nname: plain\n---\nisolation: worktree\n')
    plugin(true, { 'agents/theirs.md': '---\nname: theirs\nisolation: worktree\n---\n' })
    for (const type of ['named', 'file', 'mine', 'p:theirs']) expect(agentAsksWorktree(type, vault), type).toBe(true)
    for (const type of ['plain', 'general-purpose', '']) expect(agentAsksWorktree(type, vault), type).toBe(false)
    // a copy without the hidden notes serves such an agent, except beside a hook of the person's own, which copies all
    expect(toolWriteRefusal('Agent', { prompt: 'x', subagent_type: 'mine' }, vault, writeReach(vault))).toBeUndefined()
    put(join(vault, '.claude/settings.json'), HOOK)
    expect(toolWriteRefusal('Agent', { prompt: 'x', subagent_type: 'mine' }, vault, writeReach(vault))).toContain('worktree')
    expect(toolWriteRefusal('Agent', { prompt: 'x', subagent_type: 'plain' }, vault, writeReach(vault))).toBeUndefined()
})

test('an agent is known however its file is written and wherever a plugin keeps it', () => {
    // no valid YAML, which Claude Code takes all the same
    put(join(config, 'agents/loose.md'), '---\nname: loose\ndescription: Use when: "a" is b: c\nisolation: "worktree" # apart\n---\n')
    put(join(config, 'agents/mark.md'), '\uFEFF---  \r\nname: mark\r\nisolation: worktree\r\n---\r\n')
    put(join(config, 'agents/body.md'), '---\nname: body\ndescription: a: b: c\n---\nisolation: worktree\n---\n')
    plugin(true, { 'elsewhere/x.md': '---\nname: own\nisolation: worktree\n---\n' })
    symlinkSync(config, join(config, 'plugins/cache/p/elsewhere/loop'))
    for (const type of ['loose', 'mark', 'Mark', 'LOOSE', 'p:own']) expect(agentAsksWorktree(type, vault), type).toBe(true)
    expect(agentAsksWorktree('body', vault)).toBe(false)
})

test('the settings an organisation set for the computer count for every session', () => {
    const managed = realpathSync(tempDir('managed-'))
    put(join(managed, 'managed-settings.json'), HOOK)
    put(join(managed, 'managed-settings.d/a.json'), { permissions: { deny: ['Read(//x)'] } })
    expect(loadedSettings(vault, [], managed)).toEqual([HOOK, { permissions: { deny: ['Read(//x)'] } }])
})

test('a workflow is refused while a hook of the person makes worktrees, in the settings the session loads', () => {
    const refusal = (sources?: ('user' | 'project' | 'local')[]) => toolWriteRefusal('Workflow', { script: 'x' }, vault, writeReach(vault, [], { sources }))
    expect(refusal()).toBeUndefined()
    put(join(config, 'settings.json'), { hooks: { WorktreeCreate: [], PreToolUse: HOOK.hooks.WorktreeCreate } })
    expect(refusal()).toBeUndefined()
    for (const file of [join(config, 'settings.json'), join(vault, '.claude/settings.json'), join(vault, '.claude/settings.local.json')]) {
        put(file, HOOK)
        expect(refusal(), file).toContain('WorktreeCreate')
        put(file, {})
    }
    put(join(config, 'settings.json'), HOOK)
    expect(refusal([])).toBeUndefined()
    expect(refusal(['user'])).toContain('WorktreeCreate')
})

test('a hook of a plugin counts while the plugin is on', () => {
    for (const on of [true, false]) {
        plugin(on, { 'hooks/hooks.json': HOOK })
        expect(makesOwnWorktrees(vault), String(on)).toBe(on)
    }
})
