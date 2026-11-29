// The packaged app runs the relay hooks from a staged copy that sits outside the repo, so
// nothing up the tree resolves a package the copy left out. Stage into a temp dir and load the
// session-end hook's memory module from there, as the release build does.
import { afterAll, describe, expect, it } from 'bun:test'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stageRelay } from './bundle-relay'

const repo = join(import.meta.dir, '..', '..')
const tmp = mkdtempSync(join(tmpdir(), 'bundle-relay-'))
const stagedDir = join(tmp, 'relay')

afterAll(() => rmSync(tmp, { recursive: true, force: true }))

describe('stageRelay', () => {
    const deps = stageRelay({
        relayDir: join(repo, 'relay'),
        memoryDir: join(repo, 'memory'),
        stagedDir,
    })

    it("stages @bismuth/memory's runtime dependencies beside it", () => {
        expect(deps).toContain('yaml')
        expect(
            existsSync(join(stagedDir, 'node_modules', 'yaml', 'package.json')),
        ).toBe(true)
        expect(
            existsSync(
                join(
                    stagedDir,
                    'node_modules',
                    '@bismuth',
                    'memory',
                    'node_modules',
                ),
            ),
        ).toBe(false)
    })

    it('leaves out the test dir and the dev MCP config', () => {
        expect(existsSync(join(stagedDir, 'test'))).toBe(false)
        expect(existsSync(join(stagedDir, '.mcp.json'))).toBe(false)
    })

    it('loads the session-end hook memory module from the staged copy alone', () => {
        const run = Bun.spawnSync(
            [
                process.execPath,
                '--no-install',
                '-e',
                'await import("./lib/memory.ts"); console.log("loaded")',
            ],
            { cwd: stagedDir, stderr: 'pipe', stdout: 'pipe' },
        )
        expect(run.stderr.toString()).toBe('')
        expect(run.stdout.toString().trim()).toBe('loaded')
    })
})
