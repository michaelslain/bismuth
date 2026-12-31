// The packaged app runs the relay hooks from a staged copy that sits outside the repo, so
// nothing up the tree resolves a package the copy left out. Stage into a temp dir and load every
// hook script from there, as the release build does.
import { afterAll, describe, expect, it } from 'bun:test'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stageRelay } from './bundle-relay'

const tmp = mkdtempSync(join(tmpdir(), 'bundle-relay-'))
const stagedDir = join(tmp, 'relay')

afterAll(() => rmSync(tmp, { recursive: true, force: true }))

describe('stageRelay', () => {
    stageRelay({ relayDir: join(import.meta.dir, '..', '..', 'relay'), stagedDir })

    it('leaves out the test dir and the dev MCP config', () => {
        expect(existsSync(join(stagedDir, 'test'))).toBe(false)
        expect(existsSync(join(stagedDir, '.mcp.json'))).toBe(false)
    })

    it('needs no package: every script bundles from the staged copy alone', async () => {
        const scripts = ['bin', 'lib'].flatMap(d => readdirSync(join(stagedDir, d)).filter(f => f.endsWith('.ts')).map(f => join(stagedDir, d, f)))
        expect(scripts.length).toBeGreaterThan(1)
        for (const script of scripts) {
            const run = Bun.spawnSync([process.execPath, 'build', '--target=bun', script], { cwd: stagedDir, stderr: 'pipe', stdout: 'pipe' })
            expect([script, run.exitCode, run.exitCode ? run.stderr.toString() : '']).toEqual([script, 0, ''])
        }
    })
})
