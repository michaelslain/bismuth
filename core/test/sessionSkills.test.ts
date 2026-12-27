// The skills a chat has from its start (sessionSkills.ts), and the refusal of every other on Linux.
import { afterAll, afterEach, beforeEach, expect, test } from 'bun:test'
import { linkSync, mkdirSync, realpathSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { chatWriteReach, learnCalledSkill, toolWriteRefusal, writeReach } from '../src/agentWriteReach'
import { skillsAtStart, skillsFromElsewhere } from '../src/sessionSkills'
import { makeVault } from './helpers'
import { sweepTempDirs } from './tempDirs'

afterAll(sweepTempDirs)
const before = process.env.CLAUDE_CONFIG_DIR
beforeEach(() => {
    process.env.CLAUDE_CONFIG_DIR = realpathSync(makeVault({}))
})
afterEach(() => {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = before
})

const skill = (name: string, more = '') => `---\nname: ${name}\ndescription: x\n${more}---\n`

test('a chat has the skills Claude Code lists, and those of the vault that it leaves out of the list', () => {
    const vault = realpathSync(makeVault({
        '.claude/skills/folder/SKILL.md': skill('shown'),
        '.claude/skills/later/SKILL.md': skill('later', 'user-invocable: false\npaths: a/**\n'),
        '.claude/skills/unknown/SKILL.md': skill('not-listed'),
        '.claude/skills/broken/SKILL.md': 'x',
        'a/.claude/skills/nested/SKILL.md': skill('nested', 'user-invocable: false\n'),
    }))
    expect(skillsAtStart(vault, ['shown', 'g:cmd']).sort()).toEqual(['folder', 'g:cmd', 'shown'])
})

test('on Linux a chat runs no other skill, and none before it knows its own', () => {
    const vault = realpathSync(makeVault({}))
    const reach = chatWriteReach(vault)
    const refusal = (skill: unknown, platform: NodeJS.Platform = 'linux') => toolWriteRefusal('Skill', { skill }, vault, reach, platform)
    expect(refusal('mine')).toContain('started with')
    reach.skills!.add('mine')
    for (const name of ['mine', ' /mine ']) expect(refusal(name), name).toBeUndefined()
    for (const name of ['Mine', '//mine', 'a:mine', 'other', '', undefined]) expect(refusal(name), String(name)).toContain('started with')
    // there the sandbox keeps a script from making one
    expect(refusal('other', 'darwin')).toBeUndefined()
    // a daemon session loads no skill of the vault
    expect(toolWriteRefusal('Skill', { skill: 'other' }, vault, writeReach(vault), 'linux')).toBeUndefined()
})

test('a folder that shares its skill file with another gives no name, since Claude Code takes the file once', () => {
    const vault = realpathSync(makeVault({ '.claude/skills/a/SKILL.md': skill('a', 'user-invocable: false\n'), '.claude/skills/hard/SKILL.md': skill('hard', 'user-invocable: false\n'), '.claude/skills/one/SKILL.md': skill('one', 'user-invocable: false\n') }))
    const own = realpathSync(makeVault({ 'skills/mine/SKILL.md': skill('mine') }))
    process.env.CLAUDE_CONFIG_DIR = own
    const skills = join(vault, '.claude/skills')
    symlinkSync('a', join(skills, 'b'))
    symlinkSync(join(own, 'skills/mine'), join(own, 'skills/again'))
    mkdirSync(join(skills, 'twin'))
    linkSync(join(skills, 'hard/SKILL.md'), join(skills, 'twin/SKILL.md'))
    expect(skillsAtStart(vault, [])).toEqual(['one'])
    expect(skillsFromElsewhere(vault, [{ name: 'mine', source: 'userSettings' }])).toEqual(['mine'])
})

test('of what Claude Code has loaded, a skill counts that no folder of the vault can have given it', () => {
    process.env.CLAUDE_CONFIG_DIR = realpathSync(makeVault({ 'skills/dir/SKILL.md': skill('mine'), 'skills/off/SKILL.md': skill('unloaded') }))
    const loaded = [['mine', 'userSettings'], ['p:quiet', 'plugin'], ['dataviz', 'built-in'], ['planted', 'projectSettings'], ['unloaded', 'projectSettings']]
    expect(skillsFromElsewhere('/v', loaded.map(([name, source]) => ({ name: name!, source: source! }))).sort()).toEqual(['dataviz', 'dir', 'mine', 'p:quiet'])
})

test('Claude Code is asked about a skill that is not known, and one it does not answer for in time stays unknown', async () => {
    const reach = chatWriteReach(realpathSync(makeVault({})))
    let asked = 0
    reach.learnSkills = async () => {
        asked++
        reach.skills!.add('mine')
    }
    await learnCalledSkill('Read', {}, reach)
    expect(asked).toBe(0)
    for (let i = 0; i < 2; i++) await learnCalledSkill('Skill', { skill: 'mine' }, reach)
    expect(asked).toBe(1)
    for (const learnSkills of [() => new Promise<void>(() => {}), () => Promise.reject(new Error('x'))]) await learnCalledSkill('Skill', { skill: 'other' }, { ...reach, learnSkills }, 5)
    expect(toolWriteRefusal('Skill', { skill: 'other' }, '/v', reach, 'linux')).toBeDefined()
})
