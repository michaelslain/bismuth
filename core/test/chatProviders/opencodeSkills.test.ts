// The vault's skills as the compact profile's lean text.
import { describe, expect, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { vaultSkillNote } from '../../src/chatProviders/opencode/opencodeSkills'
import { tempDir } from '../tempDirs'

describe('vaultSkillNote', () => {
    test('names each skill with its description and path', () => {
        const v = tempDir('bismuth-oc-skills-')
        mkdirSync(join(v, '.claude/skills/bench-skill'), { recursive: true })
        writeFileSync(
            join(v, '.claude/skills/bench-skill/SKILL.md'),
            '---\nname: bench-skill\ndescription: Use when the bench asks for the bench skill.\n---\n\n# x\n',
        )
        const note = vaultSkillNote(v, [])
        expect(note).toContain('- bench-skill: Use when the bench asks for the bench skill.')
        expect(note).toContain('.claude/skills/bench-skill/SKILL.md')
        // Far under opencode's ~1,340-token skill tool.
        expect(note.length).toBeLessThan(400)
    })

    test('a vault with no skills gives no note', () => {
        expect(vaultSkillNote(tempDir('bismuth-oc-noskills-'), [])).toBe('')
    })
})

describe('vaultSkillNote and the hidden set', () => {
    const skill = (v: string, dir: string, text: string) => {
        mkdirSync(join(v, '.claude/skills', dir), { recursive: true })
        writeFileSync(join(v, '.claude/skills', dir, 'SKILL.md'), `---\nname: ${dir}\ndescription: ${text}\n---\n`)
    }

    test('a hidden skill file is not named and its text never reaches the note', () => {
        const v = tempDir('bismuth-oc-skills-hidden-')
        skill(v, 'open-skill', 'VISIBLE-SKILL-TEXT')
        skill(v, 'secret-skill', 'HIDDEN-SKILL-TEXT')
        const rel = '.claude/skills/secret-skill/SKILL.md'
        const note = vaultSkillNote(v, [{ rel, abs: join(v, rel) }])
        expect(note).toContain('VISIBLE-SKILL-TEXT')
        expect(note).not.toContain('HIDDEN-SKILL-TEXT')
        expect(note).not.toContain('secret-skill')
    })

    test('a hidden skills folder hides every skill under it', () => {
        const v = tempDir('bismuth-oc-skills-folder-')
        skill(v, 'a', 'FIRST-TEXT')
        const rel = '.claude/skills'
        expect(vaultSkillNote(v, [{ rel, abs: join(v, rel) }])).toBe('')
    })

    test('a hidden set that could not be read names no skill', () => {
        const v = tempDir('bismuth-oc-skills-unread-')
        skill(v, 'a', 'FIRST-TEXT')
        expect(vaultSkillNote(v, null)).toBe('')
    })
})
