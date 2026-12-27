// core/src/sessionSkills.ts
// The skills a chat may run on Linux. Claude Code adds each one it finds in a subfolder of the vault while the
// chat runs, and starts the programs its `hooks` name outside the sandbox. A script can make such a skill there,
// so a chat runs only what this module names (toolWriteRefusal in agentWriteReach.ts). Claude Code runs a skill
// it has under a name, and never one of a subfolder that takes the same name.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { claudeConfigDir } from './claudeSettings'
import { FRONTMATTER_REGEX, parseFrontmatterData } from './frontmatter'

/** The skill a call of the `Skill` tool names. */
export const calledSkill = (skill: string): string => skill.trim().replace(/^\//, '')

function namesIn(folder: string): string[] {
    try {
        return readdirSync(folder)
    } catch {
        return []
    }
}

/** One key for a file, whatever links lead to it. */
function fileKey(path: string): string | undefined {
    try {
        const { dev, ino } = statSync(path)
        return `${dev}:${ino}`
    } catch {
        return undefined
    }
}

/** The skill files a chat in `vaultRoot` can start with that more than one folder leads to. Claude Code takes
 *  such a file once, and which folder's name it leaves free is not known here. */
function sharedFiles(vaultRoot: string): Set<string> {
    const folders = new Set([join(claudeConfigDir(), 'skills')])
    for (let d = vaultRoot; ; d = dirname(d)) {
        folders.add(join(d, '.claude/skills'))
        if (d === dirname(d)) break
    }
    const seen = new Set<string>()
    const shared = new Set<string>()
    for (const folder of folders)
        for (const name of namesIn(folder)) {
            const key = fileKey(join(folder, name, 'SKILL.md'))
            if (key === undefined) continue
            if (seen.has(key)) shared.add(key)
            seen.add(key)
        }
    return shared
}

/** The folders in `folder` whose skill `counts`, by what its file says. Claude Code takes the name of the folder
 *  for the skill too. */
function skillFolders(vaultRoot: string, folder: string, counts: (file: Record<string, unknown>) => boolean): string[] {
    const shared = sharedFiles(vaultRoot)
    return namesIn(folder).filter(name => {
        try {
            const key = fileKey(join(folder, name, 'SKILL.md'))
            if (key === undefined || shared.has(key)) return false
            const file = parseFrontmatterData(FRONTMATTER_REGEX.exec(readFileSync(join(folder, name, 'SKILL.md'), 'utf8'))?.[1] ?? '') ?? {}
            // one with `paths` is not there until a file it names is opened
            return file.paths === undefined && counts(file)
        } catch {
            return false
        }
    })
}

/** The names of the skills a chat in `vaultRoot` starts with, when Claude Code lists `commands` at its start.
 *  The list leaves out a skill that a person cannot call. */
export function skillsAtStart(vaultRoot: string, commands: string[]): string[] {
    const own = skillFolders(vaultRoot, join(vaultRoot, '.claude/skills'), f => f['user-invocable'] === false || commands.includes(String(f.name)))
    return [...commands, ...own]
}

/** A skill Claude Code has loaded, as it names it, and where from. */
export type LoadedSkill = { name: string; source: string }

/** The names among `loaded` that no folder of the vault can have given it: those of Claude Code itself, of a
 *  plugin and of the person's own config folder. */
export function skillsFromElsewhere(vaultRoot: string, loaded: LoadedSkill[]): string[] {
    const elsewhere = loaded.filter(s => !['projectSettings', 'localSettings'].includes(s.source))
    const mine = elsewhere.filter(s => s.source === 'userSettings').map(s => s.name)
    return [...elsewhere.map(s => s.name), ...skillFolders(vaultRoot, join(claudeConfigDir(), 'skills'), f => mine.includes(String(f.name)))]
}
