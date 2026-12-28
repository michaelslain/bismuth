// cli/test/cliBrokenSettings.test.ts
import { expect } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isolateCliEnv, spawnCli, test } from './cliHarness'

isolateCliEnv()

test('a command that could not save to a broken .settings fails and says why', async () => {
    const vault = mkdtempSync(join(tmpdir(), 'bismuth-cli-broken-'))
    try {
        for (const [text, why] of [
            ['appearance:\n  theme: "pap\n', 'YAML error'],
            ['- folderVisibility:\n    Secret: hidden\n', 'is a list'],
        ] as const) {
            writeFileSync(join(vault, '.settings'), text)
            const runs = await Promise.all(
                [
                    ['folder-visibility', 'secret', 'hidden'],
                    ['folder-icon', 'secret', 'Book'],
                    ['settings', 'set', 'editor.vimMode', 'true'],
                ].map(args => spawnCli([...args, '--vault', vault])),
            )
            for (const r of runs) {
                expect(r.code).not.toBe(0)
                expect(r.out).toBe('')
                expect(r.err).toContain('nothing was saved')
                expect(r.err).toContain(why)
            }
            expect(readFileSync(join(vault, '.settings'), 'utf8')).toBe(text)
        }
    } finally {
        rmSync(vault, { recursive: true, force: true })
    }
})
