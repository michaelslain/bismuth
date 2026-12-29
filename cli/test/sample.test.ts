import { expect } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir } from '../../core/test/helpers'
import { isolateCliEnv, spawnCli, test } from './cliHarness'
import { runCli as runAs } from './visibilityLeak'

isolateCliEnv()

const at = () => join(tempDir('sample-cli-'), 'Sample')

test('bismuth sample makes a vault whose bases and pages the checks pass', async () => {
    const vault = at()
    const r = await spawnCli(['sample', vault, '--theme', 'paper'])
    expect(r.err).toBe('')
    expect(JSON.parse(r.out)).toEqual({ vault, result: 'made' })
    expect(readFileSync(join(vault, '.settings'), 'utf8')).toContain('theme: paper')
    for (const base of ['Observing list', 'Nights', 'Calendar', 'Star cards']) {
        const v = await spawnCli(['base', 'validate', `${base}.base.jsonl`, '--vault', vault])
        expect([base, v.code, JSON.parse(v.out).ok]).toEqual([base, 0, true])
    }
    const page = await spawnCli(['note', 'check', 'Start here', '--vault', vault])
    expect(JSON.parse(page.out).errors ?? []).toEqual([])
    expect(page.code).toBe(0)
})

test('an unknown theme and an agent are refused before anything is made', async () => {
    const vault = at()
    expect((await spawnCli(['sample', vault, '--theme', 'nope'])).code).not.toBe(0)
    expect((await runAs(['sample', vault], { channel: 'daemon', via: 'mcp' })).code).not.toBe(0)
    expect(existsSync(vault)).toBe(false)
})
