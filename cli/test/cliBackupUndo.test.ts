import { expect } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeVault } from '../../core/test/helpers'
import { isolateCliEnv, runCli, test } from './cliHarness'

isolateCliEnv()

const read = (vault: string, rel: string) => readFileSync(join(vault, rel), 'utf8')

for (const argv of [['replace', 'done', 'gone'], ['task', 'archive']]) {
    test(`\`${argv.join(' ')}\` changes nothing when a note is not in the snapshot`, async () => {
        const files = { 'a.md': '- [x] done\n', 'private/p.md': '- [x] done\n' }
        const vault = makeVault({ ...files, '.gitignore': 'private/\n' })
        const res = await runCli(vault, ...argv)
        expect(res.code).toBe(1)
        expect(res.err).toContain('private/p.md')
        for (const [rel, text] of Object.entries(files)) expect(read(vault, rel)).toBe(text)
    })
}
