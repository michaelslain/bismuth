// The person's own git and git config, for a test that needs them: a config file of its own instead of this machine's, and
// the machine's git rather than a stand-in that an agent session puts in front of it.
import { writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { tempDir } from '../helpers'

const NAMES = ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM'] as const
const saved = NAMES.map(n => process.env[n])

/** The folder of the `git` that Claude Code puts first on the PATH of its shell. It runs reads on a copy of the
 *  repository without its hooks and programs, so a test of what git runs, or of a damaged index, tests that instead. */
const AGENT_GIT = /[\\/]\.claude[\\/]rm-guard[\\/]/
let pathBefore: string | undefined

/** Makes `lines` the person's own git config, and nothing else of this machine's, and `git` the machine's own. Undone by
 *  {@link restoreGit}, which belongs in an `afterEach`. */
export function personalGit(lines = ''): void {
    const file = join(tempDir('bismuth-git-'), 'config')
    writeFileSync(file, `[user]\n\tname = t\n\temail = t@t\n${lines}`)
    process.env.GIT_CONFIG_GLOBAL = file
    process.env.GIT_CONFIG_NOSYSTEM = '1'
    const path = process.env.PATH
    if (path === undefined) return
    pathBefore ??= path
    process.env.PATH = path.split(delimiter).filter(dir => !AGENT_GIT.test(dir)).join(delimiter)
}

export function restoreGit(): void {
    if (pathBefore !== undefined) process.env.PATH = pathBefore
    pathBefore = undefined
    NAMES.forEach((n, i) => {
        if (saved[i] === undefined) delete process.env[n]
        else process.env[n] = saved[i]
    })
}
