// The person's own git config, for a test that needs one: a file of its own instead of this machine's.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir } from '../helpers'

const NAMES = ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM'] as const
const saved = NAMES.map(n => process.env[n])

/** Makes `lines` the person's own git config, and nothing else of this machine's. Undone by
 *  {@link restoreGit}, which belongs in an `afterEach`. */
export function personalGit(lines = ''): void {
    const file = join(tempDir('bismuth-git-'), 'config')
    writeFileSync(file, `[user]\n\tname = t\n\temail = t@t\n${lines}`)
    process.env.GIT_CONFIG_GLOBAL = file
    process.env.GIT_CONFIG_NOSYSTEM = '1'
}

export function restoreGit(): void {
    NAMES.forEach((n, i) => {
        if (saved[i] === undefined) delete process.env[n]
        else process.env[n] = saved[i]
    })
}
